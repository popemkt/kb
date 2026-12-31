/**
 * What each editing intent does, one named step per intent type.
 *
 * The effectful half of the outline's editing contract: {@link ./editing-keymap}
 * decides which intent a chord means, and these steps carry it out against the
 * store, the mutations and — for the soft break, which is typed into the live
 * element — the contenteditable host.
 *
 * Exhaustiveness is the mapped type: a new `EditingIntent` variant with no row
 * here fails the build.
 */
import { createNodeBefore, mergeWithPrevious, splitRow, toggleRowChecks } from "./editing-writes";
import {
  browserHost,
  mayPlace,
  declined,
  type CaretSpot,
  deleteNodes,
  insertLineBreak,
  runKeyCall,
  rowTextOf,
} from "@kb/ui-sdk";
import { outlineSource, useOutlineStore } from "./outline.store";
import type { EditingIntent } from "./editing-keymap";
import { stepOnto } from "./section-lines";
import { enterFields } from "./value-slot-nav";
import { openFromHost } from "./outline-hosts";
import { zoomIntoRow, zoomOut } from "./outline-zoom";
import type { InstanceRef } from "./visible-instances";

type IntentOf<T extends EditingIntent["type"]> = Extract<EditingIntent, { type: T }>;

type EditingSteps = {
  [T in EditingIntent["type"]]: (intent: IntentOf<T>, editable: HTMLElement) => void;
};

/** The caret at the end of the row `row` is, or at its start. */
function caretIn(row: InstanceRef, end: "start" | "end"): CaretSpot {
  const at = end === "end" ? rowTextOf(outlineSource(), row.nodeId).text.length : 0;
  return { nodeId: row.nodeId, instanceKey: row.instanceKey, at };
}

/**
 * Delete the subtree, then put the caret on the previous visible row at its
 * text end — or on the next row at its start. A refused delete leaves the
 * caret in the row.
 */
function deleteSubtree({ nodeId, instanceKey }: IntentOf<"deleteSubtree">): void {
  if (declined(mayPlace("delete", [nodeId]))) return;
  const store = useOutlineStore.getState();
  const prev = store.getPreviousVisibleInstance(instanceKey);
  const next = store.getNextVisibleInstance(instanceKey);
  const caret = prev ? caretIn(prev, "end") : next ? caretIn(next, "start") : undefined;
  void deleteNodes(browserHost().writes, [nodeId], caret);
}

/**
 * An empty leaf: delete it and focus the end of the previous visible row. A
 * refused delete leaves the caret in the row.
 */
function deleteEmptyRow({ nodeId, instanceKey }: IntentOf<"deleteEmptyRow">): void {
  if (declined(mayPlace("delete", [nodeId]))) return;
  const { getPreviousVisibleInstance, madeRows } = useOutlineStore.getState();
  const prev = getPreviousVisibleInstance(instanceKey);
  const caret = prev === null ? undefined : caretIn(prev, "end");
  void browserHost().writes.deleteNode(nodeId, caret, madeRows.get(nodeId) ?? undefined);
}

function mergeNextIn({ nodeId, instanceKey, nextNodeId, caret }: IntentOf<"mergeNextIn">): void {
  if (declined(mayPlace("delete", [nextNodeId]))) return;
  void browserHost()
    .writes.mergeNextIntoThis(nodeId, nextNodeId)
    .then(() => {
      useOutlineStore.getState().activateNode(nodeId, caret, instanceKey);
    });
}

const EDITING_STEPS: EditingSteps = {
  claim: () => {},
  softBreak: (_intent, editable) => insertLineBreak(editable),
  split: ({ nodeId, instanceKey, cursor }) => void splitRow(nodeId, cursor, instanceKey),
  indent: ({ nodeId, cursor }) => {
    if (!declined(mayPlace("indent", [nodeId])))
      void browserHost().writes.indentNodes([nodeId], cursor);
  },
  outdent: ({ nodeId, cursor }) => {
    if (!declined(mayPlace("outdent", [nodeId])))
      void browserHost().writes.outdentNodes([nodeId], cursor);
  },
  deleteSubtree,
  deleteEmptyRow,
  mergeIntoPrevious: ({ nodeId, instanceKey }) => {
    if (!declined(mayPlace("delete", [nodeId]))) void mergeWithPrevious(nodeId, instanceKey);
  },
  mergeNextIn,
  moveUp: ({ nodeId }) => {
    if (!declined(mayPlace("move", [nodeId]))) void browserHost().writes.moveNodesUp([nodeId]);
  },
  moveDown: ({ nodeId }) => {
    if (!declined(mayPlace("move", [nodeId]))) void browserHost().writes.moveNodesDown([nodeId]);
  },
  toggleCheck: ({ nodeId }) => void toggleRowChecks([nodeId]),
  toggleCollapse: ({ instanceKey }) => useOutlineStore.getState().toggleCollapse(instanceKey),
  expandSubtree: ({ instanceKey, host }) =>
    void useOutlineStore.getState().expandSubtree(instanceKey, host),
  collapseSubtree: ({ instanceKey, host }) =>
    void useOutlineStore.getState().collapseSubtree(instanceKey, host),
  createBefore: ({ nodeId, instanceKey }) => void createNodeBefore(nodeId, instanceKey),
  zoom: ({ nodeId, host }) => zoomIntoRow(nodeId, host),
  zoomOut: ({ host }) => zoomOut(host),
  // Collapsed / leaf: open the enclosing page, as the row's outline opens one.
  zoomToParent: ({ parentId, host }) => openFromHost(host, parentId),
  moveCaretToRow: ({ nodeId, instanceKey, cursor, x }) =>
    useOutlineStore.getState().activateNode(nodeId, x === null ? cursor : { x }, instanceKey),
  select: ({ nodeId, instanceKey }) => useOutlineStore.getState().selectNode(nodeId, instanceKey),
  leaveText: ({ nodeId, instanceKey }) => useOutlineStore.getState().leaveText(nodeId, instanceKey),
  enterFields: ({ instanceKey, which }) => void enterFields(instanceKey, which),
  stepOnto: ({ line }) => stepOnto(line),
  runAction: (step) => void runKeyCall(step),
  runCommand: (step) => void runKeyCall(step),
};

/**
 * Run the step for `intent`.
 *
 * Generic in the intent's own `type` so the indexed call needs no cast: the
 * table entry and the intent are correlated by construction.
 */
export function applyEditingIntent<T extends EditingIntent["type"]>(
  intent: IntentOf<T>,
  editable: HTMLElement,
): void {
  EDITING_STEPS[intent.type](intent, editable);
}
