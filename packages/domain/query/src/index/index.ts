import { Context } from "effect";
import type { DatalogAnswer, Ir } from "@kb/datalog";
import { type KbNode, type NodeId, present, type StoredGraph, type StoreTx } from "@kb/model";
import { omitted } from "../ir/shown-query.ts";
import type { DerivedRef } from "./derived.ts";
import type { ClockSampler } from "../ir/kb-functions.ts";
import type { TextCandidates } from "./text-search.ts";

/** How an index is built beyond its nodes. */
export interface IndexOptions {
  /**
   * The derived ref attributes it builds: what the host's families declare
   * (`bundledDerived`, `derivedOf`), or the core table alone
   * (`derivedWith({})`). Required, so no host drops a family's references by
   * leaving it out.
   */
  readonly derived: readonly DerivedRef[];
  readonly unlisted?: readonly NodeId[];
  readonly textCandidates?: TextCandidates;
  /**
   * Where a run's clock sample comes from: the `Clock` and zone of the host
   * that builds the index (`clockSampler` in `@kb/model`), sampled once by a
   * run that calls a clocked kb function (`kb/today`, …) and never by any
   * other run, and by a remembered clocked answer to learn whether it still
   * holds. Without one, such a query fails naming the function; the index
   * never falls back to a wall clock of its own.
   */
  readonly clock?: ClockSampler;
}

/**
 * The node set an index answers over, and its point reads: the half of an
 * index that is a lookup, not a query engine. A host whose query engine runs
 * somewhere else (the page's, in a worker) keeps this half where its writes
 * run, so a write reads the nodes it touches synchronously; every
 * {@link KbIndex} is one too.
 */
export interface NodeIndex {
  /** Bumps on every `rebuild` / `applyTx` / `withVirtual` that changes something. */
  readonly generation: number;

  /** Replace the stored node set. The virtual set (see `withVirtual`) survives. */
  rebuild(nodes: ReadonlyArray<KbNode>): void;

  /**
   * Apply one committed transaction. Implementations should do this
   * incrementally and may fall back to a full `rebuild` whenever the tx is
   * outside what their incremental path covers.
   */
  applyTx(tx: StoreTx): void;

  getNode(id: NodeId): KbNode | undefined;

  /**
   * The ids `node` points at, read as the index reads references: its
   * children, its ref values and every carrier of its derived relations
   * (`DerivedRef`), resolvable or not. Asked of any node, stored or only planned, so a
   * write can be read for what it would point at before it lands.
   */
  referencesOf(node: KbNode): ReadonlySet<NodeId>;

  /**
   * The nodes `id` points at by the derived attribute `attr` (`DerivedRef`),
   * as its facts state them: each target of the attribute's carriers that
   * the index holds, once, in the order the carriers read them. None for a
   * node the index does not hold or an attribute it does not derive. A
   * cardinality-one attribute answers at most one: `:node/owner`, who seeds
   * the node.
   */
  related(id: NodeId, attr: DerivedRef["attr"]): readonly NodeId[];

  /**
   * The fields through which `node` references `target` in the reference
   * relation (`:node/mentions`), whichever carrier reads it: the field of a
   * ref value, of a text value holding a `[[target]]` token, or of a value a
   * family's carrier reads (a date, for its day). Empty when the reference
   * is in no field (the node's own text) or there is none. Asked of any
   * node, as `referencesOf` is.
   */
  referenceFields(node: KbNode, target: NodeId): ReadonlySet<NodeId>;

  /**
   * The nodes that refer to each of `ids`, virtual ones among them, sorted by
   * id: each that holds a value of it as a field, or points at it by the
   * reference relation (`:node/mentions`), whichever carrier reads it. A value
   * of a field that does not keep what it names (`isWeakField`) is no reference
   * here, and being a parent is none. An id asked about need not be of a node
   * the index holds, and a node that refers to itself is among its own.
   *
   * Every node is looked at once however many ids are asked about, and nothing
   * is kept, so ask of all of them together.
   */
  referrersOf(ids: Iterable<NodeId>): ReadonlyMap<NodeId, readonly NodeId[]>;

  /**
   * The ids `node` refers to, as {@link referrersOf} counts them. Asked of any
   * node, as `referencesOf` is, so a plan can ask it of a node it has written
   * and nobody has stored.
   */
  refersTo(node: KbNode): ReadonlySet<NodeId>;

  /** Every node the index answers over — stored plus virtual. */
  allNodes(): Iterable<KbNode>;

  /**
   * Every node in Trash, each with its root (`trashedIn` in `@kb/model`):
   * what a list read by code leaves out, as `shownQuery` leaves it out of a
   * query. Read once, and the same map until a change moves what is in it.
   */
  readonly trashed: ReadonlyMap<NodeId, NodeId>;
  readonly unlistedRoots: readonly NodeId[];

  /**
   * The stored nodes: everything except the virtual set. This is what a
   * write is planned over and checked against, and the reason the rule "a
   * virtual node must never reach the store" is enforced by the index rather
   * than remembered at each call site. It is the index's own state, read in
   * place: after the next change it answers for what that left.
   */
  readonly stored: StoredGraph;

  /** {@link stored} as a list, which the next change leaves as it is. */
  storedNodes(): Array<KbNode>;

