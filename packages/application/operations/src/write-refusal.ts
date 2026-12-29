/**
 * Commit-time write protection (DESIGN.md → Data model → write protection):
 * non-lock write rules (`nonLockPersonWriteRefusal`) run under
 * `systemWrites: "checked"`, while the single commit gate runs lock and
 * lock-control checks on every write (`"checked"`, `"forced"`, and `"system"`
 * alike) unless authorized by a named host bypass grant, failing `forbidden`
 * with the refusal (`WriteRefusal`, in `@kb/model`) as its details.
 */
import type { NodeIndex } from "@kb/query";
import {
  LOCK_PEOPLE,
  SYSTEM_IDS,
  changedFields,
  declaredLocksOf,
  extensionNameOf,
  firstBool,
  lockHolderLabel,
  locksOn,
  lockTxRefusal,
  placedLocksOf,
  systemTxRefusal,
  writeRefusalMessage,
  type HoldsLock,
  type JudgedWrite,
  type KbNode,
  type NodeId,
  type StoredGraph,
  type StoreTx,
  type WriteRefusal,
} from "@kb/model";

/**
 * Which lock holders `actingFamily` holds: an extension holder
 * `sys.extension.<name>` is held iff the host-stamped acting family is `<name>`;
 * a person's lock (`people`) is never held by content writes, so it stops the
 * person too until they unlock.
 */
export function holdsFor(actingFamily: string | null): HoldsLock {
  if (actingFamily === null) return () => false;
  return (holder) => holder !== LOCK_PEOPLE && extensionNameOf(holder) === actingFamily;
}

type NodeReader = (id: NodeId) => KbNode | undefined;

/** Whether a node's prop `field` is unchanged between `before` and `next`. */
function sameProps(
  a: KbNode["props"][string] | undefined,
  b: KbNode["props"][string] | undefined,
): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

function lockFieldChanged(before: KbNode | undefined, next: KbNode, field: NodeId): boolean {
  if (before === undefined) return (next.props[field]?.length ?? 0) > 0;
  return !sameProps(before.props[field], next.props[field]);
}

type ControlRefusal = {
  readonly message: string;
  readonly details: Readonly<Record<string, unknown>>;
};

export type LockControlCaller = "direct_or_host" | "unapproved" | "restricted";

function switchControlRefusal(
  id: NodeId,
  nodeOf: NodeReader,
  caller: "unapproved" | "restricted",
): ControlRefusal {
  const by = lockHolderLabel(id, nodeOf);
  return {
    message:
      caller === "unapproved"
        ? `${id}: a person must switch ${by} because it holds locks that switching it off would release`
        : `${id}: only a direct call outside any extension or reaction may switch ${by}`,
    details: { rule: "switch", id, by },
  };
}

function extensionHoldsLock(extId: NodeId, base: StoredGraph, nodeOf: NodeReader): boolean {
  if (!base.hasLocks) return false;
  if (declaredLocksOf(nodeOf(extId)) !== null) return true;
  for (const node of base.values()) {
    if (placedLocksOf(node).some((entry) => entry.holder === extId)) return true;
  }
  return false;
}

function lockFieldRefusal(
  id: NodeId,
  before: KbNode | undefined,
  field: NodeId,
  base: StoredGraph,
  holds: HoldsLock,
): ControlRefusal {
  const nodeOf: NodeReader = (nodeId) => base.get(nodeId);
  const rules = before === undefined ? [] : locksOn(before, nodeOf);
  const existing = rules.find((rule) => !holds(rule.holder)) ?? rules[0];
  const declaration = field === SYSTEM_IDS.extensionLocksField;
  const holder = declaration ? id : (existing?.holder ?? SYSTEM_IDS.lockField);
  const by = lockHolderLabel(holder, nodeOf);
  const refusal: WriteRefusal = {
    rule: "kept",
    id,
    lock: existing?.target ?? field,
    holder,
    by,
    part: "lock",
    field,
    ...(existing === undefined || existing.edit === null ? {} : { edit: existing.edit }),
  };
  return { message: writeRefusalMessage(refusal), details: refusal };
}

/** A declaration is indexed by membership in the extensions list. */
function displacedHolder(
  before: KbNode | undefined,
  next: KbNode,
  nodeOf: NodeReader,
): KbNode | undefined {
  if (next.id !== SYSTEM_IDS.extensionsRoot || before === undefined) return undefined;
  const kept = new Set(next.children);
  for (const id of before.children) {
    if (kept.has(id)) continue;
    const holder = nodeOf(id);
    if (declaredLocksOf(holder) !== null) return holder;
  }
  return undefined;
}

/**
 * Protect lock state and extension switches from automated writers and from
 * any write that is not the host's or kb's own lock actions:
 * - `sys.f.extension.enabled` switching/removing an extension keeps its old
 *   controls (direct allowed; unapproved agents allowed only while it holds
 *   no locks; extensions, reactions, scripts and migrations refused);
 * - `sys.f.lock` changes need a live lock action's private placed grant;
 * - `sys.f.extension.locks` changes need the host's private all grant.
 */
