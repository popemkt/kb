import {
  KeptWalks,
  programOf,
  runProgram,
  touches,
  type DatalogAnswer,
  type Host,
  type Ir,
  type Program,
  type Run,
} from "@kb/datalog";
import type { KbNode, NodeId, StoredGraph, StoreTx } from "@kb/model";
import { KB_DIALECT, parseEdn } from "../ir/kb-dialect.ts";
import { kbFunctions, type ClockSampler } from "../ir/kb-functions.ts";
import { shownQuery } from "../ir/shown-query.ts";
import type { DerivedRef } from "./derived.ts";
import type { AskedQuery, IndexOptions, KbIndex } from "./index.ts";
import { NodeFacts } from "./node-facts.ts";
import { NodeTable, type NodeChange } from "./node-table.ts";

/** How many answers an index remembers, least recently asked forgotten first. */
const KEPT_ANSWERS = 256;

/** An answer with more rows than this is not remembered: the bound on what one remembered answer holds. */
const KEPT_ROWS = 50_000;

/** What a query's answer is kept under: its text, and what is shown of it apart from what a program is given. */
const keyOf = ({ edn, shown }: AskedQuery): string => (shown === true ? `shown ${edn}` : edn);

/**
 * The one {@link KbIndex} implementation: a {@link NodeTable}, and datalog
 * over it (`@kb/datalog`).
 *
 * The facts a query reads are the table's own nodes, so there is nothing to
 * build before the first one and nothing to rebuild after a write. What a
 * run reads of an attribute is kept (`NodeFacts`), and a transaction moves only
 * that. It also says which facts moved, which is what decides the answers
 * still standing, and the walks.
 */
export class GraphIndex implements KbIndex {
  readonly #table: NodeTable;
  readonly unlistedRoots: readonly NodeId[];
  /** The table as relations, and the walks taken over them, from the first run after a rebuild. */
  #read: { readonly facts: NodeFacts; readonly keptWalks: KeptWalks } | null = null;
  /** The derived ref attributes this index builds (`DerivedRef`). */
  #derived: readonly DerivedRef[];
  readonly #clock: ClockSampler | undefined;
  /** Answers by {@link keyOf}, least recently asked first; each held until a transaction touches its read set. */
  readonly #answers = new Map<string, Run>();
  readonly #retained = new Map<string, { readers: number; answer: Run | undefined }>();
  #runs = 0;
  #rebuilds = 0;

  /**
   * An index over `nodes`, deriving the ref attributes `derived` names. A
   * host builds its index with what its families declare (`bundledDerived`
   * in `@kb/bundled`).
   */
  constructor(nodes: ReadonlyArray<KbNode>, options: IndexOptions) {
    this.#derived = options.derived;
    this.#clock = options.clock;
    this.#table = new NodeTable(nodes, options.derived, options.textCandidates, options.unlisted);
    this.unlistedRoots = this.#table.unlistedRoots;
  }

  get generation(): number {
    return this.#table.generation;
  }

  /** How many times the whole node set was replaced since construction, which no transaction does. */
  get rebuilds(): number {
    return this.#rebuilds;
  }

  /**
   * Query runs since construction: an answer it remembered and gave again
   * is not one. What the read-set benchmark counts.
   */
  get runs(): number {
    return this.#runs;
  }

  rebuild(nodes: ReadonlyArray<KbNode>): void {
    this.#table.rebuild(nodes);
    this.#replaced();
  }

  setDerived(derived: readonly DerivedRef[]): void {
    this.#derived = derived;
    this.#table.setDerived(derived);
    this.#replaced();
  }

