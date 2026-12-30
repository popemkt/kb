/**
 * Why the commit refuses a person's write (DESIGN.md → Data model → write
 * protection), as data: the node it is refused for and the part of the rule
 * the write breaks. Each surface words it from this
 * ({@link writeRefusalMessage} for an agent or a command line, the page for
 * a person), so the reason is stated once and read by each.
 *
 * A lock's write (`lockTxRefusal`, in lock.ts):
 * - `kept`: `id` is kept by `lock` (held by `holder`, labelled `by`), and
 *   the write changes `part` (`text`, `tags`, `place`, `delete`, `children`,
 *   `fields`, `value`, or `lock`, naming `field` when one is involved and
 *   `edit` when the lock declares an edit action). Only a call inside the
 *   holder's own call chain may make it; `--force` does not bypass it.
 *
 * Trash's own removal (`keptTxRefusal` in `@kb/operations`):
 * - `trash`: `id` is `sys.trash`, which is neither deleted nor put in Trash,
 *   with `--force` or without.
 *
 * A system node's write (`systemTxRefusal`, in system-write.ts):
 * - `mint`: `id` is a system id the graph does not hold, which only its
 *   owner's seed makes.
 * - `place`, `stamp`: the node keeps the place its owner gave it (the list
 *   that holds it, and its rank there) and its creation stamp.
 * - `list`: the values of `field`, one of its additive lists
 *   (`ADDITIVE_FIELDS`), keep what its owner seeded, in their order.
 * - `setting`: `field` is not a setting of the node, so its values on it are
 *   its owner's.
 * - `delete`: removing a system node, by deleting it or by putting it in
 *   Trash, is its owner's.
 *
 * And `virtual`: the index serves the node from a source that is not the
 * store (a saved query's `.edn`), which is where it changes
 * (`personWriteRefusal` in `@kb/operations`, which asks the index).
 *
 * Schemas, because the refusal travels: the commit's `forbidden` failure
 * carries it as its details, and a surface reads it back from a receipt
 * ({@link writeRefusalOf}).
 */
import { Schema } from "effect";
import { LOCK_PEOPLE, unreadableLockMessage } from "./lock-record.ts";
import { SYSTEM_IDS, extensionNameOf } from "./model.ts";

const LOCK_REFUSAL_PARTS = [
  "text",
  "tags",
  "place",
  "delete",
  "children",
  "fields",
  "value",
  "lock",
] as const;
export type LockRefusalPart = (typeof LOCK_REFUSAL_PARTS)[number];

const LockRefusalSchema = Schema.Struct({
  rule: Schema.Literal("kept"),
  id: Schema.String,
  lock: Schema.String,
  holder: Schema.String,
  by: Schema.String,
  part: Schema.Literals(LOCK_REFUSAL_PARTS),
  field: Schema.optionalKey(Schema.String),
  edit: Schema.optionalKey(Schema.String),
  holderState: Schema.optionalKey(Schema.Literals(["off", "gone", "not_running", "unreadable"])),
});
export type LockRefusal = typeof LockRefusalSchema.Type;

const SystemRefusalSchema = Schema.Union([
  Schema.Struct({
    rule: Schema.Literals(["mint", "place", "stamp", "delete"]),
    id: Schema.String,
  }),
  Schema.Struct({
    rule: Schema.Literals(["list", "setting"]),
    id: Schema.String,
    field: Schema.String,
  }),
]);
export type SystemRefusal = typeof SystemRefusalSchema.Type;

const WriteRefusalSchema = Schema.Union([
  LockRefusalSchema,
  SystemRefusalSchema,
  Schema.Struct({ rule: Schema.Literals(["virtual", "trash"]), id: Schema.String }),
]);
export type WriteRefusal = typeof WriteRefusalSchema.Type;

const isWriteRefusal = Schema.is(WriteRefusalSchema);

/** A refusal of a system node's write: what is its owner's, and how its owner overrides. */
const refused = (sentence: string) => `${sentence} (use force to override)`;

function lockMessage(refusal: LockRefusal): string {
  const { id } = refusal;
  if (refusal.holderState === "unreadable") return unreadableLockMessage(id);
  if (refusal.field === SYSTEM_IDS.extensionLocksField) {
    if (refusal.part === "delete" || refusal.part === "place")
      return `${id}: this extension node stays under ${SYSTEM_IDS.extensionsRoot} while locks or a release mark name it.`;
    return `${id}: only the host may write this extension's lock declaration. Change its manifest.`;
  }
  if (refusal.part === "lock" && refusal.field === SYSTEM_IDS.extensionLockReleaseField)
    return `${id}: use lock.release or lock.adopt to change an extension's lock release state.`;
  if (refusal.part === "lock" && refusal.field === SYSTEM_IDS.lockField)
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

/** `refusal` as a sentence for an agent or a command line: what is kept, and the override. */
export function writeRefusalMessage(refusal: WriteRefusal): string {
  const { id } = refusal;
  switch (refusal.rule) {
    case "kept":
      return lockMessage(refusal);
    case "virtual":
      return `${id} is read from its source file, not the store; change it there`;
    case "trash":
      return `${id} is Trash itself, which can be neither deleted nor put in Trash, force or not`;
    case "mint":
      return refused(`${id} is a system id, which only its owner's seed mints`);
    case "place":
      return refused(`${id} keeps the place its owner gave it`);
    case "stamp":
      return refused(`${id} keeps its creation stamp`);
    case "list":
      return refused(
        `${id} keeps the ${refusal.field} values its owner seeded, in their order: a person's may be added, moved or removed`,
      );
    case "setting":
      return refused(`${refusal.field} on ${id} is its owner's to write`);
    case "delete":
    default:
      return refused(`${id} is its owner's to delete`);
  }
}

/** The refusal a `forbidden` failure's `details` carry, or null when they carry none. */
export function writeRefusalOf(details: unknown): WriteRefusal | null {
  return isWriteRefusal(details) ? details : null;
}
