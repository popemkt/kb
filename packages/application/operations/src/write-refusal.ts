/**
 * The rule a person's write is held to (DESIGN.md → Data model → write
 * protection), asked of the index: the commit asks it under
 * `systemWrites: "checked"` (and the lock rule under `"forced"` too) and
 * fails `forbidden` with the refusal (`WriteRefusal`, in `@kb/model`) as
 * its details.
 */
import type { NodeIndex } from "@kb/query";
import type { RunningCall } from "@kb/contracts";
import {
  SYSTEM_IDS,
  actorKind,
  changedFields,
  extensionNameOf,
  isSysPrefixed,
  lockHolderLabel,
  lockOf,
  locksOn,
  lockTxRefusal,
  refValuesOf,
  systemTxRefusal,
  writeRefusalMessage,
  type HoldsLock,
  type KbNode,
  type NodeId,
  type StoreTx,
  type WriteRefusal,
} from "@kb/model";

/**
 * Which lock holders `actingFamily` holds: an extension holder
 * `sys.extension.<name>` is held iff the host-stamped acting family is `<name>`.
 * Never reads the public `CurrentCall`.
 */
export function holdsFor(actingFamily: string | null): HoldsLock {
  if (actingFamily === null) return () => false;
  return (holder) => extensionNameOf(holder) === actingFamily;
}

/** Lock-definition fields on a `sys.tag.lock` node that rival extensions may never tamper with. */
const LOCK_DEFINITION_FIELDS: ReadonlySet<NodeId> = new Set([
  SYSTEM_IDS.typeField,
  SYSTEM_IDS.lockHolderField,
  SYSTEM_IDS.lockKeepsField,
  SYSTEM_IDS.lockFieldsField,
  SYSTEM_IDS.lockEditField,
]);

/** Whether the commit runs inside an extension, migration, script, or reaction (not a direct surface call). */
function isAutomatedLockCaller(
  call: RunningCall | null,
  actingFamily: string | null,
  insideExt: boolean,
): boolean {
  if (actingFamily !== null || insideExt) return true;
  if (call === null) return false;
  const kind = actorKind(call.invocation.actor);
  return kind === "reaction" || kind === "script";
}

type NodeReader = (id: NodeId) => KbNode | undefined;
type OwnerReader = (id: NodeId) => NodeId | undefined;

/** Read a node's owning family node id (`sys.extension.<name>`) from the index. */
function ownerOfFrom(index: NodeIndex): OwnerReader {
  return (id) => (extensionNameOf(id) !== undefined ? id : index.related(id, ":node/owner")[0]);
}

type ControlRefusal = {
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>>;
};

function switchControlRefusal(id: NodeId, nodeOf: NodeReader): ControlRefusal {
  const by = lockHolderLabel(id, nodeOf);
  return {
    message: `${id}: only a direct call outside any extension or reaction may switch ${by}`,
    details: { rule: "switch", id, by },
  };
}

function lockNodeControlRefusal(
  id: NodeId,
  nodeOf: NodeReader,
  holds: HoldsLock,
): ControlRefusal | null {
  const lock = lockOf(id, nodeOf);
  if (lock === null || holds(lock.holder)) return null;
  const refusal: WriteRefusal = {
    rule: "kept",
    id,
    lock: lock.id,
    holder: lock.holder,
    by: lockHolderLabel(lock.holder, nodeOf),
    part: "lock",
    ...(lock.edit === null ? {} : { edit: lock.edit }),
  };
  return { message: writeRefusalMessage(refusal), details: refusal };
}

function addedLockIds(
  before: KbNode | undefined,
  next: KbNode,
  attachField: NodeId,
): readonly NodeId[] {
  const beforeIds = new Set(refValuesOf(before, attachField));
  return refValuesOf(next, attachField).filter((id) => !beforeIds.has(id));
}

interface LockControlReaders {
  readonly nodeOf: NodeReader;
  readonly afterNodeOf: NodeReader;
  readonly ownerOf: OwnerReader;
}

function sharedAttachTargetRefusal(
  next: KbNode,
  before: KbNode | undefined,
  readers: LockControlReaders,
): ControlRefusal | null {
  for (const attachField of [SYSTEM_IDS.locksTaggedField, SYSTEM_IDS.locksValuesField]) {
    for (const lockId of addedLockIds(before, next, attachField)) {
      const lock = lockOf(lockId, readers.afterNodeOf) ?? lockOf(lockId, readers.nodeOf);
      if (lock === null || readers.ownerOf(next.id) === lock.holder) continue;
      const by = lockHolderLabel(lock.holder, readers.afterNodeOf);
      return {
        message: `${next.id}: ${by} may attach ${attachField} only to nodes it owns`,
        details: {
          rule: "lock_target",
          id: next.id,
          lock: lock.id,
          holder: lock.holder,
          by,
          field: attachField,
        },
      };
    }
  }
  return null;
}

