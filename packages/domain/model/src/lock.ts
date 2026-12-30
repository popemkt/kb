/**
 * Locks (DESIGN.md → Data model → Locks; AGENTS.md → Data-plane freedom).
 *
 * A lock is an ordinary node of `sys.tag.lock` with four fields:
 * - `sys.f.lock.holder` (ref, one): who holds it — today an extension's node
 *   `sys.extension.<name>`, leaving room for a person or a role later.
 * - `sys.f.lock.keeps` (refs, many): which aspects it keeps, from
 *   {@link LOCK_KEEPS}:
 *   - `node`: text, tags (`sys.f.type`), own `order`, deletion, and place
 *     among siblings (`movedIn`).
 *   - `children`: the node's children list may not change at all. Leaving it
 *     out allows adding or editing children that no lock keeps under a locked
 *     node.
 *   - `fields`: the set of fields the node carries (keys with values ∪
 *     `templateFieldsOf(tags)`). Filling or clearing a templated slot is not
 *     a change.
 *   - `values`: the values of the covered fields (`sys.f.lock.fields`; absent
 *     means every field).
 * - `sys.f.lock.fields` (refs, many): scopes `values` to these fields; empty
 *   means every field.
 * - `sys.f.lock.edit` (text, one): the holder's action id a surface invokes
 *   with `{ id }` for an edit gesture on a locked row.
 *
 * A lock applies through three attachment fields:
 * - `sys.f.locks` on any node: applies to that node.
 * - `sys.f.locks.tagged` on a tag node: applies to every node of that tag
 *   (through `tagChains(nodeOf).kindsOf`, so extending tags inherit it).
 * - `sys.f.locks.values` on a field node: keeps that field's values on every
 *   node when the lock keeps `values`.
 *
 * Attaching or detaching a lock in any of those three fields is itself
 * holder-only, and every aspect ignores `updatedAt`, `sys.f.type` (which
 * belongs to `node`), and the three attachment fields.
 *
 * Switching the holding extension off (`sys.f.extension.enabled = false` on
 * its node) releases its locks so the owner can always reach their data by a
 * deliberate, visible step, and switching it back on re-engages them.
 */
import {
  SYSTEM_IDS,
  extensionNameOf,
  isExtensionNodeId,
  type KbNode,
  type NodeId,
} from "./model.ts";
import { movedIn, sameIds } from "./kept-order.ts";
import { firstBool, firstRef, firstStr } from "./node-config.ts";
import { refValuesOf, typeRefsOf, type NodeLike } from "./node-like.ts";
import { compareRootOrder, rankOf } from "./order.ts";
import type { StoredGraph } from "./store-state.ts";
import type { NodeOf } from "./system-write.ts";
import { tagChains, templateFieldsOf } from "./tag-kinds.ts";
import { TRASH_FIELDS } from "./trash.ts";
import type { JudgedWrite } from "./trash-write.ts";
import { changedFields } from "./tx.ts";
import { TxOver } from "./tx-over.ts";
import type { LockRefusal, LockRefusalPart } from "./write-refusal.ts";

/** Every aspect a lock may keep, in canonical order. */
export const LOCK_KEEPS = ["node", "children", "fields", "values"] as const;
export type LockAspect = (typeof LOCK_KEEPS)[number];

/** The option node id under `sys.f.lock.keeps` for each aspect. */
export const LOCK_KEEPS_OPTION_IDS: Readonly<Record<LockAspect, NodeId>> = {
  node: SYSTEM_IDS.lockKeepsNode,
  children: SYSTEM_IDS.lockKeepsChildren,
  fields: SYSTEM_IDS.lockKeepsFields,
  values: SYSTEM_IDS.lockKeepsValues,
};

const LOCK_ASPECT_BY_OPTION = new Map<NodeId, LockAspect>(
  LOCK_KEEPS.map((aspect) => [LOCK_KEEPS_OPTION_IDS[aspect], aspect] as const),
);

/** The three fields that attach a lock to a node, a tag, or a field. */
const LOCK_ATTACHMENT_FIELDS: readonly NodeId[] = [
  SYSTEM_IDS.locksField,
  SYSTEM_IDS.locksTaggedField,
  SYSTEM_IDS.locksValuesField,
];

/** Fields every aspect ignores as field/value changes (`type` belongs to `node`; attachments are checked on their own). */
const IGNORED_LOCK_FIELDS: ReadonlySet<NodeId> = new Set([
  SYSTEM_IDS.typeField,
  ...LOCK_ATTACHMENT_FIELDS,
]);

/** A lock declared by an extension family (`ExtensionDeclaration.locks`). */
export interface LockDeclaration {
  readonly keeps: readonly LockAspect[];
  /** Which fields' values `values` keeps; absent means every field. */
  readonly fields?: readonly NodeId[];
  /** This family's own tags whose nodes this lock keeps (`sys.f.locks.tagged`). */
  readonly tags?: readonly NodeId[];
  /** This family's own fields whose values this lock keeps on every node (`sys.f.locks.values`). */
  readonly values?: readonly NodeId[];
  /** Local action id in this family (`ext.<family>.<edit>`) invoked with `{ id }` on edit gestures. */
  readonly edit?: string;
}

