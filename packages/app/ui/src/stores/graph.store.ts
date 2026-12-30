/**
 * The browser's live graph: the replica every projection reads, the write
 * history over it, and where the page stands in it — the zoom root and the
 * ontology scope, and what the scope shows (`scopedWireOf`, `shownNodesOf`).
 * It names no projection. The projection the page stands in reads its rows
 * from this store, so they are never out of step with it; what the
 * projection holds of its own — which rows are open, and its focus — follows
 * each move through `PageProjection`, the port a plugin provides.
 */
import { useSyncExternalStore } from "react";
import { create } from "zustand";
import {
  getPath,
  inScope,
  isSpent,
  navigate,
  type OutlineLocation,
  outlineLocationOf,
  outlinePath,
  replacePath,
  shownNodesOf,
  subscribePath,
  type GraphChange,
  EMPTY_PROJECTION,
  type PageEntry,
  type PageGraphState,
  type PageProjection,
  PageProjectionService,
  type RemoteIndex,
  type ScopeSource,
  toast,
  UNDO_DEPTH,
  WORKSPACE_ROOT_ID,
  type NodeMap,
  type OutlineNode,
  type QueryAnswers,
  ReplicaQueries,
} from "@kb/ui-sdk";
import type { GraphLoadSource } from "@/api/graph";
import { followProvided, portSlot } from "@/stores/port-slot";
import type { ActionRequest, WireNode } from "@kb/contracts";
import { nodeTitleOf } from "@kb/model";
import {
  hasPlacement,
  inPlaceOf,
  placedAmong,
  uncounted,
  type HistoryAction,
  type HistoryDirection,
  type Placement,
} from "@/lib/history-action";
import { resolveScope } from "@/lib/ontology-scope";
import { pageClock, replicaOver } from "@/session/engine";
import { ingestBrowserTx, installBrowserNodes, replaceBrowserSession } from "@/session/runtime";
import { useUiStore } from "@/stores/ui.store";

/** Who listens for an answer arriving, whichever replica's answers it is. */
const answerListeners = new Set<() => void>();

/**
 * Listen for an answer to any of the page's queries arriving: what a reader
 * of the answers follows beside the graph (`pageGraph`). It outlives a load,
 * which brings new answers.
 */
export function subscribeAnswers(listener: () => void): () => void {
  answerListeners.add(listener);
  return () => answerListeners.delete(listener);
}

/** The replica's query answers over `index`'s engine, told to the page's answer listeners. */
function answersOver(index: RemoteIndex): QueryAnswers {
  const queries = new ReplicaQueries(index.transport, () => index.generation, pageClock);
  queries.subscribe(() => {
    for (const listener of answerListeners) listener();
  });
  return queries;
}

/**
 * One write of the page's in its history: the actions that take it back, and,
 * once it is taken back, those that make it again. The entry is the write's
 * identity: it stays the same as it moves between the stacks. A row's own
 * history reads where the person was and the caret went (`PageEntry`).
 */
export interface UndoEntry extends PageEntry {
  inverse: readonly HistoryAction[];
  /**
   * It was refused when it was last tried, and the person was told. It keeps
   * its place and is tried again, since what refused it may be taken back by
   * then. `now`: refused as it was tried, so a press tries it first and goes on
   * past it when it is refused again. `later`: refused by the server, after the
   * press that tried it was over, so no press can both try it and go on: the
   * next one goes past it untried, and the one after tries it.
   */
  refused?: "now" | "later" | undefined;
}

/** What one press of undo or redo tries, in this order: the steps `again`, then `entry`. */
export interface HistoryStep {
  /**
   * The newest step not refused before, or null. It is counted as taken from
   * the press on (it is in the other stack), so the next press finds the one
   * before it.
   */
  readonly entry: UndoEntry | null;
  /** The steps newer than `entry` that were refused before and are to be tried again, newest first. */
  readonly again: readonly UndoEntry[];
  /** The stack as the press found it, which says where a step goes back to. */
  readonly found: readonly UndoEntry[];
}

