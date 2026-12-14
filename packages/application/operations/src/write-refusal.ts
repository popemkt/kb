/**
 * The rule a person's write is held to (DESIGN.md → Data model → write
 * protection), asked of the index: the commit asks it under
 * `systemWrites: "checked"` (and the lock rule under `"forced"` too) and
 * fails `forbidden` with the refusal (`WriteRefusal`, in `@kb/model`) as
 * its details.
 */
import type { NodeIndex } from "@kb/query";
import { callChain, type RunningCall } from "@kb/contracts";
import {
  SYSTEM_IDS,
  actorKind,
  changedFields,
  extensionNameOf,
  lockHolderLabel,
  lockOf,
  lockTxRefusal,
  systemTxRefusal,
  writeRefusalMessage,
  type HoldsLock,
  type NodeId,
  type StoreTx,
  type WriteRefusal,
} from "@kb/model";

/**
 * Which lock holders `call` holds: an extension holder `sys.extension.<name>`
 * is held iff `call`'s sealed enclosing-action chain (`callChain(call)`)
 * passes through an action provided by family `<name>`. Holders of any other
 * kind are never held for now.
 */
export function holdsFor(call: RunningCall | null): HoldsLock {
  const families = new Set(
    callChain(call).flatMap((frame) => (frame.family === null ? [] : [frame.family])),
  );
  return (holder) => {
    const name = extensionNameOf(holder);
    return name !== undefined && families.has(name);
  };
}

/** Lock-definition fields on a `sys.tag.lock` node that rival extensions may never tamper with. */
const LOCK_DEFINITION_FIELDS: ReadonlySet<NodeId> = new Set([
  SYSTEM_IDS.typeField,
  SYSTEM_IDS.lockHolderField,
  SYSTEM_IDS.lockKeepsField,
  SYSTEM_IDS.lockFieldsField,
  SYSTEM_IDS.lockEditField,
]);

/** Whether `call` runs inside an extension's action chain or a reaction (not a direct surface call). */
function isAutomatedLockCaller(call: RunningCall | null): boolean {
  if (call === null) return false;
  if (actorKind(call.invocation.actor) === "reaction") return true;
  return callChain(call).some((frame) => frame.family !== null);
}

type ControlRefusal = {
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>>;
};

function switchControlRefusal(id: NodeId, nodeOf: NodeIndex["getNode"]): ControlRefusal {
  const by = lockHolderLabel(id, nodeOf);
  return {
    message: `${id}: only a direct call outside any extension or reaction may switch ${by}`,
    details: { rule: "switch", id, by },
  };
}

function lockNodeControlRefusal(
  id: NodeId,
  nodeOf: NodeIndex["getNode"],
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

/**
 * Protect lock controls from extensions and reactions (even under `force`):
 * - Toggling `sys.f.extension.enabled` (or deleting an extension node) releases
 *   that family's locks and must be a direct surface call, never an extension
 *   action (`extension.switch`, `node.update`, `node.batch`) or a reaction.
 * - Deleting or altering another holder's lock node (`sys.tag.lock`) is refused
 *   to any extension or reaction that does not hold it.
 */
export function lockControlRefusal(
  tx: StoreTx,
  index: NodeIndex,
  call: RunningCall | null,
  holds: HoldsLock,
): ControlRefusal | null {
  if (!isAutomatedLockCaller(call)) return null;
  const nodeOf = (id: string) => index.getNode(id);

  for (const id of tx.deletes) {
    if (extensionNameOf(id) !== undefined) return switchControlRefusal(id, nodeOf);
    const lockRefused = lockNodeControlRefusal(id, nodeOf, holds);
    if (lockRefused !== null) return lockRefused;
  }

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
  }
  return null;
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
  const nodeOf = (id: string) => index.getNode(id);
  return (
    lockTxRefusal(tx, nodeOf, holds) ??
    virtualWriteRefusal(tx, index) ??
    systemTxRefusal(tx, nodeOf)
  );
}