/** A resolved lock node read from the graph. */
export interface Lock {
  readonly id: NodeId;
  readonly holder: NodeId;
  readonly keeps: readonly LockAspect[];
  /** Empty means every field when `values` is kept; otherwise only these field ids. */
  readonly fields: readonly NodeId[];
  /** The holder's action id a surface invokes with `{ id }`, or null. */
  readonly edit: string | null;
}

/** Whether a caller holds the lock held by `holder`. */
export type HoldsLock = (holder: NodeId) => boolean;

/** A node reader that carries text too, so refusals can label the holder. */
type LockNodeOf = (id: NodeId) => Pick<NodeLike, "text" | "props"> | undefined;

/** The frozen system id of the lock `name` declared by `family`. */
export function lockNodeId(family: string, name: string): NodeId {
  return `sys.lock.${family}.${name}`;
}

/**
 * Whether `holder`'s locks are active: an extension node explicitly switched
 * off (`sys.f.extension.enabled = false`) releases its locks until switched
 * back on. Holders of other kinds are always active.
 */
function isLockHolderActive(holder: NodeId, nodeOf: NodeOf): boolean {
  if (!isExtensionNodeId(holder)) return true;
  const props = nodeOf(holder)?.props;
  return props === undefined || firstBool(SYSTEM_IDS.extensionEnabledField)(props) !== false;
}

/** Read the lock described by node `id`, or null when `id` is absent or names no holder. */
export function lockOf(id: NodeId, nodeOf: NodeOf): Lock | null {
  const node = nodeOf(id);
  if (node === undefined) return null;
  const holder = firstRef(SYSTEM_IDS.lockHolderField)(node.props);
  if (holder === undefined) return null;
  const keeps: LockAspect[] = [];
  for (const optionId of refValuesOf(node, SYSTEM_IDS.lockKeepsField)) {
    const aspect = LOCK_ASPECT_BY_OPTION.get(optionId);
    if (aspect !== undefined && !keeps.includes(aspect)) keeps.push(aspect);
  }
  return {
    id,
    holder,
    keeps,
    fields: refValuesOf(node, SYSTEM_IDS.lockFieldsField),
    edit: firstStr(SYSTEM_IDS.lockEditField)(node.props) ?? null,
  };
}

/** Deduplicate lock ids and resolve the active ones in order. */
function resolveActiveLocks(ids: Iterable<NodeId>, nodeOf: NodeOf): Lock[] {
  const seen = new Set<NodeId>();
  const locks: Lock[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const lock = lockOf(id, nodeOf);
    if (lock !== null && isLockHolderActive(lock.holder, nodeOf)) locks.push(lock);
  }
  return locks;
}

/**
 * Every active lock that applies to `node`: its own `sys.f.locks` first, then
 * `sys.f.locks.tagged` from every tag kind it is (`tagChains(nodeOf).kindsOf`).
 */
export function locksOn(
  node: Pick<NodeLike, "props"> | undefined,
  nodeOf: NodeOf,
  chains: ReturnType<typeof tagChains> = tagChains(nodeOf),
): Lock[] {
  if (node === undefined) return [];
  const ids = [...refValuesOf(node, SYSTEM_IDS.locksField)];
  for (const kind of chains.kindsOf(node)) {
    ids.push(...refValuesOf(nodeOf(kind), SYSTEM_IDS.locksTaggedField));
  }
  return resolveActiveLocks(ids, nodeOf);
}

/**
 * Every active lock attached to field `fieldId` via `sys.f.locks.values`
 * that keeps values (applies to that field's values on every node).
 */
export function valueLocksOf(fieldId: NodeId, nodeOf: NodeOf): Lock[] {
  return resolveActiveLocks(
    refValuesOf(nodeOf(fieldId), SYSTEM_IDS.locksValuesField),
    nodeOf,
  ).filter((lock) => lock.keeps.includes("values"));
}

/**
 * The first active lock on `node` that keeps `aspect` and is not held by
 * `holds` (defaults to a person, who holds no lock), or null.
 */
export function nodeLockOf(
  node: Pick<NodeLike, "props"> | undefined,
  nodeOf: NodeOf,
  aspect: LockAspect,
  holds: HoldsLock = () => false,
): Lock | null {
  return (
    locksOn(node, nodeOf).find((lock) => lock.keeps.includes(aspect) && !holds(lock.holder)) ?? null
  );
}

/**
 * The first active lock that keeps `fieldId`'s values on `node` and is not
 * held by `holds`, or null: checks node/tag value locks first, then field-level
 * `sys.f.locks.values` locks.
 */
export function fieldValueLockOf(
  node: Pick<NodeLike, "props"> | undefined,
  fieldId: NodeId,
  nodeOf: NodeOf,
  holds: HoldsLock = () => false,
): Lock | null {
  if (IGNORED_LOCK_FIELDS.has(fieldId)) return null;
  const onNode = locksOn(node, nodeOf).find(
    (lock) =>
      lock.keeps.includes("values") &&
      (lock.fields.length === 0 || lock.fields.includes(fieldId)) &&
      !holds(lock.holder),
  );
  if (onNode !== undefined) return onNode;
  return valueLocksOf(fieldId, nodeOf).find((lock) => !holds(lock.holder)) ?? null;
}

/** Human-readable label of a lock's holder, from the graph. */
export function lockHolderLabel(holder: NodeId, nodeOf: LockNodeOf): string {
  const text = nodeOf(holder)?.text.trim();
  if (text !== undefined && text !== "") return text;
  return extensionNameOf(holder) ?? holder;
}