/** The steps of a stack that stand: what a row's own history reads of the page's. */
export const standing = (stack: readonly UndoEntry[]): UndoEntry[] =>
  stack.filter((entry) => entry.refused === undefined);

/** Typing in one node's text, made while `mark` was the history's last entry (null: it had none). */
interface Typing {
  readonly nodeId: string;
  readonly mark: UndoEntry | null;
  readonly before: string;
  readonly after: string;
}

/**
 * The store: the page's graph state (`PageGraphState`) and the rest of what
 * it holds. The index is built once in `hydrateFromWire`, `applyTx` is
 * incremental, and a snapshot resync rebuilds it; it is the same instance
 * across an ontology scope, so writes, backlinks and #query nodes keep honest
 * reach while what the page shows is restricted to the scope's members
 * (`scopedWireOf`).
 */
interface GraphState extends PageGraphState {
  /** The replica: its node set here, its engine in a worker (`replicaOver`). */
  readonly index: RemoteIndex | null;
  rev: number;
  /** Whose graph this is; null while the page has not loaded. */
  loadSource: GraphLoadSource | null;
  /** Non-fatal resolution warnings (cycle, bad EDN, unknown ref, cap). */
  ontologyWarnings: string[];
  /** rootNodeId to return to when the scope is left. */
  preScopeRootId: string | null;
  undoStack: UndoEntry[];
  redoStack: UndoEntry[];

  /** Load a snapshot: its nodes, its rev, and which of them are virtual (`GraphSnapshot.virtual`). */
  hydrateFromWire: (
    nodes: WireNode[],
    rev: number,
    source: GraphLoadSource,
    virtual?: readonly string[],
  ) => void;
  /** Apply node-level delta (optimistic edits + WS tx); `virtual` is the virtual set, when it moved. */
  applyTx: (
    upserts: WireNode[],
    deletes: string[],
    opts?: { rev?: number; virtual?: readonly WireNode[] },
  ) => void;
  /** Re-read the snapshot after the shared local action advanced the existing index. */
  syncFromIndex: () => void;
  /** Full-snapshot resync (rev gap) that preserves zoom and scope. */
  refreshFromWire: (nodes: WireNode[], rev: number, virtual?: readonly WireNode[]) => void;
  /** Enter (id) / leave (null) an ontology scope. */
  setOntologyScope: (id: string | null) => void;
  /**
   * Whether the page can show `id`, leaving the ontology scope when `id` is
   * outside it: a scope is never a dead end.
   */
  reach: (id: string) => boolean;
  zoomTo: (id: string) => void;
  zoomHome: () => void;
  /** Leave the ontology scope for where the page stood before it entered. */
  leaveScope: () => void;
  search: (query: string) => Array<{ id: string; text: string }>;
  /** Push an undo entry (trims redo tail). */
  recordUndo: (entry: UndoEntry) => void;
  /** What a press of `direction` tries (`HistoryStep`); null when there is nothing to try. */
  beginStep: (direction: HistoryDirection) => HistoryStep | null;
  /** `entry`, refused before, was taken after all: it goes to the other stack. */
  stepOver: (direction: HistoryDirection, entry: UndoEntry) => void;
  /** `entry` was not taken: it goes back to its place among `found`, the stack it was tried from. */
  stepBack: (direction: HistoryDirection, entry: UndoEntry, found: HistoryStep["found"]) => void;
  /**
   * Record a keystroke's text. It waits outside the history while the row is
   * edited, whose own text undo covers it (`joinTyping`).
   */
  recordTyping: (typed: Typing) => void;
  /**
   * Put the typing of every row but `edited`, the node whose text is being
   * edited now (null: none), into the history where it was done.
   */
  joinTyping: (edited: string | null) => void;
  /** Whether `edited`'s text was typed in since the history's last entry, and that is still there. */
  typedLast: (edited: string | null) => boolean;
  /** Drop the entry of a write that was refused itself: there is nothing to take back or make again. */
  dropUndo: (entry: UndoEntry) => void;
  /**
   * Leave `id` out of the history: the empty row a gesture made has gone
   * again with nothing in it (`PageGraphPort.drop`), so taking the gesture
   * back, or making it again, does the rest of what it did, if anything.
   */
  forgetNode: (id: string, dropped: Placement) => void;
}

