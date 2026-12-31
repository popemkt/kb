import { bringIntoView, drawnAt } from "./drawn-at";
import { useOutlineStore } from "./outline.store";
import type { InstanceRef } from "./visible-instances";

/**
 * Back from a control drawn for a row (its box, a field value, a hidden
 * field's chip) to the row: selected, and holding focus, so the
 * selection's keys reach it rather than the control's (DESIGN-UI.md → Two
 * keymaps, one row). The row is its block's tree item, the first in the
 * block, ahead of its fields and children.
 */
export function backToRow(from: Element | null, nodeId: string, instanceKey: string): void {
  from
    ?.closest("[data-node-block='true']")
    ?.querySelector<HTMLElement>("[role='treeitem']")
    ?.focus({ preventScroll: true });
  useOutlineStore.getState().selectNode(nodeId, instanceKey);
}

/** Select `row`, and hold the focus on it where it is drawn. */
export function selectRow({ nodeId, instanceKey }: InstanceRef): void {
  drawnAt(instanceKey)?.focus({ preventScroll: true });
  useOutlineStore.getState().selectNode(nodeId, instanceKey);
  bringIntoView(instanceKey, { block: "nearest" });
}