function refusalFor(
  id: NodeId,
  lock: Lock,
  part: LockRefusalPart,
  nodeOf: LockNodeOf,
  field?: NodeId,
): LockRefusal {
  return {
    rule: "kept",
    id,
    lock: lock.id,
    holder: lock.holder,
    by: lockHolderLabel(lock.holder, nodeOf),
    part,
    ...(field === undefined ? {} : { field }),
    ...(lock.edit === null ? {} : { edit: lock.edit }),
  };
}

function sameProps(
  a: KbNode["props"][string] | undefined,
  b: KbNode["props"][string] | undefined,
): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

/** The set of fields `node` carries: non-empty prop keys ∪ template fields of its tags, minus ignored lock/type fields. */
function carriedFieldsOf(node: Pick<NodeLike, "props">, nodeOf: NodeOf): Set<NodeId> {
  const fields = new Set<NodeId>();
  for (const [field, values] of Object.entries(node.props)) {
    if (!IGNORED_LOCK_FIELDS.has(field) && values.length > 0) fields.add(field);
  }
  for (const field of templateFieldsOf(typeRefsOf(node), nodeOf)) {
    if (!IGNORED_LOCK_FIELDS.has(field)) fields.add(field);
  }
  return fields;
}

/** First field present in one of `before`/`next` but not the other, or null when the sets match. */
function changedFieldSet(before: ReadonlySet<NodeId>, next: ReadonlySet<NodeId>): NodeId | null {
  for (const field of next) if (!before.has(field)) return field;
  for (const field of before) if (!next.has(field)) return field;
  return null;
}

function lockPolicyKey(lock: Lock): string {
  return `${lock.id}\0${lock.holder}\0${lock.keeps.join(",")}\0${lock.fields.join(",")}`;
}

/** Combine two lock lists without exact-policy duplicates, preserving order. */
function unionLocks(first: readonly Lock[], second: readonly Lock[]): Lock[] {
  if (second.length === 0) return [...first];
  if (first.length === 0) return [...second];
  const seen = new Set(first.map(lockPolicyKey));
  const out = [...first];
  for (const lock of second) {
    const key = lockPolicyKey(lock);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(lock);
    }
  }
  return out;
}

type FullNodeOf = (id: NodeId) => KbNode | undefined;

/** Both sides of a transaction: the stored graph before it and the prospective graph after it. */
interface GraphDelta {
  readonly nodeOf: FullNodeOf;
  readonly afterNodeOf: FullNodeOf;
  readonly beforeChains: ReturnType<typeof tagChains>;
  readonly afterChains: ReturnType<typeof tagChains>;
  readonly schemaUnchanged: boolean;
  readonly beforeLocksCache: Map<NodeId, Lock[]>;
  readonly afterLocksCache: Map<NodeId, Lock[]>;
  readonly beforeValueLocksCache: Map<NodeId, Lock[]>;
  readonly afterValueLocksCache: Map<NodeId, Lock[]>;
  readonly stored: StoredGraph | undefined;
  readonly tx: { readonly upserts: readonly KbNode[]; readonly deletes: readonly NodeId[] };
  readonly authoredUpserts: ReadonlyMap<NodeId, KbNode> | undefined;
  afterGraph?: TxOver;
  beforeRootIds?: readonly NodeId[];
  afterRootIds?: readonly NodeId[];
}

const LOCK_SCHEMA_FIELDS: ReadonlySet<NodeId> = new Set([
  SYSTEM_IDS.extendsField,
  SYSTEM_IDS.fieldsField,
  SYSTEM_IDS.locksTaggedField,
  SYSTEM_IDS.locksValuesField,
  SYSTEM_IDS.extensionEnabledField,
  SYSTEM_IDS.lockHolderField,
  SYSTEM_IDS.lockKeepsField,
  SYSTEM_IDS.lockFieldsField,
  SYSTEM_IDS.lockEditField,
]);

function touchesLockSchema(
  tx: { readonly upserts: readonly KbNode[]; readonly deletes: readonly NodeId[] },
  nodeOf: FullNodeOf,
): boolean {
  if (tx.deletes.length > 0) return true;
  for (const next of tx.upserts) {
    const before = nodeOf(next.id);
    if (before === undefined) {
      if (
        typeRefsOf(next).includes(SYSTEM_IDS.lockTag) ||
        Object.keys(next.props).some((f) => LOCK_SCHEMA_FIELDS.has(f))
      ) {
        return true;
      }
      continue;
    }
    if (before.props === next.props) continue;
    if (
      typeRefsOf(before).includes(SYSTEM_IDS.lockTag) ||
      typeRefsOf(next).includes(SYSTEM_IDS.lockTag) ||
      changedFields(before, next).some((f) => LOCK_SCHEMA_FIELDS.has(f))
    ) {
      return true;
    }
  }
  return false;
}

function memoizedNodeOf(nodeOf: FullNodeOf): FullNodeOf {
  const cache = new Map<NodeId, KbNode | undefined>();
  return (id) => {
    if (cache.has(id)) return cache.get(id);
    const found = nodeOf(id);
    cache.set(id, found);
    return found;
  };
}