/** Data half of `GraphState` — every member that is not a function. */
export type GraphStateData = {
  [K in keyof GraphState as GraphState[K] extends (...args: never) => unknown
    ? never
    : K]: GraphState[K];
};

export const initialGraphState: GraphStateData = {
  wireNodes: [],
  index: null,
  queries: null,
  rev: 0,
  loadSource: null,
  rootNodeId: WORKSPACE_ROOT_ID,
  homeRootId: WORKSPACE_ROOT_ID,
  ontologyId: null,
  ontologyMembers: null,
  ontologyWarnings: [],
  preScopeRootId: null,
  undoStack: [],
  redoStack: [],
};

const installed = portSlot<PageProjection>(EMPTY_PROJECTION);

/** The projection the page stands in now: the installed one, else {@link EMPTY_PROJECTION}. */
export const pageProjection = installed.current;

/** Listen for a change to what the projection holds of its own, or to which one is installed. */
export const subscribeProjection = installed.subscribe;

/**
 * Install the page's projection: the one a plugin provides while it is loaded
 * (`PageProjectionService`), or a test's stand-in. With none installed the
 * graph moves on its own: no one is told, and what a withdrawn projection
 * holds of its own stays as it was. One installed
 * after a graph has loaded follows it at once, as a fresh load: its expansion
 * is read again from storage, and its focus and transient rows start empty.
 * Installing the one already installed does nothing.
 */
export function providePageProjection(next: PageProjection): void {
  if (pageProjection() === next) return;
  installed.install(next);
  const state = useGraphStore.getState();
  if (state.index !== null) next.follow("load", state, state);
}

/**
 * Uninstall `leaving`, if it is still the one this store tells. It leaves
 * the page first, as a page move does, so an empty row it minted is pruned
 * rather than left behind.
 */
export function withdrawPageProjection(leaving: PageProjection): void {
  if (pageProjection() !== leaving) return;
  leaving.leave();
  installed.withdraw(leaving);
}

/** What the page shows of the graph now (`shownNodesOf`), each row at its default collapse. */
export function shownNodes(): NodeMap {
  return shownNodesOf(useGraphStore.getState());
}

/**
 * What the page shows of the graph, read by this component: for a reader of
 * what a row says (its text, its props), never of whether it is open.
 */
export function useShownNodes(): NodeMap {
  return useSyncExternalStore(useGraphStore.subscribe, shownNodes, shownNodes);
}

/** One node of what the page shows: this component re-renders when that node changes. */
export function useShownNode(id: string | null): OutlineNode | undefined {
  const read = () => (id === null ? undefined : shownNodes().get(id));
  return useSyncExternalStore(useGraphStore.subscribe, read, read);
}

/**
 * The resolution of scope `ontologyId` over `wire`, as the state holds it:
 * from the answers the page has, so a scope whose query is not answered yet
 * is resolved again when it is (`subscribeAnswers`, below).
 */
function scopeFields(
  wire: WireNode[],
  ontologyId: string | null,
  queries: QueryAnswers | null,
): Pick<GraphStateData, "ontologyMembers" | "ontologyWarnings"> {
  if (ontologyId === null) return { ontologyMembers: null, ontologyWarnings: [] };
  const resolution = resolveScope(wire, ontologyId, queries);
  return { ontologyMembers: resolution.members, ontologyWarnings: resolution.warnings };
}

/** Deleted nodes must not remain the zoom root. */
function clampedRoot(next: ScopeSource, prev: GraphStateData): string {
  return inScope(next, prev.rootNodeId) ? prev.rootNodeId : prev.homeRootId;
}

function now(): GraphState {
  return useGraphStore.getState();
}

