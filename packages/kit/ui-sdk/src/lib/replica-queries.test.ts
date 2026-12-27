import { describe, expect, it } from "vitest";
import type { KbNode } from "@kb/model";
import { answerOf, GraphIndex, derivedWith } from "@kb/query";
import {
  type AnswerClock,
  type QueryAnswer,
  QueryFailure,
  type QueryRequest,
  type QueryTransport,
  ReplicaQueries,
} from "./replica-queries.ts";

const clock = () => performance.now();

/** The wall clock and timers of a test that does not move time. */
const wall: AnswerClock = {
  now: () => Date.now(),
  set: (run, ms) => {
    const handle = setTimeout(run, ms);
    return () => clearTimeout(handle);
  },
};

/** A wall clock a test moves by hand, firing the timers it passes. */
function handClock(startMs: number) {
  let nowMs = startMs;
  const timers = new Set<{ readonly at: number; readonly run: () => void }>();
  const wallClock: AnswerClock = {
    now: () => nowMs,
    set: (run, ms) => {
      const timer = { at: nowMs + ms, run };
      timers.add(timer);
      return () => timers.delete(timer);
    },
  };
  return {
    clock: wallClock,
    advance: (ms: number) => {
      nowMs += ms;
      for (const timer of [...timers].filter((t) => t.at <= nowMs)) {
        timers.delete(timer);
        timer.run();
      }
    },
    nowMs: () => nowMs,
  };
}