function cachedBeforeLocks(node: KbNode | undefined, delta: GraphDelta): Lock[] {
  if (node === undefined) return [];
  const hit = delta.beforeLocksCache.get(node.id);
  if (hit !== undefined) return hit;
  const computed = locksOn(node, delta.nodeOf, delta.beforeChains);
  delta.beforeLocksCache.set(node.id, computed);
  return computed;
}

function cachedAfterLocks(
  before: KbNode | undefined,
  next: KbNode | undefined,
  delta: GraphDelta,
): Lock[] {
  if (next === undefined) return [];
  const hit = delta.afterLocksCache.get(next.id);
  if (hit !== undefined) return hit;
  if (
    delta.schemaUnchanged &&
    before !== undefined &&
    sameProps(before.props[SYSTEM_IDS.locksField], next.props[SYSTEM_IDS.locksField]) &&
    sameProps(before.props[SYSTEM_IDS.typeField], next.props[SYSTEM_IDS.typeField])
  ) {
    const reused = cachedBeforeLocks(before, delta);
    delta.afterLocksCache.set(next.id, reused);
    return reused;
  }
  const computed = locksOn(next, delta.afterNodeOf, delta.afterChains);
  delta.afterLocksCache.set(next.id, computed);
  return computed;
}

function cachedValueLocks(field: NodeId, delta: GraphDelta): Lock[] {
  let before = delta.beforeValueLocksCache.get(field);
  if (before === undefined) {
    before = valueLocksOf(field, delta.nodeOf);
    delta.beforeValueLocksCache.set(field, before);
  }
  if (delta.schemaUnchanged) return before;
  let after = delta.afterValueLocksCache.get(field);
  if (after === undefined) {
    after = valueLocksOf(field, delta.afterNodeOf);
    delta.afterValueLocksCache.set(field, after);
  }
  return unionLocks(before, after);
}

function afterGraphOf(delta: GraphDelta): TxOver | undefined {
  if (delta.stored === undefined) return undefined;
  if (delta.afterGraph === undefined) delta.afterGraph = new TxOver(delta.stored, delta.tx);
  return delta.afterGraph;
}

function beforeRootIdsOf(stored: StoredGraph, delta: GraphDelta): readonly NodeId[] {
  if (delta.beforeRootIds === undefined) {
    const roots = stored.roots();
    const ids: NodeId[] = [];
    for (let i = 0; i < roots.length; i++) {
      const root = roots.at(i);
      if (root !== undefined) ids.push(root.id);
    }
    delta.beforeRootIds = ids;
  }
  return delta.beforeRootIds;
}

function afterRootIdsOf(after: TxOver, delta: GraphDelta): readonly NodeId[] {
  delta.afterRootIds ??= after
    .roots()
    .toSorted(compareRootOrder)
    .map((n) => n.id);
  return delta.afterRootIds;
}

function isNodeLockedFor(id: NodeId, delta: GraphDelta, holds: HoldsLock): boolean {
  const before = delta.nodeOf(id);
  const next = delta.afterNodeOf(id);
  return unionLocks(cachedBeforeLocks(before, delta), cachedAfterLocks(before, next, delta)).some(
    (lock) => lock.keeps.includes("node") && !holds(lock.holder),
  );
}

/**
 * Whether every sibling that crossed `before` was an unlocked sibling explicitly
 * moved by the caller (while `before` itself was only rank-repaired by `rankTx`).
 */
function onlyUnlockedSiblingsCrossed(
  before: KbNode,
  beforeParent: NodeId | null,
  sides: { readonly beforeLeft: readonly NodeId[]; readonly afterLeft: readonly NodeId[] },
  delta: GraphDelta,
  holds: HoldsLock,
): boolean {
  const authored = delta.authoredUpserts;
  if (authored === undefined) return false;
  const authoredSelf = authored.get(before.id);
  if (authoredSelf !== undefined && authoredSelf.order !== before.order) return false;

  const { beforeLeft, afterLeft } = sides;
  const beforeLeftSet = new Set(beforeLeft);
  const afterLeftSet = new Set(afterLeft);
  const movedBefore = afterLeft.filter((id) => !beforeLeftSet.has(id));
  const movedAfter = beforeLeft.filter((id) => !afterLeftSet.has(id));
  const beforeRanked = rankOf(before).ranked;

  const allowedCrossing = (id: NodeId, toBefore: boolean): boolean => {
    if (isNodeLockedFor(id, delta, holds)) return false;
    const written = authored.get(id);
    if (written === undefined) return false;
    if (beforeParent !== null) return true;
    if (!rankOf(written).ranked) return false;
    if (!beforeRanked) return true;
    return toBefore
      ? (written.order ?? "") < (before.order ?? "")
      : (written.order ?? "") > (before.order ?? "");
  };

  return (
    movedBefore.every((id) => allowedCrossing(id, true)) &&
    movedAfter.every((id) => allowedCrossing(id, false))
  );
}

/**
 * Whether changing `before.order` → `next.order` moves a `node`-locked node
 * against its siblings (DECISIONS.md → Four things a lock can protect).
 * One rule covers both roots and children: compare the node's place among
 * surviving siblings before and after. An order-preserving rank repair keeps
 * that place and is allowed; moving an unlocked sibling past it is allowed
 * even when missing or tied ranks cause `rankTx` to repair the locked node's
 * rank in the same write; moving the locked node itself, or pushing it via a
 * rank tie, is refused.
 */
