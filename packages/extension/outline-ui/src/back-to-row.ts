import { bringIntoView, drawnAt } from "./drawn-at";
import { useOutlineStore } from "./outline.store";
import type { InstanceRef } from "./visible-instances";

/**
 * From a control drawn for a row (its box, a field value, a hidden field's
 * chip) to a row, its own or one beside it: selected, and holding focus, so
 * the selection's keys reach it rather than the control's (DESIGN-UI.md →
 * Two keymaps, one row). It is found by its instance, so it is the same in an
 * outline, a table and a card.
 */
export function backToRow({ nodeId, instanceKey }: InstanceRef): void {
  drawnAt(instanceKey)?.focus({ preventScroll: true });
  useOutlineStore.getState().selectNode(nodeId, instanceKey);
  bringIntoView(instanceKey, { block: "nearest" });
}
