/**
 * What each selection action does, one named step per action type.
 *
 * The mapper decides *which* action a chord means; this decides *what* the
 * action does. Keeping them apart is what lets the chord table be tested as
 * data and the store choreography — parent lookup plus scroll, create-after
 * placement, the delete's focus hand-off — be read and tested as steps.
 *
 * Exhaustiveness is the mapped type: a new `SelectionKeyAction` variant with
 * no row here fails the build, so adding an action adds a row rather than a
 * branch.
 */
import { bringIntoView } from "./drawn-at";
import { createNodeBefore, createTransientNode, toggleRowChecks } from "./editing-writes";
import {
  arrangesRow,
  asOneWrite,
  browserHost,
  childInstanceKey,
  deleteNodes,
  nodeOfInstance,
  outdentsRow,
  rowTextReadOnlyReason,
  runKeyCall,
  shownNode,
  shownNodeId,
  toast,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { selectionRoots } from "@kb/model";
import type { SelectionKeyAction } from "./selection-keymap";
import { useOutlineStore, outlineNodes } from "./outline.store";
import { stepOnto } from "./section-lines";
import { enterFields } from "./value-slot-nav";
import { zoomIntoRow, zoomOut } from "./outline-zoom";
import { outlineHostOfInstance } from "./outline-hosts";

type ActionOf<T extends SelectionKeyAction["type"]> = Extract<SelectionKeyAction, { type: T }>;

type SelectionSteps = {
  [T in SelectionKeyAction["type"]]: (action: ActionOf<T>) => void;
};

/** Move the selection by `move`, and the page with it as far as shows where it went. */
function showing(move: (store: ReturnType<typeof useOutlineStore.getState>) => void): void {
  const { getState } = useOutlineStore;
  move(getState());
  const { selectedInstanceKey: key } = getState();
  if (key !== null) bringIntoView(key, { block: "nearest" });
}

function selectParent({ nodeId }: ActionOf<"selectParent">): void {
  const parent = outlineNodes().get(nodeId)?.parentId ?? null;
  if (parent !== null) showing((store) => store.selectNode(parent));
}

/** The children a row shows — its shown node's (`lib/contextual-ref`). */
function shownChildren(nodeId: string): readonly string[] {
  const node = outlineNodes().get(nodeId);
  return node ? shownNode(node, browserHost().schema()).children : [];
}

/** The first child as drawn under this row instance, not at its own place. */
function selectFirstChild({ nodeId, instanceKey }: ActionOf<"selectFirstChild">): void {
  const first = shownChildren(nodeId)[0];
  if (first === undefined) return;
  showing((store) => store.selectNode(first, childInstanceKey(instanceKey, first)));
}

/** 'o': directly below = first child when expanded, else next sibling (D07). */
function createAfter({ nodeId, instanceKey }: ActionOf<"createAfter">): void {
  const node = outlineNodes().get(nodeId);
  // The first row drawn under it: a reference's first child is its target's.
  const first = useOutlineStore.getState().isOpen(instanceKey)
    ? shownChildren(nodeId)[0]
    : undefined;
  if (first !== undefined) {
    void createNodeBefore(first);
    return;
  }
  void createTransientNode(node?.parentId ?? WORKSPACE_ROOT_ID, nodeId, instanceKey);
}

/**
 * Handle an edit gesture (Enter or typing) on a read-only row. If a `node`
 * lock covers the shown node and declares an edit action, invoke it with
 * `{ id }`; otherwise show the read-only reason. Returns true when handled
 * (so the caller does not focus or mutate the row).
 */
function handleReadOnlyEdit(nodeId: string): boolean {
  const host = browserHost();
  const schema = host.schema();
  const node = outlineNodes().get(nodeId);
  const reason = rowTextReadOnlyReason(
    nodeId,
    node,
    schema,
    (id) => host.graph.state().index?.isVirtual(id) ?? false,
  );
  if (reason === null) return false;
  const shownId = node === undefined ? nodeId : shownNodeId(node);
  const nodeOf = (id: string) => schema.get(id);
  const lock = browserHost().rules.gesture(
    { kind: "text", id: shownId },
    (key) => nodeOf(key) ?? (key === shownId ? node : undefined),
  );
  if (lock?.edit !== undefined) {
    void runKeyCall({ type: "runAction", action: lock.edit, input: { id: shownId } });
  } else {
    toast(reason, "info");
  }
  return true;
}

/** A printable character: edit the row at the end of its text, the character typed there. */
function append({ nodeId, instanceKey, char }: ActionOf<"append">): void {
  if (handleReadOnlyEdit(nodeId)) return;
  useOutlineStore.getState().activateNode(nodeId, "end", instanceKey, char);
}

/**
 * The rows a move or a delete acts on (DESIGN-UI.md → Outline editor, "A
 * selection is a range of rows"): a range's top rows, in order, else the
 * row the action names.
 */
function topRows(nodeId: string): { readonly ids: readonly string[]; readonly range: boolean } {
  const rows = useOutlineStore.getState().selectedRows();
  if (rows.length <= 1) return { ids: [nodeId], range: false };
  const nodes = outlineNodes();
  return {
    ids: selectionRoots(
      rows.map((row) => row.nodeId),
      (id) => nodes.get(id)?.parentId,
    ),
    range: true,
  };
}

/**
 * The rows what marks a node acts on (DESIGN-UI.md → Outline editor, "A
 * selection is a range of rows"): each row of a range, in order, else the
 * row the action names.
 */
function eachRow(nodeId: string): readonly string[] {
  const rows = useOutlineStore.getState().selectedRows();
  return rows.length <= 1 ? [nodeId] : rows.map((row) => row.nodeId);
}

/** The instances of the rows the selection marks: each row of a range, else the head's. */
function eachInstance(instanceKey: string): readonly string[] {
  const rows = useOutlineStore.getState().selectedRows();
  return rows.length <= 1 ? [instanceKey] : rows.map((row) => row.instanceKey);
}

/**
 * Move the rows the selection acts on as one block (`write`), then select
 * the range again at their new rows, its anchor and head where they were.
 * One of them that keeps its place (`allows`) keeps them all.
 */
function arrange(
  write: (ids: readonly string[]) => Promise<void>,
  nodeId: string,
  allows: typeof arrangesRow = arrangesRow,
): void {
  const { ids, range } = topRows(nodeId);
  const nodes = outlineNodes();
  if (!ids.every((id) => allows(nodes, id))) return;
  const schema = browserHost().schema();
  const nodeOf = (id: string) => schema.get(id);
  if (
    ids.some(
      (id) =>
        browserHost().rules.gesture(
          { kind: "move", id, parentId: nodes.get(id)?.parentId },
          nodeOf,
        ) !== null,
    )
  ) {
    return;
  }
  const { selectionAnchorKey } = useOutlineStore.getState();
  void write(ids).then(() => {
    if (range && selectionAnchorKey !== null) {
      useOutlineStore.getState().selectRange(nodeOfInstance(selectionAnchorKey), nodeId);
    }
  });
}

/**
 * ⌘⇧← and ⌘⇧→ (DESIGN-UI.md → Groups): every selected row one group over
 * from its own, as its frame draws them, a block shift; a row with no group
 * on that side stays where it is. It is one write. The selection stays on
 * its rows, since a row's instance does not name its group, and a calendar
 * pages to where the head lands when that leaves the days it shows.
 */
function moveToGroup({ instanceKey, side }: ActionOf<"moveToGroup">): void {
  const store = useOutlineStore.getState();
  const head = store.instanceAt(instanceKey);
  const seen = new Set<string>();
  const moves = store.selectedRows().flatMap(({ nodeId, group }) => {
    const step = group?.[side] ?? null;
    if (group === undefined || step === null || seen.has(nodeId)) return [];
    seen.add(nodeId);
    return [{ nodeId, fieldId: group.fieldId, value: step.value }];
  });
  void asOneWrite(
    browserHost().writes,
    moves.map((move) => move.nodeId),
    (writes) =>
      Promise.all(moves.map((move) => writes.moveToGroup(move.nodeId, move.fieldId, move.value))),
  );
  const opens = head?.group?.[side]?.opens;
  if (head?.group !== undefined && opens !== undefined) store.showDay(head.group.frameId, opens);
  if (head !== null) bringIntoView(head.instanceKey, { block: "nearest" });
}

/**
 * Delete the rows the selection acts on, as one write. The selection goes to
 * the row beside them as the outline follows the write (`rowBeside`); a
 * refused delete leaves the rows where they were, and the selection on them.
 */
function deleteRow({ nodeId }: ActionOf<"delete">): void {
  const { ids } = topRows(nodeId);
  const nodes = outlineNodes();
  const schema = browserHost().schema();
  const nodeOf = (id: string) => schema.get(id);
  if (
    ids.some(
      (id) =>
        browserHost().rules.gesture(
          { kind: "delete", id, parentId: nodes.get(id)?.parentId },
          nodeOf,
        ) !== null,
    )
  ) {
    return;
  }
  void deleteNodes(browserHost().writes, ids);
}

const SELECTION_STEPS: SelectionSteps = {
  select: ({ nodeId, instanceKey }) => showing((store) => store.selectNode(nodeId, instanceKey)),
  stepOnto: ({ line }) => stepOnto(line),
  extend: ({ direction }) => showing((store) => store.extendSelection(direction)),
  enterFields: ({ instanceKey, which }) => void enterFields(instanceKey, which),
  clear: () => useOutlineStore.getState().selectNode(null),
  edit: ({ nodeId, instanceKey }) => {
    if (handleReadOnlyEdit(nodeId)) return;
    useOutlineStore.getState().activateNode(nodeId, 0, instanceKey);
  },
  // Three chords, one gesture: ArrowLeft and ArrowRight only reach these rows
  // when the toggle would move in their direction.
  toggleCollapse: ({ instanceKey }) => useOutlineStore.getState().toggleCollapse(instanceKey),
  toggleCheck: ({ nodeId }) => void toggleRowChecks(eachRow(nodeId)),
  collapse: ({ instanceKey }) => useOutlineStore.getState().toggleCollapse(instanceKey),
  expand: ({ instanceKey }) => useOutlineStore.getState().toggleCollapse(instanceKey),
  selectParent,
  selectFirstChild,
  indent: ({ nodeId }) => arrange((ids) => browserHost().writes.indentNodes(ids), nodeId),
  outdent: ({ nodeId }) =>
    arrange((ids) => browserHost().writes.outdentNodes(ids), nodeId, outdentsRow),
  moveUp: ({ nodeId }) => arrange((ids) => browserHost().writes.moveNodesUp(ids), nodeId),
  moveDown: ({ nodeId }) => arrange((ids) => browserHost().writes.moveNodesDown(ids), nodeId),
  moveToGroup,
  // The selection's keys are the page's, pressed in no pane, so a row's
  // outline is the one its key names. GAP [[01M411FPC839XBJJ873V1VYYYD]]
  zoom: ({ nodeId, instanceKey }) => zoomIntoRow(nodeId, outlineHostOfInstance(instanceKey)),
  zoomOut: ({ instanceKey }) => zoomOut(outlineHostOfInstance(instanceKey)),
  expandSubtree: ({ instanceKey }) => {
    for (const key of eachInstance(instanceKey)) {
      void useOutlineStore.getState().expandSubtree(key, outlineHostOfInstance(key));
    }
  },
  collapseSubtree: ({ instanceKey }) => {
    for (const key of eachInstance(instanceKey)) {
      void useOutlineStore.getState().collapseSubtree(key, outlineHostOfInstance(key));
    }
  },
  createAfter,
  createBefore: ({ nodeId, instanceKey }) => void createNodeBefore(nodeId, instanceKey),
  append,
  delete: deleteRow,
  runAction: (step) => void runKeyCall(step),
  runCommand: (step) => void runKeyCall(step),
};

/**
 * Run the step for `action`.
 *
 * The generic key is what makes the indexed call typecheck without a cast: with
 * `T` bound to the action's own `type`, the table entry and the action are
 * correlated by construction.
 */
export function applySelectionAction<T extends SelectionKeyAction["type"]>(
  action: ActionOf<T>,
): void {
  SELECTION_STEPS[action.type](action);
}
