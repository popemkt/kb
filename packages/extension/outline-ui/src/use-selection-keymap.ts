import { useEffect } from "react";
import {
  arrangesRow,
  browserHost,
  currentKeymap,
  isProjectedRow,
  keyChordEvent,
  outdentsRow,
  shownNode,
} from "@kb/ui-sdk";
import { isContextualRef } from "@kb/model";
import { mapSelectionKey, ownsItsKeys, type SelectionKeyContext } from "./selection-keymap";
import { SELECTION_CONTEXT_ID } from "@kb/outline";
import { useOutlineStore, outlineNodes } from "./outline.store";
import { applySelectionAction } from "./selection-actions";
import { sectionLineBeside } from "./section-lines";
import { titleBefore } from "./row-after";
import { fieldSlotCount } from "./value-slot-nav";
import type { InstanceRef } from "./visible-instances";

/** The rows as the selection's keys see them, `row` being the one selected: read now. */
function selectionKeyContext(row: InstanceRef): SelectionKeyContext {
  const store = useOutlineStore.getState();
  return {
    selectedNodeId: row.nodeId,
    selectedInstanceKey: row.instanceKey,
    activeNodeId: store.activeNodeId,
    getPreviousVisibleInstance: store.getPreviousVisibleInstance,
    getNextVisibleInstance: store.getNextVisibleInstance,
    titleBefore,
    sectionLineBeside,
    instanceAt: store.instanceAt,
    fieldSlotsOf: fieldSlotCount,
    getNode: (id, instanceKey) => {
      const n = outlineNodes().get(id);
      if (!n) return undefined;
      // Children are the shown node's; collapse and place are the row's.
      return {
        canOpen: n.collapsed,
        collapsed: !store.isOpen(instanceKey),
        childIds: shownNode(n, browserHost().schema()).children,
        parentId: n.parentId,
        isReference: isContextualRef(n) && !isProjectedRow(instanceKey),
        arranges: arrangesRow(outlineNodes(), id),
        outdents: outdentsRow(outlineNodes(), id),
      };
    },
  };
}

/** Do what `e` means on row `row`, selected; whether it meant anything. */
export function pressOnRow(e: KeyboardEvent, row: InstanceRef): boolean {
  const action = mapSelectionKey(
    keyChordEvent(e),
    selectionKeyContext(row),
    currentKeymap(SELECTION_CONTEXT_ID),
  );
  if (action === null) return false;
  e.preventDefault();
  applySelectionAction(action);
  return true;
}

/** Window-level selection-mode keymap while a node is selected (not editing). */
export function useSelectionKeymap(): void {
  const selectedNodeId = useOutlineStore((s) => s.selectedNodeId);
  const selectedInstanceKey = useOutlineStore((s) => s.selectedInstanceKey);
  const activeNodeId = useOutlineStore((s) => s.activeNodeId);

  useEffect(() => {
    if (selectedNodeId === null || selectedInstanceKey === null || activeNodeId !== null)
      return undefined;

    const onKeyDown = (e: KeyboardEvent) => {
      if (ownsItsKeys(e.target)) return;
      // A key the focused element already handled (the selected row's own
      // Enter/Space) is not a selection key a second time.
      if (e.defaultPrevented) return;

      const { selectedNodeId: nodeId, selectedInstanceKey: instanceKey } =
        useOutlineStore.getState();
      if (nodeId !== null && instanceKey !== null) pressOnRow(e, { nodeId, instanceKey });
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedNodeId, selectedInstanceKey, activeNodeId]);
}