/**
 * Move to `patch` by `change`: the projection follows first, then the store
 * moves once, and the queries the page keeps live are asked again.
 */
function moveTo(change: GraphChange, patch: Partial<GraphStateData>): void {
  const prev = now();
  pageProjection().follow(change, prev, { ...prev, ...patch });
  useGraphStore.setState(patch);
  now().queries?.moved();
}

/**
 * Replace the whole graph state with `next`, as a load the projection follows:
 * how a test stands a fresh, unloaded graph up.
 */
export function replaceGraph(next: GraphStateData): void {
  pageProjection().follow("load", now(), next);
  useGraphStore.setState(next);
}

// The replica's moves.

function hydrateFromWire(
  wireNodes: WireNode[],
  rev: number,
  source: GraphLoadSource,
  virtual: readonly string[] = [],
): void {
  // A fresh load starts unscoped; App re-applies the URL scope after.
  now().index?.close();
  typing = [];
  const served = new Set(virtual);
  const index = replicaOver(wireNodes.filter((node) => !served.has(node.id)));
  const queries = answersOver(index);
  replaceBrowserSession({ nodes: wireNodes, rev, virtual }, index, queries, {
    onLocalCommit: syncFromIndex,
    applyServerTx: (tx, txRev, moved) =>
      applyTx(tx.upserts, tx.deletes, {
        rev: txRev,
        ...(moved === undefined ? {} : { virtual: moved }),
      }),
    installServerSnapshot: (nodes, snapshotRev, set) => refreshFromWire(nodes, snapshotRev, set),
    arrived: () => useUiStore.getState().noteEvent("arrivals"),
  });
  moveTo("load", {
    wireNodes: [...index.allNodes()],
    index,
    queries,
    rev,
    loadSource: source,
    rootNodeId: WORKSPACE_ROOT_ID,
    homeRootId: WORKSPACE_ROOT_ID,
    ontologyId: null,
    ontologyMembers: null,
    ontologyWarnings: [],
    preScopeRootId: null,
    undoStack: [],
    redoStack: [],
  });
}

function applyTx(
  upserts: WireNode[],
  deletes: string[],
  opts?: { rev?: number; virtual?: readonly WireNode[] },
): void {
  ingestBrowserTx({ upserts, deletes }, opts?.virtual);
  followIndex("tx", opts?.rev);
}

function syncFromIndex(): void {
  followIndex("sync");
}

/**
 * Move to the node set the index holds, once a write or a snapshot has
 * reached it: what the page shows is every node the index answers over, its
 * virtual ones included, in the index's order, which a write keeps.
 */
function followIndex(change: "tx" | "sync" | "resync", rev?: number): void {
  const prev = now();
  if (prev.index === null) return;
  const wireNodes = [...prev.index.allNodes()];
  const scope = scopeFields(wireNodes, prev.ontologyId, prev.queries);
  const next = { wireNodes, ontologyId: prev.ontologyId, ...scope };
  moveTo(change, { ...next, rev: rev ?? prev.rev, rootNodeId: clampedRoot(next, prev) });
}

function refreshFromWire(wireNodes: WireNode[], rev: number, virtual?: readonly WireNode[]): void {
  if (now().index === null) return;
  installBrowserNodes(wireNodes, virtual);
  followIndex("resync", rev);
}

// Where the page stands: the scope and the zoom.

function setOntologyScope(id: string | null): void {
  if (now().ontologyId === id) return;
  pageProjection().leave();
  moveTo("scope", scopeMove(now(), id));
}

