/**
 * The outline editor's state: which rows the reader opened or closed, the row
 * being edited and the row selected, the caret hand-off, the text-host
 * registry, the rows it minted empty, and the pages its frames reveal. The
 * graph, the zoom root and the scope are the graph store's
 * (`stores/graph.store.ts`).
 *
 * The outline's rows are not stored. They are derived when read
 * (`outlineNodes`): what the page shows of the graph at default collapse (the
 * kit's `shownNodesOf`: the schema, or a scope's projection), opened
 * and closed by this store's `expansion`. So no reader can see the rows of
 * one snapshot beside another: there is one copy of the graph, and the rows
 * are a view of it.
 */
import { todayIn } from "@kb/calendar-kit";
import { useSyncExternalStore } from "react";
import { create } from "zustand";
import {
  browserHost,
  type CaretIntent,
  changedRows,
  childInstanceKey,
  type EdnRunner,
  isOpenReference,
  isRowOpen,
  placeOfInstance,
  type Expansion,
  type ExpansionChanges,
  type FamilyView,
  type FieldContextSource,
  type GraphChange,
  type HeldFromStart,
  isProjectedInstance,
  isSysPrefixed,
  loadExpansion,
  logWarn,
  MAIN_OUTLINE_HOST,
  type NodeMap,
  nodeOfInstance,
  openReferenceKey,
  outlineInstanceKey,
  pageTitleInstanceKey,
  type OutlineNode,
  parentInstanceKey,
  type PageGraphState,
  type PageProjection,
  providedFrameViews,
  rowTextReadOnlyReason,
  saveExpansionChanges,
  type SchemaIndex,
  schemaOf,
  type ScopeSource,
  type SlotChain,
  shownNodeId,
  shownNodesOf,
  showsAncestor,
  toast,
  toastRowTaken,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { isEmptyRow, isUnder } from "@kb/model";
import {
  collectVisibleInstances,
  neighborVisibleInstance,
  type InstanceRef,
  queriesOf,
  subtreeOf,
  type VisibleInstance,
} from "./visible-instances.ts";
import type { FrameViewKey } from "@kb/views";
import {
  focusedOutlineHost,
  hostDrawing,
  onceOutlineAt,
  outlineHostIds,
  outlineHostOf,
  outlineHostOfInstance as walkHostOf,
  outlineOnScreen,
} from "./outline-hosts";
import { omittedButtons } from "./row-plan";
import { bringIntoView } from "./drawn-at";
import { openReferenceHolds } from "./open-references";
import { crumbsTo, type Crumb } from "./crumbs";

export type { VisibleInstance };

/** A query node's builder tabs: its conditions, or its EDN text. */
export type QueryTab = "conditions" | "edn";

/**
 * A query node's builder as this screen left it: the tab last used, and
 * whether a person opened or closed it. Absent members are the defaults the
 * builder derives (`query-builder/query-panel.tsx`).
 */
interface QueryBuilderScreen {
  readonly tab?: QueryTab;
  readonly open?: boolean;
}

interface OutlineState {
  /** The rows the reader opened, by place; the rows themselves are `outlineNodes()`. */
  expansion: Expansion;
  /** The references opened in place, each under its projected row's key (`open-references`): this tab's, never stored. */
  openReferences: ReadonlySet<string>;
  /** Data-layer node id currently being edited. */
  activeNodeId: string | null;
  /** Render-instance key for the active editor (disambiguates duplicates). */
  activeInstanceKey: string | null;
  /** The selection's head: the row a single selection is, and where a range's moving end is. */
  selectedNodeId: string | null;
  selectedInstanceKey: string | null;
  /**
   * The selection's anchor, the instance a range stays at while its head
   * moves (DESIGN-UI.md → Outline editor, "A selection is a range of rows");
   * null while the selection is one row.
   */
  selectionAnchorKey: string | null;
  /** The instance keys of every selected row: read per row, as `selectionOf` derives them. */
  selectedKeys: ReadonlySet<string>;
  /** The nodes of every selected row, in the order they are drawn (`PageEditor`). */
  selectedNodeIds: readonly string[];
  /**
   * The row the keyboard was last on, kept once it is let go of: where the
   * arrows go on from (`restingRow`). A row deleted since is no longer drawn,
   * so it is asked of the rows, not of this alone.
   */
  restingKey: string | null;
  /**
   * Consumable placement command. Unlike the legacy cursor fields below this
   * is not editor state: ordinary store writes cannot make a host move.
   */
  pendingCaret: CaretIntent | null;
  /**
   * The rows this session made, each with the values it was made with, as the
   * write that made it left them (its own, its group's, what a field filled), held
   * whether or not the graph shows them; one still empty is pruned once left
   * (`pruneLeft`), unless it is to stay (null: made with words, or
   * `releaseTransient`). A frame that pages its rows draws them whatever page
   * they fall on (`frameRows`).
   */
  madeRows: ReadonlyMap<string, HeldFromStart["props"] | null>;

  /**
   * Edit row `id` with the caret at `at` (its start when omitted), typing
   * `insert` there as the row opens (`CaretIntent`).
   */
  activateNode: (
    id: string,
    at?: CaretIntent["at"],
    instanceKey?: string,
    insert?: string,
    source?: "restore",
  ) => void;
  placeCaret: (instanceKey: string, at: CaretIntent["at"]) => void;
  consumeCaret: (instanceKey: string) => CaretIntent | null;
  registerTextHost: (instanceKey: string) => void;
  unregisterTextHost: (instanceKey: string) => void;
  deactivateNode: () => void;
  selectNode: (id: string | null, instanceKey?: string, source?: "restore") => void;
  /**
   * Escape in the text of row `id`: the caret leaves it, and the row is
   * selected, or, left empty, goes (`pruneLeft`) and the row beside it is.
   */
  leaveText: (id: string, instanceKey: string) => void;
  /** The keyboard is on something drawn for the row at `instanceKey`: Tab comes back to that row. */
  restAt: (instanceKey: string) => void;
  /**
   * Move the selection's head and keep its anchor: one row up or down, or to
   * the row at `instanceKey` (a Shift-click), in the outline the selection is in.
   */
  extendSelection: (to: "up" | "down" | { readonly instanceKey: string }) => void;
  /**
   * Select the range from `anchorId` to `headId`, each at its row in the
   * outline the selection is in: where a block lands after it moved, its
   * rows' instances being new.
   */
  selectRange: (anchorId: string, headId: string) => void;
  /** The selected rows, in the order they are drawn. */
  selectedRows: () => VisibleInstance[];
  /** Whether the row drawn at `instanceKey` is open (`isRowOpen`). */
  isOpen: (instanceKey: string) => boolean;
  /** Open or close the row drawn at `instanceKey`, at its place. */
  toggleCollapse: (instanceKey: string) => void;
  /** Open the reference to `targetId` in the text of `sourceId` under its row, or close it. */
  toggleReference: (sourceId: string, targetId: string) => void;
  /**
   * Open the row at `instanceKey` and every row drawn under it (`subtreeOf`),
   * as the outline of host `host`, the one the key was pressed in, draws them.
   * Settles once the queries the subtree opens are answered and their rows
   * opened, or with nothing opened if the page has moved meanwhile.
   */
  expandSubtree: (instanceKey: string, host: string) => Promise<void>;
  /** Close the row at `instanceKey` and every row drawn under it, as `expandSubtree` finds them. */
  collapseSubtree: (instanceKey: string, host: string) => Promise<void>;
  /** Open every row the scope's outline draws, as it draws them all open. */
  expandAllInScope: () => Promise<void>;
  collapseAllInScope: () => Promise<void>;
  expandAncestors: (...ids: readonly string[]) => void;
  /** Reveal `id` where the page is edited, moving the page if it must, and edit its row (`revealNode`). */
  jumpToNode: (id: string) => void;
  /** Pages revealed per frame in paginating view modes (frame id -> pages). */
  framePages: Record<string, number>;
  revealMorePages: (frameId: string) => void;
  /** The row each frame's detail view shows (frame id -> node id; DESIGN-UI.md → List with detail). */
  frameDetails: Readonly<Record<string, string>>;
  showDetail: (frameId: string, nodeId: string) => void;
  /** The day each frame's calendar is open at (frame id -> day; DESIGN-UI.md → Calendar). */
  frameDays: Readonly<Record<string, string>>;
  showDay: (frameId: string, day: string) => void;
  /** The day it is now, when pinned (a test, a story); null reads the browser's clock (`todayNow`). */
  today: string | null;
  /** Each query node's builder as this screen left it (query node id -> screen state). */
  queryBuilders: Readonly<Record<string, QueryBuilderScreen>>;
  setQueryBuilder: (queryNodeId: string, patch: QueryBuilderScreen) => void;
  /** The frame views provided, in their pickers' order (`stores/frame-views`). */
  frameViews: () => readonly FamilyView<FrameViewKey>[];
  /** The rows outline host `host` (the main pane's by default) draws, in render order. */
  getVisibleInstances: (host?: string) => VisibleInstance[];
  getVisibleNodes: () => string[];
  getPreviousVisibleInstance: (instanceKey: string) => VisibleInstance | null;
  getNextVisibleInstance: (instanceKey: string) => VisibleInstance | null;
  /** Where the walk reaches a row instance (its lane, DESIGN-UI.md → Lanes), or null. */
  instanceAt: (instanceKey: string) => VisibleInstance | null;
  getBreadcrumbs: () => Crumb[];
  /** Register a row this session made, once it is there (`madeRows`; `PageEditor`). */
  markTransient: (id: string, made?: "empty" | "words") => void;
  /** Keep a transient row once the person attaches a file to it. */
  releaseTransient: (id: string) => void;
}

/** Data half of `OutlineState` — every member that is not a function. */
export type OutlineStateData = {
  [K in keyof OutlineState as OutlineState[K] extends (...args: never) => unknown
    ? never
    : K]: OutlineState[K];
};

export const initialOutlineState: OutlineStateData = {
  expansion: new Set(),
  openReferences: new Set(),
  framePages: {},
  frameDetails: {},
  frameDays: {},
  today: null,
  queryBuilders: {},
  activeNodeId: null,
  activeInstanceKey: null,
  selectedNodeId: null,
  selectedInstanceKey: null,
  selectionAnchorKey: null,
  selectedKeys: new Set<string>(),
  selectedNodeIds: [],
  restingKey: null,
  pendingCaret: null,
  madeRows: new Map(),
};

/**
 * The day it is now: the store's pinned day, else the browser's, in its
 * zone. A calendar that has not been opened at a day shows this one.
 */
export function todayNow(): string {
  const pinned = useOutlineStore.getState().today;
  return pinned ?? todayIn(new Intl.DateTimeFormat().resolvedOptions().timeZone, Date.now());
}

/** The page's graph state now, as the shell holds it. */
function graphNow(): PageGraphState {
  return browserHost().graph.state();
}

/** Whether the graph serves `id` from its source file (`NodeIndex.isVirtual`). */
function virtualNow(id: string): boolean {
  return graphNow().index?.isVirtual(id) ?? false;
}

/** The schema the outline resolves against: the graph's (`schemaOf`). */
function schemaNow(): SchemaIndex {
  return schemaOf(graphNow());
}

/**
 * Whether the reader can still close the row opened at `place`: the row can
 * open (`OutlineNode.collapsed`). A row the graph does not hold now stays
 * opened, so a row deleted and restored (an undo) comes back as the reader
 * left it. Storage keeps only live rows.
 */
function isUndoable(place: string, schema: SchemaIndex): boolean {
  const node = schema.get(nodeOfInstance(place));
  return node === undefined || node.collapsed;
}

/**
 * `expansion` with only the rows the reader can still close (`isUndoable`),
 * so a row that opens again later rests closed. Every expansion the outline
 * holds goes through it.
 */
function undoable(expansion: Expansion, schema: SchemaIndex): Expansion {
  const kept = [...expansion].filter((place) => isUndoable(place, schema));
  return kept.length === expansion.size ? expansion : new Set(kept);
}

/** What this tab changed from `before` to `after`: whether each place that differs is open now. */
function changesOf(before: Expansion, after: Expansion): ExpansionChanges {
  const changes = new Map<string, boolean>();
  for (const place of after) if (!before.has(place)) changes.set(place, true);
  for (const place of before) if (!after.has(place)) changes.set(place, false);
  return changes;
}

/**
 * Whether storage keeps `place` open over `schema`: the graph holds its row,
 * and the reader can close it. The references opened in place are this tab's
 * alone, with the row each draws, and so is a row the graph no longer holds:
 * the tab keeps it for an undo, and storage keeps it only once the row is back.
 */
function isStored(place: string, schema: SchemaIndex): boolean {
  return schema.has(nodeOfInstance(place)) && !isOpenReference(place) && isUndoable(place, schema);
}

/**
 * `next` made `undoable` over `after`, the schema of the graph it is held
 * against; `current` was held against `before`. A save writes only what
 * this tab decided, each row as storage keeps it of the result
 * (`isStored`): the rows `next` opened or closed from `current` (the
 * reader's gestures, and the rows a graph move keeps open), and the rows
 * that go out of storage and come back with their node, written with every
 * save. A place `undoable` drops because the graph moved is not written:
 * another tab may see that row differently, and a load drops it again while
 * its row still cannot open. The changes are applied onto storage's current
 * expansion, never a snapshot of this tab's, so the rows another tab opened
 * survive.
 */
function keptExpansion(
  current: Expansion,
  before: SchemaIndex,
  next: Expansion,
  after: SchemaIndex,
): Expansion {
  const kept = undoable(next, after);
  const decided = new Set(changesOf(current, next).keys());
  const gone: string[] = [];
  for (const place of kept) {
    const id = nodeOfInstance(place);
    if (!after.has(id)) gone.push(place);
    else if (!before.has(id)) decided.add(place);
  }
  for (const place of gone) if (before.has(nodeOfInstance(place))) decided.add(place);
  if (decided.size === 0) return kept;
  const places = [...new Set([...decided, ...gone])];
  const placeOfId = placeOfIdIn(after);
  const previousPlaceOfId = placeOfIdIn(before);
  saveExpansionChanges(
    new Map(places.map((place) => [place, kept.has(place) && isStored(place, after)])),
    (id) => (after.has(id) ? placeOfId(id) : previousPlaceOfId(id)),
  );
  return kept;
}

/** A node's place in the outline's tree over `nodes`: where a row an older build stored by id stands. */
function placeOfIdIn(nodes: NodeMap): (id: string) => string {
  return (id) => placeOfInstance(outlineInstanceKey(id, nodes));
}

/** The references of `open` whose rows' text still names them (`openReferenceHolds`). */
function heldReferences(open: ReadonlySet<string>, schema: SchemaIndex): ReadonlySet<string> {
  const held = [...open].filter((key) => openReferenceHolds(key, schema));
  return held.length === open.size ? open : new Set(held);
}

/**
 * The rows above `id` in the outline's tree that `expansion` shows closed,
 * each with the choice to open it (`choose`).
 */
function ancestorsToOpen(
  rows: NodeMap,
  id: string,
  expansion: Expansion,
): Array<readonly [string, boolean]> {
  const open: Array<readonly [string, boolean]> = [];
  let current: OutlineNode | undefined = rows.get(id);
  while (current !== undefined && current.parentId !== null) {
    const parent = rows.get(current.parentId);
    if (!parent) break;
    const key = outlineInstanceKey(parent.id, rows);
    if (!isRowOpen(parent, key, expansion)) open.push([placeOfInstance(key), true]);
    current = parent;
  }
  return open;
}

/** `expansion` with each place of `choices` opened (true) or closed (false) in it; `undoable` decides what stays. */
function withChoices(
  expansion: Expansion,
  choices: Iterable<readonly [string, boolean]>,
): Expansion {
  let next: Set<string> | null = null;
  for (const [place, open] of choices) {
    if ((next ?? expansion).has(place) === open) continue;
    next ??= new Set(expansion);
    if (open) next.add(place);
    else next.delete(place);
  }
  return next ?? expansion;
}

/**
 * The outline's rows over `graph`: what the page shows of it (`shownNodesOf`),
 * each node at its default collapse. Whether a row is open is its place's
 * (`isRowOpen`), so expanding builds nothing here.
 */
function rowsOf(graph: ScopeSource): NodeMap {
  return shownNodesOf(graph);
}

/**
 * The outline's rows now. The same value until the graph or its scope
 * moves; a row keeps its object for as long as what it shows does.
 */
export function outlineNodes(): NodeMap {
  return rowsOf(graphNow());
}

/** Listen for every change `outlineNodes` can follow: the graph's and this store's. */
function subscribeOutline(listener: () => void): () => void {
  const fromGraph = browserHost().graph.subscribe(listener);
  const fromOutline = useOutlineStore.subscribe(listener);
  return () => {
    fromGraph();
    fromOutline();
  };
}

/** The row the keyboard was last on, while host `host` draws it. */
export function restingRow(host: string): VisibleInstance | null {
  const { restingKey, getVisibleInstances } = useOutlineStore.getState();
  return getVisibleInstances(host).find((row) => row.instanceKey === restingKey) ?? null;
}

/** The outline's rows, read by this component: it re-renders when they change. */
export function useOutlineNodes(): NodeMap {
  return useSyncExternalStore(subscribeOutline, outlineNodes, outlineNodes);
}

/** One row of the outline: this component re-renders when that row changes. */
export function useOutlineNode(id: string | null): OutlineNode | undefined {
  const read = () => (id === null ? undefined : outlineNodes().get(id));
  return useSyncExternalStore(subscribeOutline, read, read);
}

/** The selection's members, as `OutlineState` holds them; a row selected is where the keyboard rests. */
type Selection = Pick<
  OutlineStateData,
  | "selectedNodeId"
  | "selectedInstanceKey"
  | "selectionAnchorKey"
  | "selectedKeys"
  | "selectedNodeIds"
> &
  Partial<Pick<OutlineStateData, "restingKey">>;

/**
 * The selection whose head is `nodeId` at `instanceKey` and whose anchor is
 * `anchorKey`: every row from one to the other in `rows`, the order the
 * outline draws them. An anchor that is the head, or that `rows` does not
 * draw, makes it the head alone.
 */
function selectionOf(
  nodeId: string | null,
  instanceKey: string | null,
  anchorKey: string | null = null,
  rows: () => readonly VisibleInstance[] = () => [],
): Selection {
  const one = (): Selection => ({
    selectedNodeId: nodeId,
    selectedInstanceKey: nodeId === null ? null : instanceKey,
    selectionAnchorKey: null,
    selectedKeys: nodeId === null || instanceKey === null ? new Set() : new Set([instanceKey]),
    selectedNodeIds: nodeId === null ? [] : [nodeId],
    ...(nodeId === null || instanceKey === null ? {} : { restingKey: instanceKey }),
  });
  if (nodeId === null || instanceKey === null || anchorKey === null || anchorKey === instanceKey)
    return one();
  const drawn = rows();
  const head = drawn.findIndex((row) => row.instanceKey === instanceKey);
  const anchor = drawn.findIndex((row) => row.instanceKey === anchorKey);
  if (head < 0 || anchor < 0) return one();
  const range = drawn.slice(Math.min(head, anchor), Math.max(head, anchor) + 1);
  return {
    selectedNodeId: nodeId,
    selectedInstanceKey: instanceKey,
    selectionAnchorKey: anchorKey,
    selectedKeys: new Set(range.map((row) => row.instanceKey)),
    selectedNodeIds: range.map((row) => row.nodeId),
    restingKey: instanceKey,
  };
}

/** No row edited, none selected, no caret pending. */
const NO_FOCUS = {
  activeNodeId: null,
  activeInstanceKey: null,
  ...selectionOf(null, null),
} as const;

/** The outline's rows as an activation reads them: the nodes, their schema, the reader's expansion. */
interface RowsNow {
  readonly nodes: NodeMap;
  readonly schema: SchemaIndex;
  readonly expansion: Expansion;
}

/** The outline's rows now (`RowsNow`). */
function rowsNow(): RowsNow {
  return {
    nodes: outlineNodes(),
    schema: schemaNow(),
    expansion: useOutlineStore.getState().expansion,
  };
}

/**
 * The instance to activate `id` at: the one named, else under `working` (or its
 * parent row) when `id` is a child of the node shown there — so Enter or `o`
 * under an expanded contextual reference focuses the new row under that
 * reference, wherever it is drawn (under a query result too), instead of
 * jumping to the target's canonical path — else its row in the outline being
 * worked in: the host of `working`, the current selection, or, with none, the
 * focused pane's.
 */
function resolveActivateKey(
  id: string,
  instanceKey: string | undefined,
  working: string | null,
  { nodes, schema, expansion }: RowsNow,
): string {
  if (instanceKey !== undefined) return instanceKey;
  const parentId = nodes.get(id)?.parentId ?? null;
  if (parentId !== null && working !== null) {
    const workingNode = nodes.get(nodeOfInstance(working));
    if (
      workingNode !== undefined &&
      isRowOpen(workingNode, working, expansion) &&
      shownNodeId(workingNode) === parentId &&
      !showsAncestor(working, workingNode, schema)
    ) {
      return childInstanceKey(working, id);
    }
    const parentKey = parentInstanceKey(working);
    const parentNode = parentKey === null ? undefined : nodes.get(nodeOfInstance(parentKey));
    if (parentKey !== null && parentNode !== undefined && shownNodeId(parentNode) === parentId) {
      return childInstanceKey(parentKey, id);
    }
  }
  const host = hostDrawing(working === null ? focusedOutlineHost() : walkHostOf(working), (root) =>
    isUnder({ parentOf: (key) => nodes.get(key)?.parentId }, id, root),
  );
  return outlineInstanceKey(
    id,
    nodes,
    outlineHostOf(host) === undefined ? MAIN_OUTLINE_HOST : host,
  );
}

export const useOutlineStore = create<OutlineState>()((set, get) => {
  /**
   * FocusRegistry's mounted half. Visibility is checked synchronously during
   * activation; this set closes the final race between projection and React
   * mounting so an orphaned active id cannot eat keyboard input.
   */
  const mountedTextHosts = new Set<string>();

  /**
   * Whether no outline draws a row at `instanceKey`. Projected instances
   * (query rows, canvas cards) are drawn by the component that mounts them, so
   * theirs is only knowable once it mounts, which the mounted-host half
   * validates.
   */
  function offPage(instanceKey: string): boolean {
    return (
      !isProjectedInstance(instanceKey) &&
      !get()
        .getVisibleInstances(walkHostOf(instanceKey))
        .some((row) => row.instanceKey === instanceKey)
    );
  }

  function fallBackFromMissingHost(instanceKey: string): void {
    const active = get();
    if (active.activeInstanceKey !== instanceKey || mountedTextHosts.has(instanceKey)) return;
    if (import.meta.env.DEV) {
      logWarn(`kb: active text host did not mount: ${instanceKey}`);
    }
    set({
      activeNodeId: null,
      activeInstanceKey: null,
      pendingCaret: null,
    });
  }

  /**
   * Show open what `next` says. When that takes the row in use off the page,
   * the row it closed is selected in its place, so the keys are never for a
   * row that is not drawn.
   */
  function show(next: Partial<Pick<OutlineStateData, "expansion" | "openReferences">>): void {
    const { selectedInstanceKey: inUse } = get();
    const drawn = () => (inUse === null ? [] : get().getVisibleInstances(walkHostOf(inUse)));
    const were = drawn();
    set(next);
    const now = drawn();
    if (now.some((row) => row.instanceKey === inUse)) return;
    const over = inUse === null ? null : rowBeside(new Set([inUse]), were, now);
    if (over !== null) get().selectNode(over.nodeId, over.instanceKey);
  }

  /** `expansion` with each place named open (true) or closed (false), as the reader chose. */
  function chosen(choices: Iterable<readonly [string, boolean]>): Expansion {
    const current = get().expansion;
    const next = withChoices(current, choices);
    if (next === current) return current;
    const schema = schemaNow();
    return keptExpansion(current, schema, next, schema);
  }

  /** Open (true) or close (false) each place named, as the reader chose. */
  function choose(choices: Iterable<readonly [string, boolean]>): void {
    const expansion = chosen(choices);
    if (expansion !== get().expansion) show({ expansion });
  }

  /** Open (true) or close (false) each of `rows` that can expand and is not so already. */
  function openRows(rows: Iterable<InstanceRef>, open: boolean): void {
    const nodes = outlineNodes();
    const { expansion } = get();
    const choices: Array<readonly [string, boolean]> = [];
    for (const { nodeId, instanceKey } of rows) {
      const node = nodes.get(nodeId);
      if (
        node !== undefined &&
        node.collapsed &&
        isRowOpen(node, instanceKey, expansion) !== open
      ) {
        choices.push([placeOfInstance(instanceKey), open]);
      }
    }
    choose(choices);
  }

  return {
    ...initialOutlineState,

    activateNode: (id, at = 0, instanceKey, insert, source) => {
      if (!outlineNodes().has(id)) return;
      // A row whose text cannot be written is read-only at the DOM level:
      // activation degrades to selection so no caret ever enters it (r1 D20).
      // `rowTextReadOnlyReason` owns which rows those are — a node read from
      // its source file, and a contextual reference whose target is gone.
      if (rowTextReadOnlyReason(id, outlineNodes().get(id), schemaNow(), virtualNow) !== null) {
        // The outline being worked in is the one the focus is leaving.
        const roKey = resolveActivateKey(id, instanceKey, get().selectedInstanceKey, rowsNow());
        pruneLeft([id], source);
        set({
          ...selectionOf(id, roKey),
          activeNodeId: null,
          activeInstanceKey: null,
        });
        return;
      }
      // Reveal the full parent chain before validating the instance. Creation,
      // indent, and palette navigation therefore cannot focus a hidden row.
      get().expandAncestors(id);
      const revealed = get();
      const key = resolveActivateKey(id, instanceKey, revealed.selectedInstanceKey, rowsNow());
      if (offPage(key)) {
        if (import.meta.env.DEV) logWarn(`kb: refused unreachable focus target: ${key}`);
        toast("That node is not visible in this outline");
        // The row being worked on moved off its page (Shift+Tab on one of the
        // page's own rows): it holds the keyboard no longer.
        if (revealed.selectedNodeId === id) letGo([]);
        return;
      }
      pruneLeft([id], source);
      set({
        activeNodeId: id,
        activeInstanceKey: key,
        ...selectionOf(id, key),
        pendingCaret: { instanceKey: key, at, ...(insert === undefined ? {} : { insert }) },
      });
      if (typeof window !== "undefined") {
        // Let React finish a full paint cycle (including a virtualized list
        // remount) before treating the focus target as unavailable.
        window.setTimeout(() => fallBackFromMissingHost(key), 250);
      }
    },

    placeCaret: (instanceKey, at) => {
      const st = get();
      if (st.activeInstanceKey !== instanceKey) return;
      set({ pendingCaret: { instanceKey, at } });
    },

    consumeCaret: (instanceKey) => {
      const intent = get().pendingCaret;
      if (!intent || intent.instanceKey !== instanceKey) return null;
      set({ pendingCaret: null });
      return intent;
    },

    registerTextHost: (instanceKey) => {
      mountedTextHosts.add(instanceKey);
    },

    unregisterTextHost: (instanceKey) => {
      mountedTextHosts.delete(instanceKey);
      if (typeof window !== "undefined") {
        window.setTimeout(() => fallBackFromMissingHost(instanceKey), 250);
      }
    },

    deactivateNode: () => {
      pruneLeft([]);
      set({ activeNodeId: null, activeInstanceKey: null, pendingCaret: null });
    },

    restAt: (instanceKey) => {
      if (get().restingKey !== instanceKey) set({ restingKey: instanceKey });
    },

    selectNode: (id, instanceKey, source) => {
      if (id === null) {
        letGo([]);
        return;
      }
      const nodes = outlineNodes();
      const { selectedInstanceKey } = get();
      if (!nodes.has(id)) return;
      // The outline being worked in is the one the focus is leaving.
      const key = resolveActivateKey(id, instanceKey, selectedInstanceKey, rowsNow());
      pruneLeft([id], source);
      set({
        ...selectionOf(id, key),
        activeNodeId: null,
        activeInstanceKey: null,
        pendingCaret: null,
      });
    },

    leaveText: (id, instanceKey) => {
      get().selectNode(id, instanceKey);
      pruneLeft([]);
    },

    extendSelection: (to) => {
      const st = get();
      // A row being edited is where a Shift-click's range starts; with
      // nothing selected, the row clicked is.
      const fromKey =
        st.activeInstanceKey ??
        st.selectedInstanceKey ??
        (typeof to === "object" ? to.instanceKey : null);
      if (fromKey === null) return;
      const rows = st.getVisibleInstances(walkHostOf(fromKey));
      const at = rows.findIndex((row) => row.instanceKey === fromKey);
      const head =
        typeof to === "object"
          ? rows.find((row) => row.instanceKey === to.instanceKey)
          : rows[at + (to === "up" ? -1 : 1)];
      if (head === undefined || at < 0) return;
      const range = selectionOf(
        head.nodeId,
        head.instanceKey,
        st.selectionAnchorKey ?? fromKey,
        () => rows,
      );
      pruneLeft(range.selectedNodeIds);
      set({
        ...range,
        activeNodeId: null,
        activeInstanceKey: null,
        pendingCaret: null,
      });
    },

    selectRange: (anchorId, headId) => {
      const nodes = outlineNodes();
      const working = get().selectedInstanceKey;
      if (!nodes.has(anchorId) || !nodes.has(headId)) return;
      const headKey = resolveActivateKey(headId, undefined, working, rowsNow());
      const anchorKey = resolveActivateKey(anchorId, undefined, working, rowsNow());
      if (offPage(headKey)) {
        letGo([]);
        return;
      }
      set({
        ...selectionOf(headId, headKey, anchorKey, () =>
          get().getVisibleInstances(walkHostOf(headKey)),
        ),
        activeNodeId: null,
        activeInstanceKey: null,
        pendingCaret: null,
      });
    },

    selectedRows: () => {
      const { selectedInstanceKey, selectedKeys } = get();
      if (selectedInstanceKey === null) return [];
      return get()
        .getVisibleInstances(walkHostOf(selectedInstanceKey))
        .filter((row) => selectedKeys.has(row.instanceKey));
    },

    isOpen: (instanceKey) => {
      const node = outlineNodes().get(nodeOfInstance(instanceKey));
      return node !== undefined && isRowOpen(node, instanceKey, get().expansion);
    },

    toggleCollapse: (instanceKey) => {
      const node = outlineNodes().get(nodeOfInstance(instanceKey));
      if (node?.collapsed !== true) return;
      choose([[placeOfInstance(instanceKey), !isRowOpen(node, instanceKey, get().expansion)]]);
    },

    toggleReference: (sourceId, targetId) => {
      const key = openReferenceKey(sourceId, targetId);
      const open = new Set(get().openReferences);
      const opens = !open.delete(key);
      if (opens) open.add(key);
      // Its target's row is opened and closed with it, whatever the reader did there before.
      show({ expansion: chosen([[key, opens]]), openReferences: open });
    },

    expandSubtree: async (instanceKey, host) => {
      const rows = await subtreeDrawnOpen(instanceKey, host);
      if (rows !== null) openRows(rows, true);
    },

    collapseSubtree: async (instanceKey, host) => {
      const rows = await subtreeDrawnOpen(instanceKey, host);
      if (rows !== null) openRows(rows, false);
    },

    expandAllInScope: async () => {
      const rows = await scopeDrawnOpen();
      if (rows !== null) openRows(rows, true);
    },

    collapseAllInScope: async () => {
      const rows = await scopeDrawnOpen();
      if (rows !== null) openRows(rows, false);
    },

    expandAncestors: (...ids) => {
      const rows = outlineNodes();
      const { expansion } = get();
      choose(ids.flatMap((id) => ancestorsToOpen(rows, id, expansion)));
    },

    jumpToNode: revealNode,

    frameViews: providedFrameViews,

    getVisibleInstances: (host = MAIN_OUTLINE_HOST) =>
      visibleInstancesOf(host, graphNow(), get().expansion),

    setQueryBuilder: (queryNodeId, patch) =>
      set((s) => ({
        queryBuilders: {
          ...s.queryBuilders,
          [queryNodeId]: { ...s.queryBuilders[queryNodeId], ...patch },
        },
      })),
    revealMorePages: (frameId) =>
      set((s) => ({
        framePages: {
          ...s.framePages,
          [frameId]: (s.framePages[frameId] ?? 1) + 1,
        },
      })),
    showDetail: (frameId, nodeId) =>
      set((s) =>
        s.frameDetails[frameId] === nodeId
          ? s
          : { frameDetails: { ...s.frameDetails, [frameId]: nodeId } },
      ),

    showDay: (frameId, day) =>
      set((s) =>
        s.frameDays[frameId] === day ? s : { frameDays: { ...s.frameDays, [frameId]: day } },
      ),

    getVisibleNodes: () =>
      get()
        .getVisibleInstances()
        .map((i) => i.nodeId),

    getPreviousVisibleInstance: (instanceKey) =>
      neighborVisibleInstance(get().getVisibleInstances(walkHostOf(instanceKey)), instanceKey, -1),

    getNextVisibleInstance: (instanceKey) =>
      neighborVisibleInstance(get().getVisibleInstances(walkHostOf(instanceKey)), instanceKey, 1),

    instanceAt: (instanceKey) =>
      get()
        .getVisibleInstances(walkHostOf(instanceKey))
        .find((instance) => instance.instanceKey === instanceKey) ?? null,

    getBreadcrumbs: () => {
      const { rootNodeId, homeRootId } = graphNow();
      return crumbsTo(rootNodeId, homeRootId, outlineNodes(), browserHost().schema());
    },

    markTransient: (id, made = "empty") => {
      if (made === "words" && get().madeRows.has(id)) return;
      const madeWith =
        made === "words"
          ? null
          : Object.entries(outlineNodes().get(id)?.props ?? {}).flatMap(([field, values]) =>
              values.map((value) => ({ field, value })),
            );
      set((s) => ({ madeRows: new Map(s.madeRows).set(id, madeWith) }));
    },
    releaseTransient: (id) => {
      if (!get().madeRows.has(id)) return;
      set((s) => ({ madeRows: new Map(s.madeRows).set(id, null) }));
    },
  };
});

/**
 * Reveal `id` where the page is edited: open the rows above it and edit its
 * row, in the page of the focused pane when it shows it, else at home, else
 * in the page of the node it is under. A node with nowhere to be a row is
 * opened as the page itself. The store's `jumpToNode` and the projection's
 * `reveal` are this one function.
 */
function revealNode(id: string): void {
  const store = useOutlineStore.getState;
  // Where the jump would land, checked before anything moves: the graph
  // state that shows `id` (the scope left if need be), its ancestors open.
  const at = id === WORKSPACE_ROOT_ID ? null : browserHost().graph.reached(id);
  if (at === null) return;
  // The row being edited is shown where it is edited: the page stays put.
  const editing = store().activeNodeId === id ? store().activeInstanceKey : null;
  if (editing !== null && outlineOnScreen(walkHostOf(editing))) {
    store().expandAncestors(id);
    landOn(id, editing);
    return;
  }
  const host = focusedOutlineHost();
  const rows = rowsOf(at);
  const expansion = undoable(
    withChoices(store().expansion, ancestorsToOpen(rows, id, store().expansion)),
    schemaOf(at),
  );
  const zoomed = (root: string, open: () => void) => ({
    page: { host, root, chain: [] },
    outline: null,
    open,
  });
  const page = pageShown(host, at);
  const parentId = rows.get(id)?.parentId ?? WORKSPACE_ROOT_ID;
  const places = [
    ...(page !== null && outlineOnScreen(host)
      ? [{ page, outline: outlineHostOf(host)?.root ?? null, open: () => undefined }]
      : []),
    zoomed(at.homeRootId, () => browserHost().zoomHome()),
    ...(parentId === WORKSPACE_ROOT_ID
      ? []
      : [zoomed(parentId, () => browserHost().zoomTo(parentId))]),
  ];
  for (const place of places) {
    const drawn = instancesOver(place.page, at, rows, expansion, runnerOf(at));
    const key = rowOf(id, drawn, rows, host);
    if (key === null) continue;
    browserHost().graph.reach(id);
    store().expandAncestors(id);
    place.open();
    onceOutlineAt(host, place.outline, () => landOn(id, key));
    return;
  }
  browserHost().zoomTo(id);
}

/** The instance `drawn` draws node `id` at: its place in the tree of host `host`, else the first; null for none. */
function rowOf(
  id: string,
  drawn: readonly VisibleInstance[],
  nodes: NodeMap,
  host: string,
): string | null {
  const own = outlineInstanceKey(id, nodes, host);
  const rows = drawn.filter((row) => row.nodeId === id);
  return (rows.find((row) => row.instanceKey === own) ?? rows[0])?.instanceKey ?? null;
}

/** Edit row `id` at `key`, and bring it into view once it is drawn there. */
function landOn(id: string, key: string): void {
  useOutlineStore.getState().activateNode(id, 0, key);
  bringIntoView(key, { block: "center", behavior: "smooth" });
}

/** Whether the row of node `id` at `key` is one still, over a moved graph. */
type StaysRow = (id: string, key: string | null) => boolean;

/** Whether node `id` is in Trash over `graph`, by itself or under what is. */
const isTrashedIn = (graph: PageGraphState, id: string): boolean =>
  schemaOf(graph).trashRootOf(id) !== undefined;

/**
 * Which rows a move from `prev` to `next` leaves: of a node that is there
 * still, on the side of Trash it was on. One that went to Trash is off every
 * list it was in, as one deleted for good is, and so is one that came out of
 * it. A page's title is no row of a list: it stays with its page.
 */
function staysAfter(prev: PageGraphState, next: PageGraphState): StaysRow {
  const to = shownNodesOf(next);
  return (id, key) =>
    to.has(id) &&
    (isTrashedIn(prev, id) === isTrashedIn(next, id) ||
      (key !== null && key === pageTitleInstanceKey(id, walkHostOf(key))));
}

/** The selected and active nodes that still have their row. */
function keptIds(
  prev: OutlineStateData,
  stays: StaysRow,
): Pick<OutlineStateData, "selectedNodeId" | "activeNodeId"> {
  const kept = (id: string | null, key: string | null) =>
    id !== null && stays(id, key) ? id : null;
  return {
    selectedNodeId: kept(prev.selectedNodeId, prev.selectedInstanceKey),
    activeNodeId: kept(prev.activeNodeId, prev.activeInstanceKey),
  };
}

/**
 * Where the selection goes when its rows `held`, among the rows that `were`
 * drawn, are drawn no more: the row before them that is `now`, else the one
 * after, else nowhere. Every deletion lands here, the page's own, an agent's
 * and another tab's, but one that takes the row being written in from elsewhere
 * (`writtenIn`), and so does a row closed over them.
 */
function rowBeside(
  held: ReadonlySet<string>,
  were: readonly VisibleInstance[],
  now: readonly VisibleInstance[],
): VisibleInstance | null {
  const drawn = new Set(now.map((row) => row.instanceKey));
  const gone = (row: VisibleInstance) => held.has(row.instanceKey);
  const stays = (row: VisibleInstance) => drawn.has(row.instanceKey);
  const first = were.findIndex(gone);
  if (first < 0) return null;
  return were.slice(0, first).findLast(stays) ?? were.slice(first).find(stays) ?? null;
}

/**
 * The row being written in that a move from `prev` takes away, for good or to
 * Trash, when somebody else made it: null when it stays, or when this page
 * deleted it. The person's next letters are for that row, so they are given to
 * no other one.
 */
function writtenIn(
  change: GraphChange,
  { activeNodeId: id, activeInstanceKey: key }: OutlineStateData,
  prev: PageGraphState,
  next: PageGraphState,
): OutlineNode | null {
  if ((change !== "tx" && change !== "resync") || id === null) return null;
  // Out of the scope the page shows, it is not deleted.
  const isDeleted =
    next.index?.getNode(id) === undefined ||
    (isTrashedIn(next, id) && !staysAfter(prev, next)(id, key));
  return isDeleted ? (shownNodesOf(prev).get(id) ?? null) : null;
}

/** The focus that survives a move of the graph: what still has its row. */
function keptFocus(prev: OutlineStateData, stays: StaysRow): Partial<OutlineStateData> {
  const { selectedNodeId, activeNodeId } = keptIds(prev, stays);
  return {
    // A range is drawn again over the moved graph (`follow`); here it is its head.
    ...selectionOf(selectedNodeId, prev.selectedInstanceKey),
    selectionAnchorKey: selectedNodeId !== null ? prev.selectionAnchorKey : null,
    activeNodeId,
    activeInstanceKey: activeNodeId !== null ? prev.activeInstanceKey : null,
    // The caret is the active row's: it goes with it.
    pendingCaret: activeNodeId !== null ? prev.pendingCaret : null,
  };
}

/**
 * The expansion kept across a move from `prev` to `next`: a row shown open
 * stays open when the move makes its node's default collapsed — it gained
 * children or fields while the reader looked at it. It is opened at each
 * place an outline on screen draws the node.
 */
function keptOpen(expansion: Expansion, prev: PageGraphState, next: PageGraphState): Expansion {
  const from = shownNodesOf(prev);
  const to = shownNodesOf(next);
  const flipped = new Set(
    (changedRows(from, to) ?? [...to.values()])
      .filter((node) => node.collapsed && from.get(node.id)?.collapsed === false)
      .map((node) => node.id),
  );
  if (flipped.size === 0) return expansion;
  let kept: Set<string> | null = null;
  for (const host of outlineHostIds()) {
    for (const row of visibleInstancesOf(host, next, expansion)) {
      const place = placeOfInstance(row.instanceKey);
      if (!flipped.has(row.nodeId) || expansion.has(place)) continue;
      kept ??= new Set(expansion);
      kept.add(place);
    }
  }
  return kept ?? expansion;
}

/** The focus each move other than a fresh load keeps: what still has a row, or none at a scope. */
const KEPT_FOCUS: Record<
  Exclude<GraphChange, "load">,
  (prev: OutlineStateData, stays: StaysRow) => Partial<OutlineStateData>
> = {
  tx: keptFocus,
  resync: keptFocus,
  sync: keptIds,
  scope: () => NO_FOCUS,
};

/**
 * Move the outline's own state for a graph move from `prev` to `next`, before
 * the graph store moves. A fresh load keeps nothing and reads the expansion
 * from storage. Every other move keeps the expansion (`keptOpen`) and the
 * focus its kind keeps (`KEPT_FOCUS`). Either way the expansion is made
 * `undoable` against `next`. What it keeps is valid against both states: the
 * focus kept is on rows `next` still shows and `prev` showed, and the rows it
 * keeps open already showed open in `prev`. The row being written in deleted
 * from elsewhere leaves no focus, and the page says so.
 */
function follow(change: GraphChange, prev: PageGraphState, next: PageGraphState): void {
  const outline = useOutlineStore.getState();
  const schema = schemaOf(next);
  if (change === "load") {
    useOutlineStore.setState({
      // A load writes nothing: storage is read, as every tab left it.
      expansion: undoable(loadExpansion(placeOfIdIn(shownNodesOf(next))), schema),
      openReferences: new Set<string>(),
      ...NO_FOCUS,
      restingKey: null,
      pendingCaret: null,
      madeRows: new Map(),
    });
    return;
  }
  const open = keptOpen(outline.expansion, prev, next);
  const expansion = keptExpansion(outline.expansion, schemaOf(prev), open, schema);
  const kept = KEPT_FOCUS[change](outline, staysAfter(prev, next));
  const focus = { ...outline, ...kept };
  const taken = writtenIn(change, outline, prev, next);
  const left =
    change !== "scope" && taken === null && focus.selectedNodeId === null
      ? outline.selectedInstanceKey
      : null;
  const beside =
    left === null
      ? null
      : rowBeside(
          outline.selectedKeys,
          visibleInstancesOf(walkHostOf(left), prev, outline.expansion),
          visibleInstancesOf(walkHostOf(left), next, expansion),
        );
  if (beside !== null) Object.assign(focus, selectionOf(beside.nodeId, beside.instanceKey));
  useOutlineStore.setState({
    expansion,
    openReferences: heldReferences(outline.openReferences, schema),
    ...kept,
    // A range keeps its anchor and its head where the moved graph still
    // draws both, and the rows between them are read again.
    ...selectionOf(focus.selectedNodeId, focus.selectedInstanceKey, focus.selectionAnchorKey, () =>
      focus.selectedInstanceKey === null
        ? []
        : visibleInstancesOf(walkHostOf(focus.selectedInstanceKey), next, expansion),
    ),
  });
  // The page's column takes the keyboard (`usePageKeyboard`), and the words stay in reach.
  if (taken !== null) {
    const held = { of: taken.id, what: "Text", text: taken.text } as const;
    toastRowTaken(held, isTrashedIn(next, taken.id) ? "moved to Trash" : "deleted");
  }
}

/**
 * As the caret or the selection moves to the rows `to` (none: it goes),
 * prune the rows this session made that are empty now (`isEmptyRow`; r1
 * §3.3), however they were made and wherever the focus was since. A row that
 * was there before the session is never one of them. The focus staying
 * on its row prunes nothing.
 * The removal is a graph write like any other, so the outline follows it as
 * it follows every write.
 */
function pruneLeft(to: readonly string[], source?: "restore"): void {
  const { activeNodeId, selectedNodeId, madeRows } = useOutlineStore.getState();
  const at = activeNodeId ?? selectedNodeId;
  if (madeRows.size === 0 || source === "restore" || (at !== null && to.includes(at))) return;
  const rows = outlineNodes();
  for (const [id, madeWith] of madeRows) {
    const row = rows.get(id);
    if (row === undefined || madeWith === null || to.includes(id) || isSysPrefixed(id)) continue;
    if (isEmptyRow(row, { props: madeWith })) browserHost().graph.drop(id, madeWith);
  }
}

/** Let go of the edited row and the selection, the keyboard being on something of `rows`, if anything. */
function letGo(rows: readonly string[]): void {
  pruneLeft(rows);
  useOutlineStore.setState({ ...NO_FOCUS, pendingCaret: null });
}

/** The rows outline host `host` draws over `graph`, opened by `expansion`. */
function visibleInstancesOf(
  host: string,
  graph: PageGraphState,
  expansion: Expansion,
): VisibleInstance[] {
  const page = pageShown(host, graph);
  return page === null ? [] : instancesOver(page, graph, rowsOf(graph), expansion, runnerOf(graph));
}

/** The query answers a walk over `graph` reads: the ones the page has. */
function runnerOf(graph: PageGraphState): EdnRunner | null {
  return graph.queries?.runner() ?? null;
}

/** An outline to walk: the host its rows are keyed under, the node it is rooted at, and the slots around it. */
interface OutlinePage {
  readonly host: string;
  readonly root: string;
  readonly chain: SlotChain;
}

/** The outline host `host` has over `graph`; null while none is mounted under it. */
function pageShown(host: string, graph: PageGraphState): OutlinePage | null {
  const outline = outlineHostOf(host);
  if (outline === undefined) return null;
  return { host, root: outline.root ?? graph.rootNodeId, chain: outline.chain };
}

/**
 * The rows the outline `page` draws of `nodes`, the rows of `graph` opened
 * by `expansion`, with query results as `run` answers them: the walk itself,
 * over rows a caller may open as it tries them (`rowsDrawnOpen`) without
 * moving the outline's own (`rowsOf`), and over a page it may open
 * (`revealNode`).
 */
function instancesOver(
  { host, root, chain }: OutlinePage,
  graph: PageGraphState,
  nodes: NodeMap,
  expansion: Expansion,
  run: EdnRunner | null,
): VisibleInstance[] {
  const views = providedFrameViews().map((view) => view.key);
  return collectVisibleInstances(
    root,
    {
      nodes,
      schema: schemaOf(graph),
      run,
      views,
      chain,
      pages: useOutlineStore.getState().framePages,
      made: useOutlineStore.getState().madeRows,
      expansion,
      references: useOutlineStore.getState().openReferences,
      details: useOutlineStore.getState().frameDetails,
      days: useOutlineStore.getState().frameDays,
      today: todayNow(),
    },
    host,
  );
}

/** What a subtree step picks from a walk: its rows, and the queries it waits for. */
interface Picked {
  readonly rows: readonly VisibleInstance[];
  /** The queries whose answers the step waits for, of those the walk ran; null for every one. */
  readonly awaits: ReadonlySet<string> | null;
}

/** Where a page stands, which a subtree step's rows belong to. */
function pageOf(host: string): readonly unknown[] {
  const graph = graphNow();
  return [graph.rootNodeId, graph.pageScope?.root ?? null, outlineHostOf(host)];
}

/**
 * The rows outline host `host` would draw with every row that
 * `pick` takes from its walk open: the walk, as the outline draws it
 * (`collectVisibleInstances`: query results, references opened in place, a
 * frame's view), tried again with each picked row that is closed opened,
 * until none is. A query's results are its answer, so the walk is read until
 * every query `pick` waits for is answered (`settle`), a query no row had
 * drawn included. Null when the page has moved by then: the rows are that
 * page's, and opening them would land on another.
 */
async function rowsDrawnOpen(
  host: string,
  pick: (rows: readonly VisibleInstance[], nodes: NodeMap, schema: SchemaIndex) => Picked,
): Promise<readonly VisibleInstance[] | null> {
  const page = pageOf(host);
  const read = (run: EdnRunner | null): Picked => drawnOpen(host, graphNow(), run, pick);
  const queries = graphNow().queries;
  const picked = queries === null ? read(null) : await queries.settle(read, ({ awaits }) => awaits);
  const now = pageOf(host);
  if (now.some((at, i) => at !== page[i])) return null;
  return picked.rows;
}

/** One read of `rowsDrawnOpen`, with query results as `run` answers them now. */
function drawnOpen(
  host: string,
  graph: PageGraphState,
  run: EdnRunner | null,
  pick: (rows: readonly VisibleInstance[], nodes: NodeMap, schema: SchemaIndex) => Picked,
): Picked {
  const schema = schemaOf(graph);
  const page = pageShown(host, graph);
  let expansion = useOutlineStore.getState().expansion;
  for (;;) {
    const nodes = shownNodesOf(graph);
    const drawn = page === null ? [] : instancesOver(page, graph, nodes, expansion, run);
    const picked = pick(drawn, nodes, schema);
    const closed = picked.rows.flatMap(
      ({ nodeId, instanceKey }): Array<readonly [string, boolean]> => {
        const node = nodes.get(nodeId);
        return node !== undefined && node.collapsed && !isRowOpen(node, instanceKey, expansion)
          ? [[placeOfInstance(instanceKey), true]]
          : [];
      },
    );
    const next = withChoices(expansion, closed);
    if (next === expansion) return picked;
    expansion = next;
  }
}

/**
 * The rows of the subtree at row `instanceKey`, as the outline of host `host`
 * draws it all open (`subtreeOf`). It waits only for the queries drawn inside it.
 */
function subtreeDrawnOpen(
  instanceKey: string,
  host: string,
): Promise<readonly VisibleInstance[] | null> {
  return rowsDrawnOpen(host, (walk, nodes, schema) => {
    const rows = subtreeOf(walk, instanceKey, nodes);
    return { rows, awaits: queriesOf(rows, nodes, schema) };
  });
}

/** Every row of the scope's outline, as it draws them all open: every query it runs is in it. */
function scopeDrawnOpen(): Promise<readonly VisibleInstance[] | null> {
  return rowsDrawnOpen(MAIN_OUTLINE_HOST, (rows) => ({ rows, awaits: null }));
}

/**
 * Something that is not the row in use took the keyboard: a control inside
 * the outline (a field's value, a live preview's controls), or the page of
 * another pane. The outline lets go of its selected and its edited row, so
 * the selection keymap and the row's editing keys stop acting on keys meant
 * for that. Row `rowId` is not left: the control is drawn for it, and an
 * empty one is being filled, or the press that entered the pane may be on it.
 */
export function releaseOutlineKeyboard(rowId: string): void {
  const { selectedNodeId, activeNodeId } = useOutlineStore.getState();
  if (selectedNodeId !== null || activeNodeId !== null) letGo([rowId]);
}

/**
 * The outline of host `host`, rooted at `root` (absent: at the zoom), is
 * about to stop showing its page: the row of it the keyboard is on, its title
 * included, is let go of, so no key reaches a row that is no longer drawn. One
 * of the page it goes to stays. With no row in use, what the keyboard was on
 * is a control drawn for one, which goes with the page.
 */
export function leaveOutlinePage(host: string, root = graphNow().rootNodeId): void {
  const { selectedInstanceKey: held, getVisibleInstances } = useOutlineStore.getState();
  if (
    held === null ||
    held === pageTitleInstanceKey(root, host) ||
    getVisibleInstances(host).some((row) => row.instanceKey === held)
  ) {
    letGo([]);
  }
}

/**
 * The outline as the projection the page stands in: installed by the outline
 * plugin while it is loaded (`PageProjectionService`), beside this store as
 * the page's editor (`PageEditorService`).
 */
export const outlineProjection: PageProjection = {
  nodeCommands: omittedButtons,
  follow,
  leave: () => letGo([]),
  subscribe: useOutlineStore.subscribe,
  rows: rowsOf,
  reveal: revealNode,
};

/**
 * This outline's rows with the graph they project and its query answers, read now:
 * what a step that knows a row only by id resolves against (`rowTextOf`,
 * `fieldContextOf`).
 */
export function outlineSource(): FieldContextSource {
  const graph = graphNow();
  return { schema: schemaOf(graph), queries: graph.queries, nodes: outlineNodes() };
}