function nodeAttachTargetRefusal(
  next: KbNode,
  before: KbNode | undefined,
  readers: LockControlReaders,
  holds: HoldsLock,
): ControlRefusal | null {
  for (const lockId of addedLockIds(before, next, SYSTEM_IDS.locksField)) {
    const lock = lockOf(lockId, readers.afterNodeOf) ?? lockOf(lockId, readers.nodeOf);
    if (lock === null) continue;
    if (isSysPrefixed(next.id) && readers.ownerOf(next.id) !== lock.holder) {
      const by = lockHolderLabel(lock.holder, readers.afterNodeOf);
      return {
        message: `${next.id}: ${by} may not attach a lock to a system node it does not own`,
        details: {
          rule: "lock_target",
          id: next.id,
          lock: lock.id,
          holder: lock.holder,
          by,
          field: SYSTEM_IDS.locksField,
        },
      };
    }
    const other = locksOn(before, readers.nodeOf).find(
      (existing) => existing.holder !== lock.holder && !holds(existing.holder),
    );
    if (other !== undefined) {
      const refusal: WriteRefusal = {
        rule: "kept",
        id: next.id,
        lock: other.id,
        holder: other.holder,
        by: lockHolderLabel(other.holder, readers.nodeOf),
        part: "lock",
        field: SYSTEM_IDS.locksField,
        ...(other.edit === null ? {} : { edit: other.edit }),
      };
      return { message: writeRefusalMessage(refusal), details: refusal };
    }
  }
  return null;
}

function lockTargetRefusal(
  next: KbNode,
  before: KbNode | undefined,
  readers: LockControlReaders,
  holds: HoldsLock,
): ControlRefusal | null {
  return (
    sharedAttachTargetRefusal(next, before, readers) ??
    nodeAttachTargetRefusal(next, before, readers, holds)
  );
}

/**
 * Protect lock controls and attachment targets from automated writers
 * (extensions, reactions, and migrations — even under `force`):
 * - Toggling `sys.f.extension.enabled` (or deleting an extension node) releases
 *   that family's locks and must be a direct surface call.
 * - Deleting or altering another holder's lock node (`sys.tag.lock`) is refused.
 * - Attaching `sys.f.locks.tagged` / `sys.f.locks.values` is allowed only on
 *   nodes owned by the lock's holder; `sys.f.locks` cannot target a system node
 *   owned by another family or a node already locked by another holder.
 */
function lockControlTxRefusal(
  tx: StoreTx,
  nodeOf: NodeReader,
  ownerOf: OwnerReader,
  holds: HoldsLock,
): ControlRefusal | null {
  for (const id of tx.deletes) {
    if (extensionNameOf(id) !== undefined) return switchControlRefusal(id, nodeOf);
    const lockRefused = lockNodeControlRefusal(id, nodeOf, holds);
    if (lockRefused !== null) return lockRefused;
  }

  const upsertsById = new Map(tx.upserts.map((node) => [node.id, node] as const));
  const afterNodeOf: NodeReader = (id) => upsertsById.get(id) ?? nodeOf(id);

  for (const next of tx.upserts) {
    const before = nodeOf(next.id);
    if (extensionNameOf(next.id) !== undefined) {
      const touched =
        before === undefined
          ? SYSTEM_IDS.extensionEnabledField in next.props
          : changedFields(before, next).includes(SYSTEM_IDS.extensionEnabledField);
      if (touched) return switchControlRefusal(next.id, nodeOf);
    }
    if (
      before !== undefined &&
      changedFields(before, next).some((field) => LOCK_DEFINITION_FIELDS.has(field))
    ) {
      const lockRefused = lockNodeControlRefusal(before.id, nodeOf, holds);
      if (lockRefused !== null) return lockRefused;
    }
    const targetRefused = lockTargetRefusal(next, before, { nodeOf, afterNodeOf, ownerOf }, holds);
    if (targetRefused !== null) return targetRefused;
  }
  return null;
}

/** Commit-time wrapper around {@link lockControlTxRefusal} using host-stamped authority. */
export function lockControlRefusal(
  tx: StoreTx,
  index: NodeIndex,
  caller: {
    readonly call: RunningCall | null;
    readonly actingFamily: string | null;
    readonly insideExt: boolean;
  },
  holds: HoldsLock,
): ControlRefusal | null {
  if (!isAutomatedLockCaller(caller.call, caller.actingFamily, caller.insideExt)) return null;
  return lockControlTxRefusal(tx, (id) => index.getNode(id), ownerOfFrom(index), holds);
}

/**
 * A person's write to a node the index serves from a source that is not the
 * store (`NodeIndex.isVirtual`: a saved query, read from its `.edn` file),
 * refused: a stored copy would shadow the file, and the two would drift. Its
 * source is where it changes.
 */
function virtualWriteRefusal(tx: StoreTx, index: NodeIndex): WriteRefusal | null {
  const id = [...tx.upserts.map((n) => n.id), ...tx.deletes].find((each) => index.isVirtual(each));
  return id === undefined ? null : { rule: "virtual", id };
}

/** Non-lock write protection: virtual nodes and `sys.*` write rules. */
export function nonLockPersonWriteRefusal(tx: StoreTx, index: NodeIndex): WriteRefusal | null {
  return virtualWriteRefusal(tx, index) ?? systemTxRefusal(tx, (id) => index.getNode(id));
}

/**
 * Why a person may not commit `tx` over `index`, or null when they may:
 * locks first (`lockTxRefusal`, with `holds`), then a virtual node's write
 * (`virtualWriteRefusal`), then a system node's (`systemTxRefusal`). Asked
 * ahead of a gesture whose later step would be refused after its earlier
 * ones landed, it is the same rule, not a second one.
 */
export function personWriteRefusal(
  tx: StoreTx,
  index: NodeIndex,
  holds: HoldsLock = () => false,
): WriteRefusal | null {
  return (
    lockTxRefusal(tx, (id) => index.getNode(id), holds) ?? nonLockPersonWriteRefusal(tx, index)
  );
}