/** Where scope `id` (or none) puts the page from `st`. */
function scopeMove(st: GraphStateData, id: string | null): Partial<GraphStateData> {
  const scope = scopeFields(st.wireNodes, id, st.queries);
  if (id === null) {
    // Leaving: return to the root the user was on before entering.
    const restored =
      st.preScopeRootId !== null &&
      inScope({ wireNodes: st.wireNodes, ontologyId: null, ...scope }, st.preScopeRootId)
        ? st.preScopeRootId
        : WORKSPACE_ROOT_ID;
    return {
      ontologyId: null,
      ...scope,
      preScopeRootId: null,
      rootNodeId: restored,
      homeRootId: WORKSPACE_ROOT_ID,
    };
  }
  // Entering: the ontology becomes both the zoom root and home, so an
  // exit path always exists even if the previous root is not a member.
  return {
    ontologyId: id,
    ...scope,
    preScopeRootId: st.ontologyId === null ? st.rootNodeId : st.preScopeRootId,
    rootNodeId: id,
    homeRootId: id,
  };
}

/**
 * How the page reaches `id` from `st`: it shows it already (`"shown"`), it
 * leaves the scope (that move), or no scope shows it (null). Derived once;
 * `reach` makes the move and `reachedState` reads where it lands.
 */
function reachMove(st: GraphStateData, id: string): "shown" | Partial<GraphStateData> | null {
  if (inScope(st, id)) return "shown";
  if (st.ontologyId === null || !st.wireNodes.some((n) => n.id === id)) return null;
  const move = scopeMove(st, null);
  return inScope({ ...st, ...move }, id) ? move : null;
}

/**
 * The graph state in which the page can show `id`: this one, or this one with
 * the scope left when `id` is outside it; null when neither shows it. What
 * `reach` moves to, read without moving.
 */
export function reachedState(id: string): GraphStateData | null {
  const st = now();
  const move = reachMove(st, id);
  if (move === null) return null;
  return move === "shown" ? st : { ...st, ...move };
}

/**
 * Whether the page can show `id`, leaving the scope when `id` is outside it.
 * Leaving the scope is going somewhere, so it is pushed as the outline's
 * location, where the page then stands.
 */
function reach(id: string): boolean {
  const move = reachMove(now(), id);
  if (move === null) return false;
  if (move === "shown") return true;
  leaveScopeBy(move);
  const { rootNodeId, homeRootId } = now();
  navigate(outlinePath({ ontology: null, zoom: rootNodeId === homeRootId ? null : rootNodeId }));
  return true;
}

/** Leave the scope by `move` (`reachMove`), saying so. */
function leaveScopeBy(move: Partial<GraphStateData>): void {
  pageProjection().leave();
  moveTo("scope", move);
  toast("Left the ontology to follow that node");
}

/**
 * Stand the page at `rootNodeId`: the projection lets go of where the page
 * is, then this store moves, in one write.
 */
function standAt(rootNodeId: string): void {
  pageProjection().leave();
  useGraphStore.setState({ rootNodeId });
}

/**
 * Zooming is navigating: the zoom is pushed as the focused pane's location,
 * and the page stands where the location names (`followOutlineLocation`),
 * so back undoes it and a reload lands there. Where there is no address bar
 * to follow, the page stands there itself.
 */
function zoomTo(id: string): void {
  const st = now();
  const move = reachMove(st, id);
  if (move === null) return;
  const reached = move === "shown" ? st : { ...st, ...move };
  const at = { ontology: reached.ontologyId, zoom: id === reached.homeRootId ? null : id };
  navigate(outlinePath(at));
  // The scope is left on the ontology surface's next render, and where no
  // address bar is followed nothing stands the page: leave and stand here.
  if (move !== "shown" && now().ontologyId !== null) leaveScopeBy(move);
  standAtLocation(at);
}

function zoomHome(): void {
  const at = { ontology: now().ontologyId, zoom: null };
  navigate(outlinePath(at));
  standAtLocation(at);
}

/** Stand the page at `at` in the scope it is in: its zoom, else its home. */
function standAtLocation(at: OutlineLocation): void {
  const { rootNodeId, homeRootId } = now();
  const target = at.zoom ?? homeRootId;
  if (target !== rootNodeId) standAt(target);
}

/**
 * Leave the ontology scope for the outline at the zoom the page stood at
 * before it entered: a navigation, so back returns into the scope.
 */
