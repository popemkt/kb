/**
 * The page's datalog reads, answered by the replica's engine wherever it
 * runs (DESIGN-UI.md → Replica queries).
 *
 * The engine answers a query in its own time, so a reader never blocks on
 * one: it reads the last answer the page has for that query and is told when
 * a newer one arrives. One answer per query text serves every reader of it,
 * so the results under a query node and the count beside it are one
 * execution, and a query asked twice before it is answered is asked once.
 *
 * An answer is as of a generation of the replica. A query someone watches is
 * asked again when the generation moves, and until the new answer arrives its
 * readers keep the last one (it is not `current`), so a write never blanks
 * what the page shows. A new answer with the rows of the last keeps the
 * last one's rows array. A query no one watches is asked again only when it is
 * read, and forgotten once enough others have been read since.
 *
 * An answer whose run read the clock (`kb/today`, …) also holds only until
 * a time (`holdsUntilMs`): from then it is not current either, and a watched
 * one is asked again then, so a page left open past midnight moves on to
 * the new day without a write.
 */
import type { EdnRunner, QueryAnswer, QueryRequest, QueryTransport, Timers } from "@kb/query";
import { RetryableError } from "./kept-load";

export type { QueryAnswer, QueryRequest, QueryTransport } from "@kb/query";

/**
 * How long one run of the page's engine may take before its answer is that
 * it took too long: long enough for any query a person reads the answer of,
 * short enough that a slow one is stopped well before it is a hang.
 */
const QUERY_BUDGET_MS = 3000;

/** The wall clock answers are held against, and the timers that ask again when one lapses. */
export interface AnswerClock extends Timers {
  /** Now, in epoch milliseconds, as `holdsUntilMs` is. */
  readonly now: () => number;
}

/** A query the page asks, without the budget every run of it gets. */
type PageQuery = Omit<QueryRequest, "budgetMs">;

/**
 * A query's answer as a reader finds it: the last one (null before any) and
 * whether it is as of the replica now. The same object until either moves,
 * so it is a snapshot a React store can compare.
 */
export interface QueryRead {
  readonly answer: QueryAnswer | null;
  readonly current: boolean;
}

interface Entry {
  answer: QueryAnswer | null;
  read: QueryRead;
  /** The generation an ask is out for, if one is. */
  asking: number | null;
  /** Who keeps this query live: asked again when the generation moves. */
  watchers: number;
  /** Walks that keep this answer across rounds without asking it again on every move. */
  settlers: number;
  /** Who waits for the answer as of a generation (`ask`). */
  waiting: Array<{ readonly generation: number; readonly settle: (answer: QueryAnswer) => void }>;
  readonly listeners: Set<() => void>;
  /** Cancels the timer that marks the answer lapsed, while one is set. */
  lapse: (() => void) | null;
}

/** What a query that is not rows says, in a sentence: the engine's refusal, or that it ran too long. */
export function answerMessage(answer: Exclude<QueryAnswer, { kind: "rows" }>): string {
  if (answer.kind === "error") return answer.message;
  return `the query took longer than ${answer.budgetMs / 1000} s to run, so it was stopped`;
}

/**
 * An answer that is not rows, thrown as an in-process runner would throw it.
 * `retry` asks the query again, which nothing else does until the graph moves.
 */
export class QueryFailure extends RetryableError {
  constructor(answer: Exclude<QueryAnswer, { kind: "rows" }>, askAgain: () => void) {
    super(answerMessage(answer), askAgain);
    this.name = answer.kind === "error" ? answer.name : "QueryOverBudget";
  }
}

/**
 * Whether `next` answers the rows `last` did: then the page keeps the rows
 * it has, so a reader that derives from them (memoised on the array) does
 * no work for a move that did not change them. The engine's answers cross
 * a worker, so equal rows arrive as a new array every time.
 */
function sameRows(
  last: QueryAnswer | null,
  next: QueryAnswer,
): last is Extract<QueryAnswer, { kind: "rows" }> {
  if (last?.kind !== "rows" || next.kind !== "rows") return false;
  if (last.rows === next.rows) return true;
  return (
    last.rows.length === next.rows.length && JSON.stringify(last.rows) === JSON.stringify(next.rows)
  );
}

/** How many rounds `settle` lets a reader take to name every query it asks before it is a defect. */
const MAX_ROUNDS = 64;

/** How many queries no one watches the page keeps the last answer of. */
const KEPT_UNWATCHED = 256;

const NOT_ASKED: QueryRead = { answer: null, current: false };

/** The page's query answers as their readers use them: what {@link ReplicaQueries} is to a reader. */
export interface QueryAnswers {
  readonly version: number;
  subscribe(listener: () => void): () => void;
  subscribeTo(edn: string, listener: () => void): () => void;
  read(edn: string): QueryRead;
  watch(edn: string): () => void;
  moved(): void;
  once(request: PageQuery): Promise<QueryAnswer>;
  ask(edn: string): Promise<QueryAnswer>;
  runner(reads?: Map<string, QueryRead>): EdnRunner;
  /**
   * What `read` answers once the queries it asks are answered as of now:
   * every query it named, or, given `awaits`, those of them `awaits` names
   * from what a round read (null: every one).
   */
  settle<T>(
    read: (run: EdnRunner) => T,
    awaits?: (value: T) => ReadonlySet<string> | null,
  ): Promise<T>;
}