function orderMovedAgainstSiblings(
  before: KbNode,
  next: KbNode,
  delta: GraphDelta,
  holds: HoldsLock,
): boolean {
  const stored = delta.stored;
  const after = afterGraphOf(delta);
  if (stored === undefined || after === undefined) return true;
  if (!rankOf(next).ranked) return true;
  const beforeParent = stored.parentOf(before.id) ?? null;
  const afterParent = after.parentOf(next.id) ?? null;
  if (beforeParent !== afterParent) return true;

  const beforeIds =
    beforeParent === null
      ? beforeRootIdsOf(stored, delta)
      : (stored.get(beforeParent)?.children ?? []);
  const afterIds =
    afterParent === null ? afterRootIdsOf(after, delta) : (after.get(afterParent)?.children ?? []);
  const beforeIdx = beforeIds.indexOf(before.id);
  const afterIdx = afterIds.indexOf(next.id);
  if (beforeIdx === -1 || afterIdx === -1) return true;

  const beforeSet = new Set(beforeIds);
  const afterSet = new Set(afterIds);
  const beforeLeft = beforeIds.slice(0, beforeIdx).filter((id) => afterSet.has(id));
  const afterLeft = afterIds.slice(0, afterIdx).filter((id) => beforeSet.has(id));
  if (sameIds(beforeLeft, afterLeft)) return false;
  return !onlyUnlockedSiblingsCrossed(
    before,
    beforeParent,
    { beforeLeft, afterLeft },
    delta,
    holds,
  );
}

/** Active tag locks carried directly by `tagId` or inherited through its `sys.f.extends` ancestors. */
function tagLocksOf(tagId: NodeId, read: LockNodeOf, chains: ReturnType<typeof tagChains>): Lock[] {
  return resolveActiveLocks(
    chains
      .ancestors(tagId)
      .flatMap((ancestor) => refValuesOf(read(ancestor), SYSTEM_IDS.locksTaggedField)),
    read,
  );
}

/** Deleting a tag (including an intermediate subtag) or field node carrying active locks detaches them. */
function carrierDeleteRefusal(
  before: KbNode,
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  const inherited = tagLocksOf(before.id, delta.nodeOf, delta.beforeChains).find(
    (entry) => !holds(entry.holder),
  );
  if (inherited !== undefined) {
    return refusalFor(before.id, inherited, "lock", delta.nodeOf, SYSTEM_IDS.locksTaggedField);
  }
  const valueLock = resolveActiveLocks(
    refValuesOf(before, SYSTEM_IDS.locksValuesField),
    delta.nodeOf,
  ).find((entry) => !holds(entry.holder));
  return valueLock === undefined
    ? null
    : refusalFor(before.id, valueLock, "lock", delta.nodeOf, SYSTEM_IDS.locksValuesField);
}

/**
 * Editing a tag's inheritance (`sys.f.extends`) or template (`sys.f.fields`)
 * must not drop an inherited active lock or shrink a `fields`-locked tag's
 * effective template (adding a template slot stays allowed: additive schema).
 */
function tagChangeRefusal(
  before: KbNode | undefined,
  next: KbNode,
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  if (before === undefined) return null;
  const beforeTagLocks = tagLocksOf(before.id, delta.nodeOf, delta.beforeChains);
  const afterTagLocks = tagLocksOf(next.id, delta.afterNodeOf, delta.afterChains);
  const lost = beforeTagLocks.find(
    (entry) => !holds(entry.holder) && !afterTagLocks.some((after) => after.id === entry.id),
  );
  if (lost !== undefined)
    return refusalFor(next.id, lost, "lock", delta.nodeOf, SYSTEM_IDS.extendsField);

  const fieldsLock = unionLocks(beforeTagLocks, afterTagLocks).find(
    (entry) => entry.keeps.includes("fields") && !holds(entry.holder),
  );
  if (fieldsLock === undefined) return null;
  const afterTemplate = new Set(templateFieldsOf([next.id], delta.afterNodeOf));
  for (const field of templateFieldsOf([before.id], delta.nodeOf)) {
    if (!IGNORED_LOCK_FIELDS.has(field) && !afterTemplate.has(field)) {
      return refusalFor(next.id, fieldsLock, "fields", delta.nodeOf, field);
    }
  }
  return null;
}

/** Check whether any lock id was added to or removed from an attachment field by a non-holder. */
function attachmentRefusal(
  before: KbNode | undefined,
  next: KbNode,
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  for (const attachField of LOCK_ATTACHMENT_FIELDS) {
    const beforeIds = new Set(refValuesOf(before, attachField));
    const nextIds = new Set(refValuesOf(next, attachField));
    const touched = [
      ...[...nextIds].filter((id) => !beforeIds.has(id)),
      ...[...beforeIds].filter((id) => !nextIds.has(id)),
    ];
    for (const lockId of touched) {
      const lock = lockOf(lockId, delta.nodeOf) ?? lockOf(lockId, delta.afterNodeOf);
      const active =
        lock !== null &&
        (isLockHolderActive(lock.holder, delta.nodeOf) ||
          isLockHolderActive(lock.holder, delta.afterNodeOf));
      if (active && !holds(lock.holder)) {
        return refusalFor(next.id, lock, "lock", delta.nodeOf, attachField);
      }
    }
  }
  return null;
}