function leaveScope(): void {
  const { preScopeRootId } = now();
  navigate(
    outlinePath({
      ontology: null,
      zoom: preScopeRootId === null || preScopeRootId === WORKSPACE_ROOT_ID ? null : preScopeRootId,
    }),
  );
}

/** Whether the page is standing where the URL names, so its own store writes are not followed. */
let following = false;

/**
 * The page follows the outline location the URL names: on load, on back and
 * forward, and when a link or a command moves the focused pane there. A zoom
 * gesture has already stood the page where it pushed (`zoomTo`), so this is
 * a no-op for it. The scope is the ontology surface's to follow, so a
 * location in a scope the page has not entered yet waits for it; a location
 * whose node the page cannot show is replaced by the scope's home.
 */
function followOutlineLocation(): void {
  if (following) return;
  following = true;
  try {
    const at = outlineLocationOf(getPath());
    const st = now();
    if (at === null || st.loadSource === null || at.ontology !== st.ontologyId) return;
    const shown = at.zoom === null || inScope(st, at.zoom) ? at : { ...at, zoom: null };
    if (shown !== at) replacePath(outlinePath(shown));
    standAtLocation(shown);
  } finally {
    following = false;
  }
}

/** Keep the page at the outline location the URL names. Returns the unsubscribe. */
export function startOutlineLocation(): () => void {
  followOutlineLocation();
  const unsubscribePath = subscribePath(followOutlineLocation);
  const unsubscribeGraph = useGraphStore.subscribe(followOutlineLocation);
  return () => {
    unsubscribePath();
    unsubscribeGraph();
  };
}

function search(query: string): Array<{ id: string; text: string }> {
  const st = now();
  if (st.index === null) return [];
  const q = query.trim();
  if (!q) return [];
  const { index } = st;
  // A hit answers with its title (DESIGN-UI.md → Titles from fields).
  return index
    .search(q, 50)
    .filter((n) => inScope(st, n.id))
    .map((n) => ({ id: n.id, text: nodeTitleOf(n.id, n, (id) => index.getNode(id)) }));
}

// The write history.

function recordUndo(entry: UndoEntry): void {
  useGraphStore.setState((s) => ({
    undoStack: [...s.undoStack.slice(-(UNDO_DEPTH - 1)), entry],
    redoStack: [],
  }));
}

/** The stack a press of `direction` takes from, and the one what it takes goes to. */
function stacks(direction: HistoryDirection): { from: UndoEntry[]; to: UndoEntry[] } {
  const { undoStack, redoStack } = now();
  return direction === "undo"
    ? { from: undoStack, to: redoStack }
    : { from: redoStack, to: undoStack };
}

function setStacks(direction: HistoryDirection, from: UndoEntry[], to: UndoEntry[]): void {
  const [left, gained] = [from.slice(-UNDO_DEPTH), to.slice(-UNDO_DEPTH)];
  useGraphStore.setState(
    direction === "undo"
      ? { undoStack: left, redoStack: gained }
      : { undoStack: gained, redoStack: left },
  );
}

function beginStep(direction: HistoryDirection): HistoryStep | null {
  const { from: found, to } = stacks(direction);
  const at = found.findLastIndex((entry) => entry.refused === undefined && !isSpent(entry));
  const newer = found
    .slice(at + 1)
    .filter((entry) => entry.refused !== undefined && !isSpent(entry));
  const again = newer.filter((entry) => at < 0 || entry.refused === "now");
  // Those this press goes past are the next one's to try.
  for (const entry of newer) entry.refused = "now";
  // A step with nothing to write goes along with the one below it, unasked.
  const taken = found.slice(Math.max(at, 0)).filter((entry) => !newer.includes(entry));
  if (taken.length > 0) {
    const left = found.filter((entry) => !taken.includes(entry));
    setStacks(direction, left, [...to, ...taken.toReversed()]);
  }
  const entry = found[at] ?? null;
  return entry === null && again.length === 0 ? null : { entry, again: again.toReversed(), found };
}