  /**
   * Whether `id` is one of the index's virtual nodes: served from a source
   * that is not the store (a saved query's `.edn`), which a stored node of
   * the same id would shadow. The commit refuses a person's write to one
   * for that reason.
   */
  isVirtual(id: NodeId): boolean;

  /**
   * Case-insensitive substring search over node text and node title
   * (`nodeTitleOf`: DESIGN.md → Data model → tag behaviours), sorted by id.
   * What is in Trash ({@link trashed}) is no hit, so it takes no place of
   * `limit`, but where the caller asks for it too (`withTrashed`).
   */
  search(text: string, limit?: number, withTrashed?: boolean): Array<KbNode>;

  /**
   * Index-only nodes: they answer queries and never reach the store. A
   * session holds its root's saved query files so. Replaces the set wholesale;
   * a stored node of the same id always wins. What changes is the set's
   * delta, applied as a transaction is: a node that reads the same stays as
   * it is, and an answer that read none of what moved still holds.
   */
  withVirtual(nodes: ReadonlyArray<KbNode>): void;
}

export function liveNodes(index: NodeIndex): KbNode[] {
  const excluded = omitted(index);
  return index.storedNodes().filter(({ id }) => !excluded.has(id));
}

const ASKED = "who refers to each of them was asked of the index";

/**
 * The nodes outside `members` that refer to one of them, each once, sorted by
 * id: who would miss them, were they gone. A node is asked of with everything
 * that would go with it (`goingWith` in `@kb/model`), since a reference to one
 * under it breaks as one to it does. `referrers` is what the index answered of
 * them and of any others ({@link NodeIndex.referrersOf}), asked once for all.
 */
export function referrersInto(
  referrers: ReadonlyMap<NodeId, readonly NodeId[]>,
  members: ReadonlySet<NodeId>,
): readonly NodeId[] {
  return [...new Set([...members].flatMap((id) => present(referrers.get(id), ASKED)))]
    .filter((id) => !members.has(id))
    .toSorted();
}

/** One query as an engine is asked it: datalog, and the inputs after `$` its `:in` names. */
export interface AskedQuery {
  readonly edn: string;
  readonly inputs?: readonly unknown[] | undefined;
  /** Whether its rows are for a person to see, so that what is in Trash is left out (`shownQuery`). */
  readonly shown?: boolean | undefined;
}

/**
 * The one owner of "the current graph as something you can ask questions of".
 *
 * A kb session has exactly two collaborators: {@link KbStore}, which owns the
 * committed truth (`.kb/nodes.jsonl`), and this, which owns everything derived
 * from it — the relations a query reads, the node lookup, text search. Nothing
 * outside an implementation of this port may hold a query engine handle, and
 * nothing beside it may hold a second copy of the node set: a service standing
 * next to a `qdb` field is the parallel path Rule 1 forbids.
 *
 * The index is derived and rebuildable. `rebuild` is always correct, so any
 * incremental path an implementation takes is an optimisation it may abandon
 * (see {@link NodeIndex.applyTx}), never a source of truth.
 *
 * Reads are synchronous. Every caller today is inside an `Effect.try` that
 * assumes a synchronous throw; an implementation whose point reads are async
 * (a SQLite index) would change three surfaces. Recorded as a `#gap`, not
 * papered over here.
 */
export interface KbIndex extends NodeIndex {
  /**
   * Replace the full query index's derived-reference definition. Rebuild
   * its facts and point reads over the same stored and virtual nodes,
   * preserving ids, advancing generation and forgetting cached answers.
   */
  setDerived(derived: readonly DerivedRef[]): void;

  /**
   * Raw datalog in the engine's own dialect, as rows. Engine-specific by
   * construction: this is the surface `graph.query` / `kb query` / the WS
   * `subscribe` frame expose to users, EDN and all.
   *
   * The rows stand in the one order the graph and the query decide
   * (DESIGN.md → Query layer → One order), whatever edits brought the index
   * to this graph: an index kept in step and one built fresh give the same
   * rows in the same places.
   */
  runDatalog(edn: string, ...inputs: ReadonlyArray<unknown>): Array<Array<unknown>>;

  /** {@link runDatalog}'s rows as a person is shown them, without what is in Trash (`shownQuery`). */
  showDatalog(edn: string, ...inputs: ReadonlyArray<unknown>): Array<Array<unknown>>;

  /**
   * The answer to one request: its rows, and until when they hold. A query
   * that read the clock (`kb/today`, …) answers for a while only
   * (`HostFunction.until`), one that did not until the graph moves (null).
   */
  answerDatalog(asked: AskedQuery): DatalogAnswer;

  /**
   * Retain this no-input query's answer beyond ordinary cache eviction until
   * the returned release is called. Each read of a retained answer returns
   * the same object until a graph change invalidates it or its clock expires.
   */
  retainDatalog(edn: string): () => void;

  /**
   * {@link runDatalog} of a query already read, for a caller that builds its
   * query as IR rather than as text.
   */
  run(ir: Ir, ...inputs: ReadonlyArray<unknown>): Array<Array<unknown>>;
}

export class KbIndexService extends Context.Service<KbIndexService, KbIndex>()("kb/KbIndex") {}