function isSubsequence(before: readonly NodeId[], next: readonly NodeId[]): boolean {
  let i = 0;
  for (const id of next) {
    if (i < before.length && before[i] === id) i += 1;
  }
  return i === before.length;
}

/** Check whether `before` → `next` violates placement for children `node`-locked before or after the write. */
function childPlacementRefusal(
  beforeChildren: readonly NodeId[],
  nextChildren: readonly NodeId[],
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  if (sameIds(beforeChildren, nextChildren)) return null;
  const lockedChild = (childId: NodeId): Lock | null => {
    const before = delta.nodeOf(childId);
    const next = delta.afterNodeOf(childId);
    const all = unionLocks(cachedBeforeLocks(before, delta), cachedAfterLocks(before, next, delta));
    return all.find((lock) => lock.keeps.includes("node") && !holds(lock.holder)) ?? null;
  };
  // Fast path: when every existing child stays in the same relative order (e.g.
  // appending a child), only newly added child ids can introduce a placement
  // violation — never scan untouched siblings.
  if (isSubsequence(beforeChildren, nextChildren)) {
    const beforeSet = new Set(beforeChildren);
    for (const id of nextChildren) {
      if (beforeSet.has(id)) continue;
      const lock = lockedChild(id);
      if (lock !== null) return refusalFor(id, lock, "place", delta.nodeOf);
    }
    return null;
  }
  const offender = movedIn(beforeChildren, nextChildren, (id) => lockedChild(id) !== null);
  if (offender === undefined) return null;
  const lock = lockedChild(offender);
  return lock === null ? null : refusalFor(offender, lock, "place", delta.nodeOf);
}

/** First unheld lock in `locks` or `valueLocksOf(field)` (before or after) that keeps `field`'s values. */
function valueRefusalFor(
  id: NodeId,
  field: NodeId,
  locks: readonly Lock[],
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  if (IGNORED_LOCK_FIELDS.has(field)) return null;
  const lock =
    locks.find(
      (entry) =>
        entry.keeps.includes("values") &&
        (entry.fields.length === 0 || entry.fields.includes(field)) &&
        !holds(entry.holder),
    ) ?? cachedValueLocks(field, delta).find((entry) => !holds(entry.holder));
  return lock === undefined ? null : refusalFor(id, lock, "value", delta.nodeOf, field);
}

/** Check lock rules for a brand-new node (`before === undefined`) against the resulting graph. */
function newNodeRefusal(
  next: KbNode,
  nextLocks: readonly Lock[],
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  const nodeLock = nextLocks.find((lock) => lock.keeps.includes("node") && !holds(lock.holder));
  if (nodeLock !== undefined) return refusalFor(next.id, nodeLock, "tags", delta.nodeOf);

  const fieldsLock = nextLocks.find((lock) => lock.keeps.includes("fields") && !holds(lock.holder));
  if (fieldsLock !== undefined) {
    const templated = new Set(templateFieldsOf(typeRefsOf(next), delta.afterNodeOf));
    const extra = changedFieldSet(templated, carriedFieldsOf(next, delta.afterNodeOf));
    if (extra !== null) return refusalFor(next.id, fieldsLock, "fields", delta.nodeOf, extra);
  }

  for (const [field, values] of Object.entries(next.props)) {
    if (values.length === 0) continue;
    const refused = valueRefusalFor(next.id, field, nextLocks, delta, holds);
    if (refused !== null) return refused;
  }
  return null;
}

/** Check `node` aspect changes (text, tags, visible sibling place) on an existing node. */
function existingNodeAspectRefusal(
  before: KbNode,
  next: KbNode,
  allLocks: readonly Lock[],
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  const nodeLock = allLocks.find((lock) => lock.keeps.includes("node") && !holds(lock.holder));
  if (nodeLock === undefined) return null;
  if (before.text !== next.text) return refusalFor(next.id, nodeLock, "text", delta.nodeOf);
  if (!sameProps(before.props[SYSTEM_IDS.typeField], next.props[SYSTEM_IDS.typeField])) {
    return refusalFor(next.id, nodeLock, "tags", delta.nodeOf);
  }
  if (before.order !== next.order && orderMovedAgainstSiblings(before, next, delta, holds)) {
    return refusalFor(next.id, nodeLock, "place", delta.nodeOf);
  }
  return null;
}

/** Check lock rules for an existing node (`before !== undefined`) across before and after graphs. */
function existingNodeRefusal(
  before: KbNode,
  next: KbNode,
  allLocks: readonly Lock[],
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  const nodeRefused = existingNodeAspectRefusal(before, next, allLocks, delta, holds);
  if (nodeRefused !== null) return nodeRefused;

  const childrenLock = allLocks.find(
    (lock) => lock.keeps.includes("children") && !holds(lock.holder),
  );
  if (childrenLock !== undefined && !sameIds(before.children, next.children)) {
    return refusalFor(next.id, childrenLock, "children", delta.nodeOf);
  }

  const fieldsLock = allLocks.find((lock) => lock.keeps.includes("fields") && !holds(lock.holder));
  if (fieldsLock !== undefined) {
    // Additive template slots added to `before`'s existing tags in this same
    // transaction are allowed schema growth, not an instance field-set edit.
    const beforeCarried = carriedFieldsOf(before, delta.nodeOf);
    for (const field of templateFieldsOf(typeRefsOf(before), delta.afterNodeOf)) {
      if (!IGNORED_LOCK_FIELDS.has(field)) beforeCarried.add(field);
    }
    const diff = changedFieldSet(beforeCarried, carriedFieldsOf(next, delta.afterNodeOf));
    if (diff !== null) return refusalFor(next.id, fieldsLock, "fields", delta.nodeOf, diff);
  }

  for (const field of changedFields(before, next)) {
    const refused = valueRefusalFor(next.id, field, allLocks, delta, holds);
    if (refused !== null) return refused;
  }
  return null;
}