function stepOver(direction: HistoryDirection, entry: UndoEntry): void {
  const { from, to } = stacks(direction);
  setStacks(
    direction,
    from.filter((held) => held !== entry),
    [...to, entry],
  );
}

function stepBack(
  direction: HistoryDirection,
  entry: UndoEntry,
  found: HistoryStep["found"],
): void {
  const { from, to } = stacks(direction);
  const below = new Set(found.slice(0, found.indexOf(entry)));
  const left = from.filter((held) => held !== entry);
  const at = left.findLastIndex((held) => below.has(held)) + 1;
  setStacks(
    direction,
    left.toSpliced(at, 0, entry),
    to.filter((held) => held !== entry),
  );
}

/**
 * The typing not in the history yet, in order. It is no state of the store's:
 * nothing draws it, and a keystroke tells no one of it.
 */
let typing: readonly Typing[] = [];

function recordTyping(typed: Typing): void {
  const at = typing.findLastIndex((run) => run.nodeId === typed.nodeId && run.mark === typed.mark);
  const run = typing[at];
  // Typing goes on from the text it left; from another text, someone else wrote between.
  typing =
    run?.after === typed.before
      ? typing.with(at, { ...run, after: typed.after })
      : [...typing, typed];
}

function joinTyping(edited: string | null): void {
  const left = typing.filter((run) => run.nodeId !== edited);
  if (left.length === 0) return;
  typing = typing.filter((run) => run.nodeId === edited);
  const undoStack = [...now().undoStack];
  /** The last entry put after each mark: the next run goes after it. */
  const placed = new Map<UndoEntry | null, UndoEntry>();
  for (const { nodeId: id, mark, before: text, after: expectedText } of left) {
    // Typed and taken back again: there is nothing to undo.
    if (text === expectedText) continue;
    const entry = { inverse: [{ id: "node.update", input: { id, text, expectedText } }] };
    const after = placed.get(mark) ?? mark;
    const at = after === null ? -1 : undoStack.indexOf(after);
    // An entry that is gone says nothing of where: the typing is the last thing done.
    undoStack.splice(after !== null && at === -1 ? undoStack.length : at + 1, 0, entry);
    placed.set(mark, entry);
  }
  if (placed.size === 0) return;
  useGraphStore.setState({ undoStack: undoStack.slice(-UNDO_DEPTH), redoStack: [] });
}

function typedLast(edited: string | null): boolean {
  const last = standing(now().undoStack).at(-1) ?? null;
  return typing.some(
    (run) => run.nodeId === edited && run.mark === last && run.before !== run.after,
  );
}

function dropUndo(entry: UndoEntry): void {
  // A press may have taken it already: with nothing to write, it goes back nowhere (`takeStep`).
  entry.inverse = [];
  useGraphStore.setState((s) => ({
    undoStack: s.undoStack.filter((held) => held !== entry),
    redoStack: s.redoStack.filter((held) => held !== entry),
  }));
}

/** Whether `row`, as an action names it or puts it back, is node `id`. */
const isNode = (row: unknown, id: string): row is object =>
  typeof row === "object" && row !== null && "id" in row && row.id === id;

/** Whether `row`, as an action says it, has words in it or rows under it. */
const isFilled = (row: object): boolean =>
  ("text" in row && row.text !== "") ||
  ("children" in row && Array.isArray(row.children) && row.children.length > 0);

/**
 * What is left of `action` once the empty row `id` is gone, or null when
 * nothing is: the row is not added, changed, moved or deleted, nor put back
 * empty (`node.putBack`), and no place counts it. Put back with something in
 * it, it is not the row that went, and nothing of what it held may be lost.
 */
function leftOf(said: HistoryAction, id: string, dropped: Placement): HistoryAction | null {
  const action = uncounted(said, id, dropped);
  const { input } = action;
  if (typeof input !== "object" || input === null) return action;
  if (!("nodes" in input && Array.isArray(input.nodes))) return isNode(input, id) ? null : action;
  const put: readonly unknown[] = input.nodes;
  const nodes = put.filter((node) => !isNode(node, id) || isFilled(node));
  if (nodes.length === put.length) return action;
  return nodes.length === 0 ? null : { ...action, input: { ...input, nodes } };
}

