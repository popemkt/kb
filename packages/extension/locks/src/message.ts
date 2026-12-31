import { LOCK_IDS } from "./ids.ts";
import { SYSTEM_IDS, extensionNameOf, unreadableLockMessage, type LockRefusal } from "@kb/model";
import { LOCK_PEOPLE } from "./lock-record.ts";

export function lockMessage(refusal: LockRefusal): string {
  const { id } = refusal;
  if (refusal.holderState === "unreadable") return unreadableLockMessage(id);
  if (refusal.field === LOCK_IDS.extensionLocksField) {
    if (refusal.part === "delete" || refusal.part === "place")
      return `${id}: this extension node stays under ${SYSTEM_IDS.extensionsRoot} while locks or a release mark name it.`;
    return `${id}: only the host may write this extension's lock declaration. Change its manifest.`;
  }
  if (refusal.part === "lock" && refusal.field === LOCK_IDS.extensionLockReleaseField)
    return `${id}: use lock.release or lock.adopt to change an extension's lock release state.`;
  if (refusal.part === "lock" && refusal.field === LOCK_IDS.lockField)
    return `${id}: use node.lock or node.unlock to change the lock record.`;
  const part = {
    text: "text",
    tags: "the tag list",
    place: "the position among siblings",
    delete: "deletion",
    children: "the child list",
    fields: "the set of fields",
    value: `the value of ${refusal.field ?? "this field"}`,
    lock: "the lock record",
  }[refusal.part];
  if (refusal.holderState !== undefined) {
    const name = extensionNameOf(refusal.holder) ?? refusal.holder;
    const detail = {
      off: `(currently off). Turn it on or release its data (kb ext release ${name}).`,
      gone: `(not installed). Reinstall and turn it on or release its data (kb ext release ${name}).`,
      not_running: `(installed but not running, see kb ext list). Release its data (kb ext release ${name}).`,
    }[refusal.holderState];
    return `${id}: ${part} is locked by ${refusal.by} ${detail}`;
  }
  const step =
    refusal.holder === LOCK_PEOPLE
      ? `Run kb unlock ${id}.`
      : refusal.edit === undefined
        ? `Only ${refusal.by} can change it.`
        : `Use ${refusal.edit}.`;
  return `${id}: ${part} is locked by ${refusal.by}. ${step}`;
}