function node(id: string, text = id): KbNode {
  return {
    id,
    text,
    props: {},
    children: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const IDS = "[:find ?id :where [?n :node/id ?id]]";

/**
 * A transport over a real index whose answers the test releases by hand, so
 * it can see what the page holds while a query is out.
 */
function heldTransport(index: GraphIndex) {
  const out: Array<{ request: QueryRequest; release: () => void }> = [];
  const transport: QueryTransport = {
    run: (request) =>
      new Promise<QueryAnswer>((resolve) => {
        out.push({ request, release: () => resolve(answerOf(index, request, clock)) });
      }),
  };
  return {
    transport,
    out,
    releaseAll: async () => {
      for (const ask of out.splice(0)) ask.release();
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

const textOf = (id: string) =>
  `[:find ?t :where [?n :node/id ${JSON.stringify(id)}] [?n :node/text ?t]]`;

const turn = () => new Promise((r) => setTimeout(r, 0));

function idsOf(answer: QueryAnswer | null): string[] {
  if (answer?.kind !== "rows") return [];
  return answer.rows.map(([id]) => String(id)).toSorted();
}

describe("the page's query answers", () => {
  it("asks a query once however many read it before it is answered", async () => {
    const index = new GraphIndex([node("a")], { derived: derivedWith({}) });
    const held = heldTransport(index);
    const queries = new ReplicaQueries(held.transport, () => index.generation, wall);
    expect(queries.read(IDS)).toEqual({ answer: null, current: false });
    queries.read(IDS);
    queries.watch(IDS);
    await turn();
    expect(held.out).toHaveLength(1);
    await held.releaseAll();
    const read = queries.read(IDS);
    expect([idsOf(read.answer), read.current]).toEqual([["a"], true]);
  });

  it("answers a reader without what is in Trash, and a program as it asked", async () => {
    const trash = { ...node("sys.trash"), children: ["b"] };
    const index = new GraphIndex([node("a"), node("b"), trash], { derived: derivedWith({}) });
    const held = heldTransport(index);
    const queries = new ReplicaQueries(held.transport, () => index.generation, wall);
    queries.read(IDS);
    const program = queries.once({ edn: IDS });
    await turn();
    await held.releaseAll();
    expect(idsOf(queries.read(IDS).answer)).toEqual(["a", "sys.trash"]);
    expect(idsOf(await program)).toEqual(["a", "b", "sys.trash"]);
  });

  it("keeps the last answer, not current, until the replica's next one arrives", async () => {
    const index = new GraphIndex([node("a")], { derived: derivedWith({}) });
    const held = heldTransport(index);
    const queries = new ReplicaQueries(held.transport, () => index.generation, wall);
    queries.watch(IDS);
    await turn();
    await held.releaseAll();
    index.applyTx({ upserts: [node("b")], deletes: [] });
    queries.moved();
    await turn();
    const stale = queries.read(IDS);
    expect([idsOf(stale.answer), stale.current]).toEqual([["a"], false]);
    expect(held.out).toHaveLength(1);
    await held.releaseAll();
    const fresh = queries.read(IDS);
    expect([idsOf(fresh.answer), fresh.current]).toEqual([["a", "b"], true]);
  });

  it("asks a query no one watches again only when it is read", async () => {
    const index = new GraphIndex([node("a")], { derived: derivedWith({}) });
    const held = heldTransport(index);
    const queries = new ReplicaQueries(held.transport, () => index.generation, wall);
    queries.read(IDS);
    await turn();
    await held.releaseAll();
    index.applyTx({ upserts: [node("b")], deletes: [] });
    queries.moved();
    await turn();
    expect(held.out).toHaveLength(0);
    queries.read(IDS);
    await turn();
    expect(held.out).toHaveLength(1);
  });

  it("a new answer with the same rows keeps the rows the page has", async () => {
    const index = new GraphIndex([node("a"), node("b")], { derived: derivedWith({}) });
    // Rows that cross a worker arrive as new arrays.
    const queries = new ReplicaQueries(
      { run: async (request) => structuredClone(answerOf(index, request, clock)) },
      () => index.generation,
      wall,
    );
    const first = await queries.ask(IDS);
    index.applyTx({ upserts: [node("a", "typed")], deletes: [] });
    const second = await queries.ask(IDS);
    expect(second.generation).toBeGreaterThan(first.generation);
    expect(second.kind === "rows" && first.kind === "rows" && second.rows === first.rows).toBe(
      true,
    );
    index.applyTx({ upserts: [node("c")], deletes: [] });
    const third = await queries.ask(IDS);
    expect(idsOf(third)).toEqual(["a", "b", "c"]);
  });

  it("a read is the same object until its answer or currency moves", async () => {
    const index = new GraphIndex([node("a")], { derived: derivedWith({}) });
    const held = heldTransport(index);
    const queries = new ReplicaQueries(held.transport, () => index.generation, wall);
    queries.read(IDS);
    await turn();
    await held.releaseAll();
    expect(queries.read(IDS)).toBe(queries.read(IDS));
  });

  it("a runner throws a refused query as the engine threw it", async () => {
    const index = new GraphIndex([node("a")], { derived: derivedWith({}) });
    const queries = new ReplicaQueries(
      { run: async (request) => answerOf(index, request, clock) },
      () => index.generation,
      wall,
    );
    const bad = "[:find ?x :where [?y :node/id ?z]]";
    await queries.ask(bad);
    expect(() => queries.runner()(bad)).toThrow(expect.objectContaining({ name: "DatalogError" }));
  });

  it("a failure asks its query again, and only while it stands", async () => {
    const index = new GraphIndex([node("a")], { derived: derivedWith({}) });
    let asked = 0;
    const queries = new ReplicaQueries(
      {
        run: async (request) => {
          asked += 1;
          if (asked > 2) return answerOf(index, request, clock);
          return { kind: "over-budget", budgetMs: 3000, generation: index.generation };
        },
      },
      () => index.generation,
      wall,
    );
    const failed = (): QueryFailure => {
      try {
        queries.runner()(IDS);
      } catch (error) {
        if (error instanceof QueryFailure) return error;
      }
      throw new Error("the query did not fail");
    };
    await queries.ask(IDS);
    // As of now it stays failed however often it is read.
    expect(failed().name).toBe("QueryOverBudget");
    await turn();
    expect(asked).toBe(1);

    const first = failed();
    first.retry();
    // Until it is answered it reads as never answered.
    expect(queries.runner()(IDS)).toEqual([]);
    await turn();
    expect(asked).toBe(2);
    failed().retry();
    await turn();
    expect(queries.runner()(IDS)).toEqual([["a"]]);
    // It has been answered since: an old failure asks nothing.
    first.retry();
    await turn();
    expect([asked, queries.runner()(IDS)]).toEqual([3, [["a"]]]);
  });

  it("settles a reader that chains its queries, as an in-process runner reads it", async () => {
    const index = new GraphIndex([node("a", "b"), node("b", "c"), node("c", "done")], {
      derived: derivedWith({}),
    });
    const queries = new ReplicaQueries(
      { run: async (request) => answerOf(index, request, clock) },
      () => index.generation,
      wall,
    );
    const follow = (run: (edn: string) => unknown[][]) => {
      const path = ["a"];
      for (let hop = 0; hop < 3; hop += 1) {
        const [row] = run(textOf(path.at(-1) ?? ""));
        if (row === undefined) break;
        path.push(String(row[0]));
      }
      return path;
    };
    const direct = follow((edn) => index.runDatalog(edn));
    expect(await queries.settle(follow)).toEqual(direct);
  });

  it("settles only the queries a reader's awaits names, reading the rest as they stand", async () => {
    const index = new GraphIndex([node("a", "b")], { derived: derivedWith({}) });
    const other = textOf("a");
    const queries = new ReplicaQueries(
      {
        // `other` never answers: a settle that waited for it would never return.
        run: (request) =>
          request.edn === other
            ? new Promise<QueryAnswer>(() => {})
            : Promise.resolve(answerOf(index, request, clock)),
      },
      () => index.generation,
      wall,
    );
    const read = (run: (edn: string) => unknown[][]) => ({
      ids: run(IDS).length,
      other: run(other).length,
    });
    expect(await queries.settle(read, () => new Set([IDS]))).toEqual({ ids: 1, other: 0 });
  });

  it("a clocked answer lapses at the next local midnight, and a watched one is asked again", async () => {
    // 2026-03-10T22:00:00Z: 23:00 in Amsterdam, an hour before its midnight.
    const hand = handClock(Date.UTC(2026, 2, 10, 22));
    const index = new GraphIndex([node("a")], {
      derived: derivedWith({}),
      clock: () => ({ nowMs: hand.nowMs(), timeZone: "Europe/Amsterdam" }),
    });
    let asked = 0;
    const queries = new ReplicaQueries(
      {
        run: async (request) => {
          asked += 1;
          return answerOf(index, request, clock);
        },
      },
      () => index.generation,
      hand.clock,
    );
    const TODAY = "[:find ?d :where [(kb/today) ?d]]";
    const release = queries.watch(TODAY);
    await turn();
    expect(idsOf(queries.read(TODAY).answer)).toEqual(["2026-03-10"]);
    expect(queries.read(TODAY).current).toBe(true);

    hand.advance(59 * 60_000);
    expect(queries.read(TODAY).current).toBe(true);
    expect(asked).toBe(1);

    // Midnight in Amsterdam: the answer lapses, and the watched query is asked again.
    hand.advance(60_000);
    expect(queries.read(TODAY).current).toBe(false);
    await turn();
    expect(asked).toBe(2);
    expect(idsOf(queries.read(TODAY).answer)).toEqual(["2026-03-11"]);
    expect(queries.read(TODAY).current).toBe(true);
    release();
  });

  it("a query that reads no clock holds until the graph moves, however long", async () => {
    const hand = handClock(Date.UTC(2026, 2, 10, 22));
    const index = new GraphIndex([node("a")], { derived: derivedWith({}) });
    const queries = new ReplicaQueries(
      { run: async (request) => answerOf(index, request, clock) },
      () => index.generation,
      hand.clock,
    );
    await queries.ask(IDS);
    hand.advance(7 * 86_400_000);
    expect(queries.read(IDS).current).toBe(true);
  });

  it("an answer that read an instant is asked again on the refresh cadence", async () => {
    const hand = handClock(Date.UTC(2026, 2, 10, 12));
    const index = new GraphIndex([node("a")], {
      derived: derivedWith({}),
      clock: () => ({ nowMs: hand.nowMs(), timeZone: "UTC" }),
    });
    const queries = new ReplicaQueries(
      { run: async (request) => answerOf(index, request, clock) },
      () => index.generation,
      hand.clock,
    );
    const NOW = "[:find ?t :where [(kb/instant-now) ?t]]";
    const release = queries.watch(NOW);
    await turn();
    const first = idsOf(queries.read(NOW).answer);
    hand.advance(60_000);
    await turn();
    expect(idsOf(queries.read(NOW).answer)).not.toEqual(first);
    release();
  });
});
