/**
 * The creation record (DESIGN.md → Data model → write protection): one
 * hidden system field a commit puts on a node an extension creates, and
 * which the commit marks once someone other than that extension changes the
 * node's own text, tags or fields, or adds a child of their own under it.
 * The mark never goes back by itself; it is a record of origin, not a lock
 * or access control, and never refuses ordinary work.
 *
 * Only the commit writes it: `creationChangesOf` says what the commit writes,
 * `withCommitNotes` lays it on the transaction with the Trash provenance, and
 * `withCallerCreation` hides the commit's own note from the lock gate, which
 * judges what the caller wrote.
 */
import { Option, Schema } from "effect";
import { canonicalJson } from "./canonical.ts";
import { SYSTEM_IDS, type KbNode, type NodeId, type PropValue } from "./model.ts";
import type { StoredGraph } from "./store-state.ts";
import { TRASH_FIELDS } from "./trash.ts";
import { changedFields, type StoreTx } from "./tx.ts";

const CreationRecordSchema = Schema.Struct({
  by: Schema.NonEmptyString,
  changed: Schema.Boolean,
});

/** Who created a node, and whether someone else has changed it since. */
export type CreationRecord = typeof CreationRecordSchema.Type;

const decodeRecord = Schema.decodeUnknownOption(Schema.fromJsonString(CreationRecordSchema));

/**
 * The creation record on `node`, or null when it has none (a person's node,
 * a seeded node, or older data): created by which extension family, and
 * changed by others or not.
 */
export function creationOf(node: Pick<KbNode, "props"> | undefined): CreationRecord | null {
  const [value] = node?.props[SYSTEM_IDS.creationField] ?? [];
  if (value?.t !== "str") return null;
  return Option.getOrNull(decodeRecord(value.v));
}

/** The value the field holds for `record`. */
const creationValue = (record: CreationRecord): PropValue[] => [
  { t: "str", v: canonicalJson(record) },
];

/** The props a node carries for `record`. */
export const creationProps = (record: CreationRecord): KbNode["props"] => ({
  [SYSTEM_IDS.creationField]: creationValue(record),
});

/** What the commit writes on the nodes `creationChangesOf` named: a field's values, or none to clear it. */
export type CreationChanges = ReadonlyMap<NodeId, PropValue[] | null>;

/** What a commit knows of the caller when it writes creation records. */
export interface CreationContext {
  /** The host-stamped acting family, or null for a person, CLI, agent, script, sync or host write. */
  readonly actor: string | null;
  /** Whether `id` is a node the seed declares (already owned by its declaration). */
  readonly seeded: (id: NodeId) => boolean;
  /** The nodes `node.putBack` puts back as the store held them. */
  readonly putBack?: ReadonlySet<NodeId>;
}

const sameValues = (a: readonly PropValue[] | undefined, b: readonly PropValue[] | undefined) =>
  canonicalJson(a ?? []) === canonicalJson(b ?? []);

const CHANGE_EXCLUDED: ReadonlySet<NodeId> = new Set([SYSTEM_IDS.creationField, ...TRASH_FIELDS]);

/** Whether `next` is a change by someone other than the creating extension that the record remembers. */
function changedByOthers(
  before: KbNode,
  next: KbNode,
  putBack: ReadonlySet<NodeId> | undefined,
): boolean {
  if (before.text !== next.text) return true;
  if (changedFields(before, next).some((field) => !CHANGE_EXCLUDED.has(field))) return true;
  const had = new Set(before.children);
  return next.children.some((child) => !had.has(child) && putBack?.has(child) !== true);
}

/**
 * What the commit of `tx` over `before` writes in the creation field:
 * - a node the commit creates while an extension acts gets `{ by: actor,
 *   changed: false }`, unless it is seeded (its declaration already owns it);
 * - any other new node gets none;
 * - a node with a record keeps its creator; the first change by someone other
 *   than the creating extension sets `changed: true`, and nothing clears it.
 */
export function creationChangesOf(
  tx: StoreTx,
  before: StoredGraph,
  { actor, seeded, putBack }: CreationContext,
): CreationChanges {
  const changes = new Map<NodeId, PropValue[] | null>();
  for (const next of tx.upserts) {
    if (putBack?.has(next.id) === true) continue;
    const previous = before.get(next.id);
    const held = next.props[SYSTEM_IDS.creationField];
    if (previous === undefined) {
      const wanted =
        actor !== null && !seeded(next.id) ? creationValue({ by: actor, changed: false }) : null;
      if (!sameValues(held, wanted ?? undefined)) changes.set(next.id, wanted);
      continue;
    }
    const prior = creationOf(previous);
    if (prior === null) continue;
    const changed =
      prior.changed || (actor !== prior.by && changedByOthers(previous, next, putBack));
    const wanted = creationValue(changed === prior.changed ? prior : { ...prior, changed: true });
    if (!sameValues(held, wanted)) changes.set(next.id, wanted);
  }
  return changes;
}

/**
 * `tx` with the creation field as the caller wrote it, for the lock gate:
 * the commit's own record and mark are not a change the caller made, so a
 * lock never refuses an ordinary write because the commit noted it.
 */
export function withCallerCreation(tx: StoreTx, before: StoredGraph, authored: StoreTx): StoreTx {
  const written = new Map(authored.upserts.map((node) => [node.id, node]));
  let changed = false;
  const upserts: KbNode[] = [];
  for (const node of tx.upserts) {
    const target = written.get(node.id) ?? before.get(node.id);
    const wanted = target?.props[SYSTEM_IDS.creationField];
    if (sameValues(node.props[SYSTEM_IDS.creationField], wanted)) {
      upserts.push(node);
      continue;
    }
    changed = true;
    const props = { ...node.props };
    if (wanted === undefined) delete props[SYSTEM_IDS.creationField];
    else props[SYSTEM_IDS.creationField] = wanted;
    upserts.push({ ...node, props });
  }
  return changed ? { upserts, deletes: tx.deletes } : tx;
}
