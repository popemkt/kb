/**
 * What a press on a row's bullet does beside its click, wherever the outline
 * or a frame view draws the row (DESIGN-UI.md → A node opens in its tag's
 * view, "The bullet's menu"): a right click or a held finger opens the node
 * menu on the row, as ⌘K does on a selected or an edited one, and a drag
 * carries the row (`row-drag`). A projected row has no place of its own to
 * leave, so it is not carried.
 */
import { browserHost, type FrameSubject, isProjectedRow } from "@kb/ui-sdk";
import { useOutlineStore } from "./outline.store";
import { carryRow } from "./row-drag";

export const bulletPress: FrameSubject["bulletPress"] = (nodeId, instanceKey) => {
  return {
    onMenu: () => {
      const { activeNodeId, activeInstanceKey, selectNode } = useOutlineStore.getState();
      const edited = activeNodeId === nodeId && activeInstanceKey === instanceKey;
      if (!edited) selectNode(nodeId, instanceKey);
      browserHost().setNodePaletteOpen(true);
    },
    ...(isProjectedRow(instanceKey)
      ? {}
      : { onCarry: (press) => carryRow(press, nodeId, instanceKey) }),
  };
};
