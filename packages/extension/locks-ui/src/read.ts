import { create } from "zustand";
import { unreadableLockMessage, type LockRefusal } from "@kb/model";
import { LOCK_PEOPLE, pageLocks } from "@kb/locks";
import { browserHost } from "@kb/ui-sdk";

export interface Target {
  id: string;
  field: string | undefined;
}
export function heading({ holderState, by, holder, part, id }: LockRefusal) {
  if (holderState === "unreadable") return unreadableLockMessage(id);
  if (holder === LOCK_PEOPLE) return "Locked by hand.";
  return `${by} keeps this ${part === "value" ? "value" : "row"}.`;
}

export function kept(id: string, field?: string) {
  return pageLocks(browserHost().schema().get, id, field).length > 0;
}

export const useTarget = create<Target | null>(() => null);
export const close = () => useTarget.setState(null);

export function open(id: string, field?: string) {
  if (!kept(id, field)) return false;
  useTarget.setState({ id, field }, true);
  return true;
}
