/**
 * Commit-time write protection (DESIGN.md → Data model → write protection):
 * non-lock write rules (`nonLockPersonWriteRefusal`) run under
 * `systemWrites: "checked"`, while the single commit gate runs lock and
 * lock-control checks on every write (`"checked"`, `"forced"`, and `"system"`
 * alike) unless authorized by a named host bypass grant, failing `forbidden`
 * with the refusal (`WriteRefusal`, in `@kb/model`) as its details.
 */
import type { ExtensionDeclaration, KbContext, WriteActor, WriteCheck } from "@kb/contracts";
import type { NodeIndex } from "@kb/query";
import {
  LOCK_FIELDS,
  LOCK_PEOPLE,
  SYSTEM_IDS,
  declaredLocksOf,
  extensionNameOf,
  lockHolderLabel,
  lockReleaseOf,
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
import type { LockWriteGrant } from "./acting-family.ts";

/** Only the confirmed uninstall holds the departing family's locks. People hold none. */
export function holdsFor({ family, leaving }: WriteActor): HoldsLock {
  if (leaving !== null) return (holder) => holder === leaving;
  if (family === null) return () => false;
  return (holder) => holder !== LOCK_PEOPLE && extensionNameOf(holder) === family;
}

const lockCheck: WriteCheck = {
  decide({ before, after, change, asked, by, catalog }) {
    const kept = lockTxRefusal(change, (id) => before.get(id), holdsFor(by), before, {
      after,
      authored: asked,
      catalog,
    });
    return kept === null
      ? null
      : {
          code: "forbidden",
          rule: kept.rule,
          id: kept.id,
          message: writeRefusalMessage(kept),
          details: kept,
        };
  },
};

export const coreGraph = { name: "core", graph: { check: lockCheck } };

/** Capture the build's checks once. The deployment and the kernel cannot remove one. */
export function graphRulesOf(
  declarations: readonly Pick<ExtensionDeclaration, "name" | "graph">[],
): KbContext["rules"] {
  return Object.freeze(
    declarations.flatMap(({ name, graph }) =>
      graph ? [Object.freeze({ name, decide: graph.check.decide })] : [],
    ),
  );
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

function switchControlRefusal(id: NodeId, nodeOf: NodeReader): ControlRefusal {
  const by = lockHolderLabel(id, nodeOf);
  return {
    message: `${id}: only a person or an agent outside any extension, script or reaction may switch ${by}`,
    details: { rule: "switch", id, by },
  };
}

export function extensionHoldsLock(extId: NodeId, base: StoredGraph): boolean {
  if (!base.hasLocks) return false;
  const node = base.get(extId);
  if (declaredLocksOf(node) !== null || lockReleaseOf(node) !== null) return true;
  for (const candidate of base.holding(SYSTEM_IDS.lockField)) {
    if (placedLocksOf(candidate).some((entry) => entry.holder === extId)) return true;
  }
  return false;
}

function lockFieldRefusal(
  id: NodeId,
  field: NodeId,
  base: StoredGraph,
  holds: HoldsLock,
  part: "lock" | "delete" | "place" = "lock",
): ControlRefusal {
  const nodeOf: NodeReader = (nodeId) => base.get(nodeId);
  const before = nodeOf(id);
  const rules = before === undefined ? [] : locksOn(before, nodeOf);
  const existing = rules.find((rule) => !holds(rule.holder)) ?? rules[0];
  const onExtension =
    field === SYSTEM_IDS.extensionLocksField || field === SYSTEM_IDS.extensionLockReleaseField;
  const holder = onExtension ? id : (existing?.holder ?? SYSTEM_IDS.lockField);
  const by = lockHolderLabel(holder, nodeOf);
  const refusal: WriteRefusal = {
    rule: "kept",
    id,
    lock: existing?.target ?? field,
    holder,
    by,
    part,
    field,
    ...(existing === undefined || existing.edit === null ? {} : { edit: existing.edit }),
  };
  return { message: writeRefusalMessage(refusal), details: refusal };
}

/** A holder node stays directly under `sys.extensions` while locks or a release mark name it. */
function displacedHolder(
  before: KbNode | undefined,
  next: KbNode,
  base: StoredGraph,
): KbNode | undefined {
  if (next.id !== SYSTEM_IDS.extensionsRoot || before === undefined) return undefined;
  const kept = new Set(next.children);
  for (const id of before.children) {
    if (kept.has(id)) continue;
    const holder = base.get(id);
    if (holder !== undefined && extensionHoldsLock(id, base)) return holder;
  }
  return undefined;
}

function switchRefusal(write: JudgedWrite, nodeOf: NodeReader): ControlRefusal | null {
  for (const id of write.removes) {
    if (extensionNameOf(id) !== undefined) return switchControlRefusal(id, nodeOf);
  }
  for (const next of write.upserts) {
    if (
      extensionNameOf(next.id) !== undefined &&
      lockFieldChanged(nodeOf(next.id), next, SYSTEM_IDS.extensionEnabledField)
    ) {
      return switchControlRefusal(next.id, nodeOf);
    }
  }
  return null;
}

/** Only seed reconciliation may write all lock fields. An action has one field. */
export function lockControlRefusal(
  write: JudgedWrite,
  base: StoredGraph,
  holds: HoldsLock,
  lockWrite: LockWriteGrant | null,
  canSwitch: boolean,
): ControlRefusal | null {
  const nodeOf: NodeReader = (id) => base.get(id);
  const refused = canSwitch ? null : switchRefusal(write, nodeOf);
  if (refused) return refused;
  if (lockWrite === "all") return null;
  const uninstall = typeof lockWrite === "object" ? lockWrite : null;
  const leaving = uninstall?.removes.has(uninstall.holder) === true ? uninstall.holder : undefined;

  for (const id of write.removes) {
    if (id !== leaving && extensionNameOf(id) !== undefined && extensionHoldsLock(id, base)) {
      return lockFieldRefusal(id, SYSTEM_IDS.extensionLocksField, base, holds, "delete");
    }
  }

  function releases(next: KbNode, field: NodeId) {
    return (
      next.id === uninstall?.holder &&
      field === SYSTEM_IDS.extensionLockReleaseField &&
      !next.props[field]
    );
  }
  for (const next of write.upserts) {
    const before = nodeOf(next.id);
    const moved = displacedHolder(before, next, base);
    if (moved !== undefined && moved.id !== leaving)
      return lockFieldRefusal(moved.id, SYSTEM_IDS.extensionLocksField, base, holds, "place");
    for (const field of LOCK_FIELDS) {
      if (releases(next, field)) continue;
      if (field !== lockWrite && lockFieldChanged(before, next, field))
        return lockFieldRefusal(next.id, field, base, holds);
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
function keptTxRefusal(
  write: JudgedWrite,
  nodeOf: NodeReader,
  holds: HoldsLock,
  stored?: StoredGraph,
  authored?: StoreTx,
): WriteRefusal | null {
  const locked = lockTxRefusal(
    write,
    nodeOf,
    holds,
    stored,
    authored === undefined ? undefined : { authored },
  );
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
