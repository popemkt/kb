import { create } from "zustand";
import { unreadableLockMessage, type LockRefusal } from "@kb/model";
import { LOCK_PEOPLE, pageLocks, lockRefusalFor } from "@kb/locks";
import { browserHost } from "@kb/ui-sdk";

export interface Target {
  id: string;
  field?: string;
}
export function heading({ holderState, by, holder, part, id }: LockRefusal) {
  if (holderState === "unreadable") return unreadableLockMessage(id);
  if (holder === LOCK_PEOPLE) return "Locked by hand.";
  return `${by} keeps this ${part === "value" ? "value" : "row"}.`;
}

export function kept({ id, field }: Target) {
  const { get } = browserHost().schema();
  const rules = pageLocks(get, id, field);
  const rule = rules[0];
  return (
    rule && {
      rules,
      reason: lockRefusalFor(
        id,
        rule,
        field !== undefined ? "value" : "text",
        get,
        field !== undefined ? { field } : {},
      ),
    }
  );
}

export const useTarget = create<Target | null>(() => null);
export const close = () => useTarget.setState(null);

export function open(id: string, field?: string) {
  const target = field !== undefined ? { id, field } : { id };
  if (!kept(target)) return false;
  useTarget.setState(target, true);
  return true;
}