export function lockControlRefusal(
  write: JudgedWrite,
  index: NodeIndex,
  caller: LockControlCaller,
  holds: HoldsLock,
  options: {
    readonly base?: StoredGraph;
    readonly lockWrite?: "placed" | "all" | null;
  } = {},
): ControlRefusal | null {
  const base = options.base ?? index.stored;
  const lockWrite = options.lockWrite ?? null;
  const nodeOf: NodeReader = (id) => base.get(id);
  const switchRefusal = (id: NodeId, releasesLocks: boolean): ControlRefusal | null => {
    if (caller === "direct_or_host") return null;
    if (caller === "unapproved" && (!releasesLocks || !extensionHoldsLock(id, base, nodeOf)))
      return null;
    return switchControlRefusal(id, nodeOf, caller);
  };

  for (const id of write.removes) {
    if (extensionNameOf(id) !== undefined) {
      const refused = switchRefusal(id, true);
      if (refused !== null) return refused;
    }
    const before = nodeOf(id);
    if (declaredLocksOf(before) !== null && lockWrite !== "all") {
      return lockFieldRefusal(id, before, SYSTEM_IDS.extensionLocksField, base, holds);
    }
  }

  for (const next of write.upserts) {
    const before = nodeOf(next.id);
    if (lockWrite !== "all") {
      const moved = displacedHolder(before, next, nodeOf);
      if (moved !== undefined)
        return lockFieldRefusal(moved.id, moved, SYSTEM_IDS.extensionLocksField, base, holds);
    }
    if (extensionNameOf(next.id) !== undefined) {
      const touched =
        before === undefined
          ? SYSTEM_IDS.extensionEnabledField in next.props
          : changedFields(before, next).includes(SYSTEM_IDS.extensionEnabledField);
      if (touched) {
        const setsOff = firstBool(SYSTEM_IDS.extensionEnabledField)(next.props) === false;
        const refused = switchRefusal(next.id, setsOff);
        if (refused !== null) return refused;
      }
    }
    if (lockFieldChanged(before, next, SYSTEM_IDS.lockField) && lockWrite === null) {
      return lockFieldRefusal(next.id, before, SYSTEM_IDS.lockField, base, holds);
    }
    if (lockFieldChanged(before, next, SYSTEM_IDS.extensionLocksField) && lockWrite !== "all") {
      return lockFieldRefusal(next.id, before, SYSTEM_IDS.extensionLocksField, base, holds);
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
function virtualWriteRefusal(
  { upserts, removes }: JudgedWrite,
  index: NodeIndex,
): WriteRefusal | null {
  const id = [...upserts.map((n) => n.id), ...removes].find((each) => index.isVirtual(each));
  return id === undefined ? null : { rule: "virtual", id };
}

/** Non-lock write protection: virtual nodes and `sys.*` write rules. */
export function nonLockPersonWriteRefusal(
  write: JudgedWrite,
  index: NodeIndex,
): WriteRefusal | null {
  return virtualWriteRefusal(write, index) ?? systemTxRefusal(write, (id) => index.getNode(id));
}

/** Why a write may not remove `sys.trash`, the place a removed node goes, or null when it does not. */
export function trashRemovalRefusal(write: JudgedWrite): WriteRefusal | null {
  return write.removes.includes(SYSTEM_IDS.trash) ? { rule: "trash", id: SYSTEM_IDS.trash } : null;
}

/**
 * Why `write` is no one's to commit over the graph `nodeOf` reads, the
 * owner's force included, or null when force may: a lock `holds` does not
 * hold keeps what it changes (`lockTxRefusal`), or it removes `sys.trash`,
 * the place a removed node goes.
 */
export function keptTxRefusal(
  write: JudgedWrite,
  nodeOf: NodeReader,
  holds: HoldsLock,
  stored?: StoredGraph,
  authored?: StoreTx,
): WriteRefusal | null {
  const locked = lockTxRefusal(write, nodeOf, holds, stored, authored);
  if (locked !== null) return locked;
  return trashRemovalRefusal(write);
}

/**
 * Why a person may not commit `write` over `index`, or null when they may: what
 * no force passes first (`keptTxRefusal`, with `holds`), then a virtual node's
 * write (`virtualWriteRefusal`), then a system node's (`systemTxRefusal`). Asked
 * ahead of a gesture whose later step would be refused after its earlier
 * ones landed, it is the same rule, not a second one.
 */
export function personWriteRefusal(
  write: JudgedWrite,
  index: NodeIndex,
  holds: HoldsLock = () => false,
): WriteRefusal | null {
  return (
    keptTxRefusal(write, (id) => index.getNode(id), holds, index.stored) ??
    virtualWriteRefusal(write, index) ??
    systemTxRefusal(write, (id) => index.getNode(id))
  );
}