/** Fields of `node` holding at least one value that locks may protect. */
function heldFieldsOf(node: Pick<NodeLike, "props">): NodeId[] {
  return Object.entries(node.props)
    .filter(([field, values]) => !IGNORED_LOCK_FIELDS.has(field) && values.length > 0)
    .map(([field]) => field);
}

/** Whether removing `before` destroys any unheld protected part, including a held value. */
function removalRefusal(before: KbNode, delta: GraphDelta, holds: HoldsLock): LockRefusal | null {
  const locks = cachedBeforeLocks(before, delta);
  const nodeLock = locks.find((entry) => entry.keeps.includes("node") && !holds(entry.holder));
  if (nodeLock !== undefined) return refusalFor(before.id, nodeLock, "delete", delta.nodeOf);
  const carrier = carrierDeleteRefusal(before, delta, holds);
  if (carrier !== null) return carrier;
  for (const [aspect, part] of [
    ["children", "children"],
    ["fields", "fields"],
  ] as const) {
    const lock = locks.find((entry) => entry.keeps.includes(aspect) && !holds(entry.holder));
    if (lock !== undefined) return refusalFor(before.id, lock, part, delta.nodeOf);
  }
  const valuesLock = locks.find((entry) => entry.keeps.includes("values") && !holds(entry.holder));
  if (valuesLock !== undefined) {
    const field = heldFieldsOf(before).find(
      (candidate) => valuesLock.fields.length === 0 || valuesLock.fields.includes(candidate),
    );
    return refusalFor(before.id, valuesLock, "value", delta.nodeOf, field);
  }
  for (const field of heldFieldsOf(before)) {
    const lock = cachedValueLocks(field, delta).find((entry) => !holds(entry.holder));
    if (lock !== undefined) return refusalFor(before.id, lock, "value", delta.nodeOf, field);
  }
  return null;
}

/**
 * `next` with its Trash provenance fields taken from what the caller wrote
 * (`authored`), or before when the caller did not write the node: the commit's
 * own additions and clearing of those fields are free, while a caller's edit
 * is judged (DECISIONS.md → Four things a lock can protect).
 */
function withCallerProvenance(
  next: KbNode,
  before: KbNode | undefined,
  authored: ReadonlyMap<NodeId, KbNode> | undefined,
): KbNode {
  if (authored === undefined) return next;
  const written = authored.get(next.id) ?? before;
  if (TRASH_FIELDS.every((field) => next.props[field] === written?.props[field])) return next;
  const props = { ...next.props };
  for (const field of TRASH_FIELDS) {
    const values = written?.props[field];
    if (values === undefined) delete props[field];
    else props[field] = values;
  }
  return { ...next, props };
}

/**
 * Why committing `write` over the graph `nodeOf` reads is refused by a lock
 * that `holds` does not hold, or null when every lock admits it.
 *
 * Evaluates both the graph before the write and the prospective graph after it
 * (including its deletes and upserts), so deleting an intermediate tag,
 * editing a tag template, or changing inheritance cannot drop or evade a lock.
 * Removals are checked first, so a refused removal names the node removed
 * rather than its parent's children list.
 */
export function lockTxRefusal(
  write: JudgedWrite,
  nodeOf: (id: NodeId) => KbNode | undefined,
  holds: HoldsLock,
  stored?: StoredGraph,
  authored?: { readonly upserts: readonly KbNode[]; readonly deletes: readonly NodeId[] },
): LockRefusal | null {
  const { upserts, removes } = write;
  const tx: { readonly upserts: readonly KbNode[]; readonly deletes: readonly NodeId[] } = {
    upserts,
    deletes: write.deletes ?? removes,
  };
  const readBefore = memoizedNodeOf(nodeOf);
  const deletedIds = new Set(tx.deletes);
  const upsertsById = new Map(upserts.map((node) => [node.id, node] as const));
  const afterNodeOf: FullNodeOf = (id) =>
    deletedIds.has(id) ? undefined : (upsertsById.get(id) ?? readBefore(id));
  const schemaUnchanged = !touchesLockSchema(tx, readBefore);
  const delta: GraphDelta = {
    nodeOf: readBefore,
    afterNodeOf,
    beforeChains: tagChains(readBefore),
    afterChains: tagChains(afterNodeOf),
    schemaUnchanged,
    beforeLocksCache: new Map(),
    afterLocksCache: new Map(),
    beforeValueLocksCache: new Map(),
    afterValueLocksCache: new Map(),
    stored,
    tx,
    authoredUpserts:
      authored === undefined
        ? undefined
        : new Map(authored.upserts.map((node) => [node.id, node] as const)),
  };

  // 1. Removals first: any unheld protected part, or held value, stops a removal.
  for (const id of removes) {
    const before = readBefore(id);
    if (before === undefined) continue;
    const refused = removalRefusal(before, delta, holds);
    if (refused !== null) return refused;
  }

  // 2. Upserts: attachment changes, tag inheritance/template changes, aspects, and placement.
  for (const next of upserts) {
    const before = readBefore(next.id);
    const judged = withCallerProvenance(next, before, delta.authoredUpserts);
    const attached = attachmentRefusal(before, judged, delta, holds);
    if (attached !== null) return attached;
    if (!schemaUnchanged) {
      const tagChanged = tagChangeRefusal(before, judged, delta, holds);
      if (tagChanged !== null) return tagChanged;
    }

    const beforeLocks = cachedBeforeLocks(before, delta);
    const nextLocks = cachedAfterLocks(before, judged, delta);
    const nodeRefused =
      before === undefined
        ? newNodeRefusal(judged, nextLocks, delta, holds)
        : existingNodeRefusal(before, judged, unionLocks(beforeLocks, nextLocks), delta, holds);
    if (nodeRefused !== null) return nodeRefused;

    const placed = childPlacementRefusal(before?.children ?? [], judged.children, delta, holds);
    if (placed !== null) return placed;
  }

  return null;
}