  #replaced(): void {
    this.#rebuilds += 1;
    this.#read = null;
    this.#forgetAnswers(() => true);
  }

  applyTx(tx: StoreTx): void {
    this.#follow(this.#table.change(tx));
  }

  /**
   * The virtual set's delta is a transaction like any other
   * (`NodeTable.changeVirtual`): only the answers that read what it moved
   * are forgotten.
   */
  withVirtual(nodes: ReadonlyArray<KbNode>): void {
    this.#follow(this.#table.changeVirtual(nodes));
  }

  /** Bring what has been read up to a change the table took, and forget the walks and the answers it touches. */
  #follow(change: NodeChange | null): void {
    if (change === null || this.#read === null) return;
    const changed = this.#read.facts.follow(change);
    this.#read.keptWalks.follow(changed);
    this.#forgetAnswers((kept) => touches(kept.reads, changed));
  }

  #forgetAnswers(forget: (answer: Run) => boolean): void {
    for (const [edn, kept] of this.#answers) {
      if (forget(kept)) this.#answers.delete(edn);
    }
    for (const entry of this.#retained.values()) {
      if (entry.answer !== undefined && forget(entry.answer)) entry.answer = undefined;
    }
  }

  retainDatalog(edn: string): () => void {
    let entry = this.#retained.get(edn);
    if (entry === undefined) {
      entry = { readers: 0, answer: this.#answers.get(edn) };
      this.#answers.delete(edn);
      this.#retained.set(edn, entry);
    }
    entry.readers += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      entry.readers -= 1;
      if (entry.readers === 0) {
        entry.answer = undefined;
        this.#retained.delete(edn);
      }
    };
  }

  runDatalog(edn: string, ...inputs: ReadonlyArray<unknown>): Array<Array<unknown>> {
    return this.answerDatalog({ edn, inputs }).rows;
  }

  showDatalog(edn: string, ...inputs: ReadonlyArray<unknown>): Array<Array<unknown>> {
    return this.answerDatalog({ edn, inputs, shown: true }).rows;
  }

  /**
   * The answer to `asked`, run again only when a transaction since the last
   * run touched what that run read (`touches`), or a clocked answer's time
   * is up. A query with inputs is run every time: its answer depends on
   * them. The rows of a remembered answer are the same arrays each time it
   * is given, and no caller may change them.
   */
  answerDatalog(asked: AskedQuery): DatalogAnswer {
    const { edn, inputs = [], shown } = asked;
    const run = (): Run =>
      this.#answer(
        shown === true
          ? shownQuery(edn, inputs, this.unlistedRoots)
          : programOf(parseEdn(edn), KB_DIALECT, inputs),
      );
    if (inputs.length > 0) return run().answer;
    const key = keyOf(asked);
    const retained = this.#retained.get(key);
    const kept = retained === undefined ? this.#answers.get(key) : retained.answer;
    if (kept !== undefined && this.#holds(kept.answer)) {
      if (retained === undefined) {
        this.#answers.delete(key);
        this.#answers.set(key, kept);
      }
      return kept.answer;
    }
    const made = run();
    if (retained !== undefined) {
      retained.answer = made;
      return made.answer;
    }
    this.#answers.delete(key);
    if (made.answer.rows.length <= KEPT_ROWS) {
      this.#answers.set(key, made);
      for (const oldest of this.#answers.keys()) {
        if (this.#answers.size <= KEPT_ANSWERS) break;
        this.#answers.delete(oldest);
      }
    }
    return made.answer;
  }

  /** Whether a remembered answer still holds now: one that read the clock holds until its time. */
  #holds(kept: DatalogAnswer): boolean {
    if (kept.holdsUntilMs === null) return true;
    return this.#clock !== undefined && this.#clock().nowMs < kept.holdsUntilMs;
  }

  #answer(program: Program): Run {
    this.#runs += 1;
    this.#read ??= {
      facts: new NodeFacts(this.#table, this.#derived),
      keptWalks: new KeptWalks(),
    };
    const host: Host = {
      ...this.#read,
      functions: kbFunctions(this.#clock, "this index was built without one"),
    };
    return runProgram(program, host);
  }

  run(ir: Ir, ...inputs: ReadonlyArray<unknown>): Array<Array<unknown>> {
    return this.#answer(programOf(ir, KB_DIALECT, inputs)).answer.rows;
  }

  referencesOf(node: KbNode): ReadonlySet<NodeId> {
    return this.#table.referencesOf(node);
  }

  related(id: NodeId, attr: DerivedRef["attr"]): readonly NodeId[] {
    return this.#table.related(id, attr);
  }

  referenceFields(node: KbNode, target: NodeId): ReadonlySet<NodeId> {
    return this.#table.referenceFields(node, target);
  }

  referrersOf(ids: Iterable<NodeId>): ReadonlyMap<NodeId, readonly NodeId[]> {
    return this.#table.referrersOf(ids);
  }

  refersTo(node: KbNode): ReadonlySet<NodeId> {
    return this.#table.refersTo(node);
  }

  getNode(id: NodeId): KbNode | undefined {
    return this.#table.getNode(id);
  }

  allNodes(): Iterable<KbNode> {
    return this.#table.allNodes();
  }

  get trashed(): ReadonlyMap<NodeId, NodeId> {
    return this.#table.trashed;
  }

  get stored(): StoredGraph {
    return this.#table.stored;
  }

  storedNodes(): Array<KbNode> {
    return this.#table.storedNodes();
  }

  isVirtual(id: NodeId): boolean {
    return this.#table.isVirtual(id);
  }

  search(...args: Parameters<KbIndex["search"]>): Array<KbNode> {
    return this.#table.search(...args);
  }
}