export class ReplicaQueries implements QueryAnswers {
  readonly #transport: QueryTransport;
  readonly #generation: () => number;
  /** In the order they were last read, oldest first. */
  readonly #entries = new Map<string, Entry>();
  readonly #listeners = new Set<() => void>();
  #version = 0;

  readonly #budgetMs: number;
  readonly #clock: AnswerClock;

  constructor(
    transport: QueryTransport,
    generation: () => number,
    clock: AnswerClock,
    budgetMs: number = QUERY_BUDGET_MS,
  ) {
    this.#transport = transport;
    this.#generation = generation;
    this.#clock = clock;
    this.#budgetMs = budgetMs;
  }

  /** Whether `answer` is as of the replica at `generation` and has not lapsed. */
  #holds(answer: QueryAnswer | null, generation: number): answer is QueryAnswer {
    if (answer === null || answer.generation < generation) return false;
    return (
      answer.kind !== "rows" ||
      answer.holdsUntilMs === undefined ||
      this.#clock.now() < answer.holdsUntilMs
    );
  }

  /** Bumps whenever any answer arrives: what a reader of many queries compares. */
  get version(): number {
    return this.#version;
  }

  /** Listen for any answer arriving; returns the unsubscribe. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Listen for an answer to `edn` arriving; returns the unsubscribe. */
  subscribeTo(edn: string, listener: () => void): () => void {
    const entry = this.#entry(edn);
    entry.listeners.add(listener);
    return () => entry.listeners.delete(listener);
  }

  /** The last answer to `edn`, asking for the current one when the page has not got it. */
  read(edn: string): QueryRead {
    return this.#read(edn);
  }

  #read(edn: string, retained?: Set<Entry>): QueryRead {
    const entry = this.#entry(edn);
    if (retained !== undefined && !retained.has(entry)) {
      retained.add(entry);
      entry.settlers += 1;
    }
    const generation = this.#generation();
    const current = this.#holds(entry.answer, generation);
    if (entry.read.current !== current || entry.read.answer !== entry.answer) {
      entry.read = { answer: entry.answer, current };
    }
    if (!current) this.#askLater(edn, entry);
    return entry.read;
  }

  /** Keep `edn` live until the returned release: asked again whenever the generation moves. */
  watch(edn: string): () => void {
    const entry = this.#entry(edn);
    entry.watchers += 1;
    this.read(edn);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      entry.watchers -= 1;
    };
  }

  /** The replica moved: ask every watched query again. */
  moved(): void {
    for (const [edn, entry] of this.#entries) {
      if (entry.watchers > 0) this.#askLater(edn, entry);
    }
  }

  /**
   * `request` answered once, as of now, outside the cache: a query with
   * inputs, which no reader shares (an action's `graph.query`).
   */
  once(request: PageQuery): Promise<QueryAnswer> {
    return this.#transport.run({ ...request, budgetMs: this.#budgetMs });
  }

  /** The answer to `edn` as of the current generation, when it arrives. */
  ask(edn: string): Promise<QueryAnswer> {
    const entry = this.#entry(edn);
    const generation = this.#generation();
    if (this.#holds(entry.answer, generation)) return Promise.resolve(entry.answer);
    return new Promise((settle) => {
      entry.waiting.push({ generation, settle });
      this.#askNow(edn, entry);
    });
  }

  /**
   * A synchronous runner over the answers the page has: a query's last rows,
   * a thrown {@link QueryFailure} for a refused one or one that ran too long,
   * no rows for one never answered. Each
   * query it reads is asked for when not current, and named in `reads` when
   * given, so a caller can watch what it read.
   */
  runner(reads?: Map<string, QueryRead>): EdnRunner {
    return this.#runner(reads);
  }

  #runner(reads?: Map<string, QueryRead>, retained?: Set<Entry>): EdnRunner {
    return (edn) => {
      const read = this.#read(edn, retained);
      reads?.set(edn, read);
      const { answer } = read;
      if (answer === null) return [];
      if (answer.kind !== "rows") throw new QueryFailure(answer, () => this.#askAgain(edn));
      return answer.rows;
    };
  }

  /**
   * What `read` answers once every query it asks is answered as of now: the
   * page's `answered` (`@kb/query`). Each round reads with the answers so far
   * and waits for the queries it named that are not current, until a round
   * names none. Given `awaits`, a round waits only for the queries it named
   * that `awaits` names from what it read, so a reader can depend on answers
   * it does not wait for.
   */
  settle<T>(
    read: (run: EdnRunner) => T,
    awaits?: (value: T) => ReadonlySet<string> | null,
  ): Promise<T> {
    const retained = new Set<Entry>();
    return this.#settleFrom(read, awaits, retained, 0).finally(() => {
      for (const entry of retained) entry.settlers -= 1;
      this.#forget();
    });
  }

  /** One round of `settle`: read, and if it named queries that are not current, wait and read again. */
  async #settleFrom<T>(
    read: (run: EdnRunner) => T,
    awaits: ((value: T) => ReadonlySet<string> | null) | undefined,
    retained: Set<Entry>,
    round: number,
  ): Promise<T> {
    if (round >= MAX_ROUNDS) throw new Error(`a reader named new queries for ${MAX_ROUNDS} rounds`);
    const reads = new Map<string, QueryRead>();
    const value = read(this.#runner(reads, retained));
    const awaited = awaits?.(value) ?? null;
    const stale = [...reads].flatMap(([edn, at]) =>
      at.current || (awaited !== null && !awaited.has(edn)) ? [] : [edn],
    );
    if (stale.length === 0) return value;
    await Promise.all(stale.map((edn) => this.ask(edn)));
    return this.#settleFrom(read, awaits, retained, round + 1);
  }

  #entry(edn: string): Entry {
    const known = this.#entries.get(edn);
    if (known !== undefined) {
      this.#entries.delete(edn);
      this.#entries.set(edn, known);
      return known;
    }
    const entry: Entry = {
      answer: null,
      read: NOT_ASKED,
      asking: null,
      watchers: 0,
      settlers: 0,
      waiting: [],
      listeners: new Set(),
      lapse: null,
    };
    this.#forget(1);
    this.#entries.set(edn, entry);
    return entry;
  }

  /** Reclaim unheld entries before inserting a new one or after a walk releases its entries. */
  #forget(reserve = 0): void {
    let spare = this.#entries.size + reserve - KEPT_UNWATCHED;
    for (const [edn, entry] of this.#entries) {
      if (spare <= 0) return;
      const held =
        entry.watchers > 0 ||
        entry.settlers > 0 ||
        entry.waiting.length > 0 ||
        entry.listeners.size > 0 ||
        entry.asking !== null;
      if (held) continue;
      entry.lapse?.();
      this.#entries.delete(edn);
      spare -= 1;
    }
  }

  /** Forget the failed answer to `edn` and ask it again: until it is answered it reads as never answered. */
  #askAgain(edn: string): void {
    const entry = this.#entry(edn);
    if (entry.answer === null || entry.answer.kind === "rows") return;
    entry.answer = null;
    this.#announce(entry);
    this.#askNow(edn, entry);
  }

  /** Tell `entry`'s readers, and the readers of any answer, that what it answers moved. */
  #announce(entry: Entry): void {
    this.#version += 1;
    for (const listener of entry.listeners) listener();
    for (const listener of this.#listeners) listener();
  }

  /** Ask after the caller's turn: a read during a render starts nothing until it is over. */
  #askLater(edn: string, entry: Entry): void {
    if (entry.asking === this.#generation()) return;
    queueMicrotask(() => this.#askNow(edn, entry));
  }

  #askNow(edn: string, entry: Entry): void {
    const generation = this.#generation();
    if (entry.asking === generation) return;
    if (this.#holds(entry.answer, generation)) return;
    entry.asking = generation;
    void this.#transport.run({ edn, budgetMs: this.#budgetMs }).then(
      (answer) => this.#land(edn, entry, answer),
      (error: unknown) =>
        this.#land(edn, entry, {
          kind: "error",
          name: error instanceof Error ? error.name : "Error",
          message: error instanceof Error ? error.message : String(error),
          generation,
        }),
    );
  }

  /**
   * When `answer` holds only until a time, tell its readers then that it
   * lapsed, and ask a watched query again.
   */
  #lapseAt(edn: string, entry: Entry, answer: QueryAnswer): void {
    entry.lapse?.();
    entry.lapse = null;
    if (answer.kind !== "rows" || answer.holdsUntilMs === undefined) return;
    entry.lapse = this.#clock.set(
      () => {
        entry.lapse = null;
        if (entry.watchers > 0) this.#askLater(edn, entry);
        this.#announce(entry);
      },
      Math.max(0, answer.holdsUntilMs - this.#clock.now()),
    );
  }

  #land(edn: string, entry: Entry, answer: QueryAnswer): void {
    if (entry.asking !== null && entry.asking <= answer.generation) entry.asking = null;
    if (entry.answer !== null && entry.answer.generation > answer.generation) return;
    const landed = sameRows(entry.answer, answer) ? { ...answer, rows: entry.answer.rows } : answer;
    entry.answer = landed;
    this.#lapseAt(edn, entry, landed);
    const ready = entry.waiting.filter((w) => w.generation <= landed.generation);
    entry.waiting = entry.waiting.filter((w) => w.generation > landed.generation);
    for (const waiter of ready) waiter.settle(landed);
    this.#announce(entry);
  }
}