/** A planned UI gesture checked against the commit's lock rule ({@link lockTxRefusal}). */
type LockGesture =
  | { readonly kind: "delete"; readonly id: NodeId; readonly parentId?: NodeId | null }
  | { readonly kind: "move"; readonly id: NodeId; readonly parentId?: NodeId | null }
  | { readonly kind: "untag"; readonly id: NodeId; readonly tagId?: NodeId }
  | { readonly kind: "addTag"; readonly id: NodeId }
  | { readonly kind: "addField"; readonly id: NodeId };

const PERSON_HOLDS: HoldsLock = () => false;

function parentNodeOf(
  parentId: NodeId | null | undefined,
  nodeOf: (id: NodeId) => KbNode | undefined,
): KbNode | undefined {
  return parentId === undefined || parentId === null ? undefined : nodeOf(parentId);
}

function moveGestureRefusal(
  id: NodeId,
  parentId: NodeId | null | undefined,
  nodeOf: (id: NodeId) => KbNode | undefined,
): LockRefusal | null {
  const node = nodeOf(id);
  if (node === undefined) return null;
  const parent = parentNodeOf(parentId, nodeOf);
  if (parent !== undefined && parent.children.includes(id)) {
    return lockTxRefusal(
      { upserts: [{ ...parent, children: parent.children.filter((c) => c !== id) }], removes: [] },
      nodeOf,
      PERSON_HOLDS,
    );
  }
  const lock = nodeLockOf(node, nodeOf, "node", PERSON_HOLDS);
  return lock === null ? null : refusalFor(node.id, lock, "place", nodeOf);
}

function untagGestureRefusal(
  id: NodeId,
  tagId: NodeId | undefined,
  nodeOf: (id: NodeId) => KbNode | undefined,
): LockRefusal | null {
  const node = nodeOf(id);
  if (node === undefined) return null;
  const types = node.props[SYSTEM_IDS.typeField] ?? [];
  const kept =
    tagId === undefined ? [] : types.filter((value) => !(value.t === "ref" && value.v === tagId));
  const props = { ...node.props };
  if (kept.length === 0) delete props[SYSTEM_IDS.typeField];
  else props[SYSTEM_IDS.typeField] = kept;
  return lockTxRefusal({ upserts: [{ ...node, props }], removes: [] }, nodeOf, PERSON_HOLDS);
}

/**
 * Whether `gesture` would be refused by an active lock for a person, asked
 * through {@link lockTxRefusal} so disabled UI controls match the commit rule.
 */
export function lockGestureRefusal(
  gesture: LockGesture,
  nodeOf: (id: NodeId) => KbNode | undefined,
): LockRefusal | null {
  switch (gesture.kind) {
    case "delete": {
      const parent = parentNodeOf(gesture.parentId, nodeOf);
      const upserts =
        parent === undefined
          ? []
          : [{ ...parent, children: parent.children.filter((child) => child !== gesture.id) }];
      return lockTxRefusal({ upserts, removes: [gesture.id] }, nodeOf, PERSON_HOLDS);
    }
    case "move":
      return moveGestureRefusal(gesture.id, gesture.parentId, nodeOf);
    case "untag":
      return untagGestureRefusal(gesture.id, gesture.tagId, nodeOf);
    case "addTag": {
      const node = nodeOf(gesture.id);
      if (node === undefined) return null;
      const props = {
        ...node.props,
        [SYSTEM_IDS.typeField]: [
          ...(node.props[SYSTEM_IDS.typeField] ?? []),
          { t: "ref" as const, v: "__kb_lock_probe_tag__" },
        ],
      };
      return lockTxRefusal({ upserts: [{ ...node, props }], removes: [] }, nodeOf, PERSON_HOLDS);
    }
    case "addField": {
      const node = nodeOf(gesture.id);
      if (node === undefined) return null;
      const props = {
        ...node.props,
        __kb_lock_probe_field__: [{ t: "str" as const, v: "" }],
      };
      return lockTxRefusal({ upserts: [{ ...node, props }], removes: [] }, nodeOf, PERSON_HOLDS);
    }
    default:
      return null;
  }
}
