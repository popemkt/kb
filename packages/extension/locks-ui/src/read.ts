import { create } from "zustand";
import { unreadableLockMessage, type LockRefusal } from "@kb/model";
import { LOCK_PEOPLE, pageLocks } from "@kb/locks";
import { browserHost } from "@kb/ui-sdk";

export interface Target {
  row: string;
  id: string;
  reason: string | undefined;
  place: string | undefined;
  field: string | undefined;
  button?: HTMLElement | undefined;
}
export function heading({ holderState, by, holder, part, id }: LockRefusal) {
  if (holderState === "unreadable") return unreadableLockMessage(id);
  if (holder === LOCK_PEOPLE) return "Locked by hand.";
  return `${by} keeps this ${part === "value" ? "value" : "row"}.`;
}

// A reference shows the note's content, but keeps its own place in a list.
export function targetOf(row: string, field?: string, reason?: string | null): Target | null {
  const host = browserHost();
  const schema = host.schema();
  const shown = field === undefined ? (schema.shownIdOf(row) ?? row) : row;
  const held =
    shown === row
      ? null
      : host.rules.gesture(
          { kind: "move", id: row, parentId: schema.get(row)?.parentId },
          schema.get,
        );
  const note = pageLocks(schema.get, shown, field).length > 0;
  const id = note ? shown : (held?.id ?? shown);
  if (!note && !held && (reason === null || reason === undefined)) return null;
  return {
    row,
    id,
    field,
    place: held?.by,
    reason: !note && !held ? (reason ?? undefined) : undefined,
  };
}

export const useTarget = create<Target | null>(() => null);
export const close = () => useTarget.setState(null);

export function show(target: Target | null, button?: HTMLElement) {
  if (!target) return false;
  button ??= [...document.querySelectorAll<HTMLElement>("[data-lock-row]")].find(
    (mark) => mark.dataset["lockRow"] === target.row && mark.dataset["lockField"] === target.field,
  );
  if (button && useTarget.getState()?.button === button) {
    close();
    return true;
  }
  button?.focus({ preventScroll: true });
  useTarget.setState({ ...target, button }, true);
  return true;
}
