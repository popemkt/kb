import { useCallback } from "react";
import { definesKind } from "@kb/model";
import {
  arrangesRow,
  browserHost,
  currentKeymap,
  keyChordEvent,
  getCaretSerializedOffset,
  isProjectedRow,
  nodeOfInstance,
  type OutlineNode,
  outdentsRow,
  parentInstanceKey,
  readCaretGeometry,
  rowTextOf,
  shownNode,
  verticalArrowDecision,
  type VerticalNavDecision,
} from "@kb/ui-sdk";
import { outlineSource, useOutlineStore, outlineNodes } from "./outline.store";
import { applyEditingIntent } from "./editing-intents";
import { mapEditingKey, type EditingKeyContext } from "./editing-keymap";
import { EDITING_CONTEXT_ID } from "@kb/outline";
import { titleBefore } from "./row-after";
import { sectionLineBeside } from "./section-lines";
import { fieldSlotCount } from "./value-slot-nav";
import { useOutlineHost } from "./outline-host";

export interface UseNodeKeyDownArgs {
  nodeId: string;
  instanceKey: string;
}

/** Whether row `id` shows its own text (a contextual reference shows its target's). */
function ownsText(id: string): boolean {
  return rowTextOf(outlineSource(), id).textNodeId === id;
}

/**
 * Whether row `instanceKey` is the last of its parent row's, a row its
 * outline draws from the tree: moved out a level, it is drawn after it.
 */
function endsItsParent(instanceKey: string, parent: OutlineNode | undefined): boolean {
  const above = parentInstanceKey(instanceKey);
  return (
    parent?.children.at(-1) === nodeOfInstance(instanceKey) &&
    above !== null &&
    !isProjectedRow(above) &&
    useOutlineStore.getState().instanceAt(above) !== null
  );
}

/** The row as the keymap needs to see it, read from the store and the DOM. */
function readEditingContext(args: {
  nodeId: string;
  instanceKey: string;
  host: string;
  editable: HTMLElement;
}): EditingKeyContext {
  const { nodeId, instanceKey, host, editable } = args;
  const store = useOutlineStore.getState();
  const live = outlineNodes().get(nodeId);
  const shown = rowTextOf(outlineSource(), nodeId);
  // What the row reveals is its shown node's; open or closed is the row's.
  const content = live ? shownNode(live, browserHost().schema()) : undefined;
  const parentId = live?.parentId ?? null;
  const parent = parentId === null ? undefined : outlineNodes().get(parentId);
  return {
    projectedRow: isProjectedRow(instanceKey),
    arranges: arrangesRow(outlineNodes(), nodeId),
    outdents: outdentsRow(outlineNodes(), nodeId),
    nodeId,
    instanceKey,
    host,
    // Serialized caret offset — robust across element boundaries and atomic
    // ref pills (D06).
    cursor: getCaretSerializedOffset(editable),
    text: shown.text,
    childCount: content?.children.length ?? 0,
    canOpen: live?.collapsed === true,
    collapsed: live !== undefined && !store.isOpen(instanceKey),
    parentId,
    siblingIndex: parent ? parent.children.indexOf(nodeId) : -1,
    endsItsParent: endsItsParent(instanceKey, parent),
    previousInstance: store.getPreviousVisibleInstance(instanceKey),
    nextInstance: store.getNextVisibleInstance(instanceKey),
    title: titleBefore(instanceKey),
    sectionLineBeside,
    textLengthOf: (id) => rowTextOf(outlineSource(), id).text.length,
    ownsText,
    joins: (id) =>
      ownsText(id) &&
      arrangesRow(outlineNodes(), id) &&
      !definesKind(browserHost().schema().get(id)),
    readVerticalDecision: (key): VerticalNavDecision =>
      verticalArrowDecision({
        key: key === "ArrowUp" ? "ArrowUp" : "ArrowDown",
        geometry: readCaretGeometry(editable),
      }),
    fieldSlotsOf: fieldSlotCount,
  };
}

/**
 * Mode A structural keymap (r1 §3.2) — shared by list rows and table cells.
 *
 * Three parts, each with one job: read the row's shape, map the chord to an
 * intent through the editing context's keymap ({@link ./editing-keymap}),
 * carry the intent out
 * ({@link ./editing-intents}). Vertical navigation reads visual-line geometry,
 * never naive extremes, and an intent always claims the key.
 */
export function useNodeKeyDown({ nodeId, instanceKey }: UseNodeKeyDownArgs) {
  const host = useOutlineHost();
  return useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const editable = e.currentTarget;
      const intent = mapEditingKey(
        keyChordEvent(e),
        readEditingContext({ nodeId, instanceKey, host, editable }),
        currentKeymap(EDITING_CONTEXT_ID),
      );
      if (intent === null) return;
      e.preventDefault();
      applyEditingIntent(intent, editable);
    },
    [nodeId, instanceKey, host],
  );
}