/** Whether `action` puts words in node `id`, or a row under it. */
function fillsNode({ input }: ActionRequest, id: string): boolean {
  if (typeof input !== "object" || input === null) return false;
  if ("parent" in input && input.parent === id) return true;
  return isNode(input, id) && isFilled(input);
}

/** Children that a press puts back under the vanished row stand in its
 * place. Its earlier moves now move those children together. */
function withoutRow(id: string, dropped: Placement) {
  let placement = dropped;
  let children: readonly string[] = [];
  return (action: HistoryAction): HistoryAction | HistoryAction[] => {
    const { input } = action;
    const placed = hasPlacement(action);
    if (placed && isNode(input, id)) {
      const from = placement.place;
      placement = { place: action.input, among: action.among };
      if (children.length === 0) return [];
      const { place, among } = inPlaceOf(id, placement, children);
      const moves = children.map((child, offset) =>
        placedAmong(
          {
            id: "node.update",
            input: { id: child, parent: place.parent, position: place.position + offset },
          },
          among,
        ),
      );
      // Move the far end first when crossing a sibling towards the end.
      return place.parent === from.parent && place.position > from.position
        ? moves.toReversed()
        : moves;
    }
    if (placed && action.input.parent === id) children = action.among;
    else if (children.length > 0 && (placed || action.id === "node.delete")) {
      children = children.filter((child) => !isNode(input, child));
    }
    return leftOf(action, id, placement) ?? [];
  };
}

function forgetNode(id: string, dropped: Placement): void {
  typing = typing.filter((run) => run.nodeId !== id);
  const { undoStack, redoStack } = now();
  // Each stack starts at the row's last place. Follow the moves in press
  // order before dropping them so each child sees the place at its own step.
  for (const stack of [undoStack, redoStack]) {
    const keep = withoutRow(id, dropped);
    for (const entry of stack.toReversed()) {
      // A redo that puts words or children into the vanished row would lose them.
      if (stack === redoStack && entry.inverse.some((action) => fillsNode(action, id))) {
        entry.inverse = [];
        continue;
      }
      const left = entry.inverse.flatMap(keep);
      // A step on its way knows an unchanged inverse by identity (takeStep).
      if (
        left.length !== entry.inverse.length ||
        left.some((action, at) => action !== entry.inverse[at])
      )
        entry.inverse = left;
    }
  }
}

export const useGraphStore = create<GraphState>()(() => ({
  ...initialGraphState,
  hydrateFromWire,
  applyTx,
  syncFromIndex,
  refreshFromWire,
  setOntologyScope,
  reach,
  zoomTo,
  zoomHome,
  leaveScope,
  search,
  recordUndo,
  beginStep,
  stepOver,
  stepBack,
  recordTyping,
  joinTyping,
  typedLast,
  dropUndo,
  forgetNode,
}));

// The projection a plugin provides is the one this store tells.
followProvided(PageProjectionService, providePageProjection, withdrawPageProjection);

/**
 * A scope's members come from its query's answer, which arrives after the
 * move that entered the scope or changed the graph: when it does, the scope
 * is resolved again, and the page moves only if its members changed.
 */
subscribeAnswers(() => {
  const st = now();
  if (st.ontologyId === null) return;
  const scope = scopeFields(st.wireNodes, st.ontologyId, st.queries);
  if (sameMembers(scope.ontologyMembers, st.ontologyMembers)) return;
  const next = { wireNodes: st.wireNodes, ontologyId: st.ontologyId, ...scope };
  moveTo("sync", { ...scope, rootNodeId: clampedRoot(next, st) });
});

function sameMembers(a: Set<string> | null, b: Set<string> | null): boolean {
  if (a === null || b === null) return a === b;
  return a.size === b.size && [...a].every((id) => b.has(id));
}
