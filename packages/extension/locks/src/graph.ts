import {
  isKbOrigin,
  type CatalogRow,
  type WriteActor,
  type WriteCheck,
  type GraphPart,
  type OpenStep,
  type HeldData,
  lockDeclarationIssue,
  type LockDeclaration,
} from "@kb/contracts";
import { LOCK_FIELDS, LOCK_IDS } from "./ids.ts";
import {
  LOCK_PEOPLE,
  declaredLocksOf,
  lockReleaseOf,
  placedLocksOf,
  encodeLockDeclaration,
  lockRecordsOf,
  joinDeclarations,
} from "./lock-record.ts";
import {
  SYSTEM_IDS,
  extensionNameOf,
  fieldChanged,
  unreadableLockMessage,
  domainError,
  type JudgedWrite,
  type KbNode,
  type NodeId,
  type StoredGraph,
  type LockRefusal,
} from "@kb/model";
import {
  lockHolderLabel,
  locksOn,
  lockTxRefusal,
  lockGestureRefusal,
  holderLockCoverage,
  type HoldsLock,
} from "./lock.ts";
import { lockMerge } from "./lock-merge.ts";
import { lockMessage } from "./message.ts";
import { convertLegacyLocks, legacyLockCollision } from "./lock-legacy.ts";
type NodeReader = (id: NodeId) => KbNode | undefined;
/** Only the confirmed uninstall holds the departing family's locks. People hold none. */
function holdsFor({ family, leaving }: WriteActor): HoldsLock {
  if (leaving !== null) return (holder) => holder === leaving;
  if (family === null) return () => false;
  return (holder) => holder !== LOCK_PEOPLE && extensionNameOf(holder) === family;
}

export function extensionHoldsLock(extId: NodeId, base: StoredGraph): boolean {
  const node = base.get(extId);
  if (declaredLocksOf(node) !== null || lockReleaseOf(node) !== null) return true;
  for (const candidate of base.holding(LOCK_IDS.lockField)) {
    if (placedLocksOf(candidate).some((entry) => entry.holder === extId)) return true;
  }
  return false;
}

/** Missing code is never an empty manifest. A readable manifest without locks is. */
export function manifestOf(row: CatalogRow | undefined): LockDeclaration | undefined {
  if (!row || row.shadowed !== undefined) return undefined;
  if (row.manifest || isKbOrigin(row.origin) || row.digest !== undefined)
    return row.manifest?.locks ?? {};
  return undefined;
}

const lockCheck: WriteCheck = {
  kind: "permission",
  gesture: lockGestureRefusal,
  decide({ before, after, change, asked, by, catalog }) {
    const holds = holdsFor(by);
    const kept =
      lockControlRefusal(change, before, holds, by) ??
      lockTxRefusal(change, (id) => before.get(id), holds, before, {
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
          message: lockMessage(kept),
          details: kept,
        };
  },
};

function lockFieldRefusal(
  id: NodeId,
  field: NodeId,
  base: StoredGraph,
  holds: HoldsLock,
  part: "lock" | "delete" | "place" = "lock",
): LockRefusal {
  const nodeOf: NodeReader = (nodeId) => base.get(nodeId);
  const before = nodeOf(id);
  const rules = before === undefined ? [] : locksOn(before, nodeOf);
  const existing = rules.find((rule) => !holds(rule.holder)) ?? rules[0];
  const onExtension =
    field === LOCK_IDS.extensionLocksField || field === LOCK_IDS.extensionLockReleaseField;
  const holder = onExtension ? id : (existing?.holder ?? LOCK_IDS.lockField);
  const by = lockHolderLabel(holder, nodeOf);
  const refusal: LockRefusal = {
    rule: "kept",
    id,
    lock: existing?.target ?? field,
    holder,
    by,
    part,
    field,
    ...(existing === undefined || existing.edit === null ? {} : { edit: existing.edit }),
  };
  return refusal;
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

/** Only seed reconciliation may write all lock fields. An action has one field. */
function lockControlRefusal(
  write: JudgedWrite,
  base: StoredGraph,
  holds: HoldsLock,
  by: WriteActor,
): LockRefusal | null {
  const nodeOf = (id: NodeId) => base.get(id);
  const holder = by.leaving;
  const leaving = holder !== null && write.removes.includes(holder) ? holder : undefined;
  for (const id of write.removes) {
    if (id !== leaving && extensionNameOf(id) !== undefined && extensionHoldsLock(id, base)) {
      return lockFieldRefusal(id, LOCK_IDS.extensionLocksField, base, holds, "delete");
    }
  }

  function mayChange(field: NodeId) {
    if (by.via !== "locks") return false;
    if (field === LOCK_IDS.lockField)
      return (
        (by.family !== null || by.person === "direct") &&
        (by.action === "node.lock" || by.action === "node.unlock")
      );
    if (by.person !== "direct") return false;
    return (
      by.action === "lock.release" ||
      (by.action === "lock.adopt" && field === LOCK_IDS.extensionLockReleaseField)
    );
  }
  function releases(next: KbNode, field: NodeId) {
    return next.id === holder && field === LOCK_IDS.extensionLockReleaseField && !next.props[field];
  }
  for (const next of write.upserts) {
    const before = nodeOf(next.id);
    const moved = displacedHolder(before, next, base);
    if (moved !== undefined && moved.id !== leaving)
      return lockFieldRefusal(moved.id, LOCK_IDS.extensionLocksField, base, holds, "place");
    for (const field of LOCK_FIELDS) {
      if (releases(next, field)) continue;
      if (!mayChange(field) && fieldChanged(before, next, field))
        return lockFieldRefusal(next.id, field, base, holds);
    }
  }
  return null;
}
/** This is the additive open path. A release requires a deliberate action. */
function withDeclaredLocks(node: KbNode, declaration: LockDeclaration, warnings: string[]): KbNode {
  const field = LOCK_IDS.extensionLocksField;
  const existing = declaredLocksOf(node);
  if (existing === null && (node.props[field]?.length ?? 0) > 0) return node;
  const requested = joinDeclarations(null, declaration);
  const merged = joinDeclarations(existing, requested, (msg) =>
    warnings.push(`${node.id}: ${msg}`),
  );
  const text = encodeLockDeclaration(merged);
  if (text === "{}" || (existing !== null && encodeLockDeclaration(existing) === text)) return node;
  return { ...node, props: { ...node.props, [field]: [{ t: "str", v: text }] } };
}

const onOpen: OpenStep = {
  readOnly: legacyLockCollision,
  beforeSeed(nodes, at) {
    const warnings: string[] = [];
    for (const node of nodes) {
      const records = lockRecordsOf(node);
      if (records.newer) warnings.push(unreadableLockMessage(node.id));
      else if (records.unreadable)
        return domainError("invalid_input", unreadableLockMessage(node.id), { id: node.id });
    }
    const converted = convertLegacyLocks(nodes, at);
    return { nodes: converted.nodes, warnings: [...warnings, ...converted.warnings] };
  },
  afterSeed(seeded, manifests, owners) {
    const warnings: string[] = [];
    const names = seeded.flatMap(({ id }) => extensionNameOf(id) ?? []);

    const withDeclarations = seeded.map((node) => {
      const family = extensionNameOf(node.id);
      if (family === undefined) return node;
      const declaration = manifests.get(family)?.locks ?? {};
      const issue = lockDeclarationIssue(family, declaration, names, owners);
      if (issue !== null) warnings.push(issue);
      return withDeclaredLocks(node, issue === null ? declaration : {}, warnings);
    });
    return { nodes: withDeclarations, warnings };
  },
};

function retainedLocks(holder: string, stored: StoredGraph, manifest?: LockDeclaration) {
  if (manifest === undefined || lockReleaseOf(stored.get(holder))) return undefined;
  const dropped = holderLockCoverage(holder, stored, manifest);
  return dropped.any ? dropped.counts : undefined;
}

const held: HeldData = {
  holderFields: [LOCK_IDS.extensionLocksField, LOCK_IDS.extensionLockReleaseField],
  on(node, nodeOf) {
    const locks = locksOn(node, nodeOf);
    return locks.length
      ? locks.map((rule) => ({
          holder: rule.holder,
          by: lockHolderLabel(rule.holder, nodeOf),
          parts: rule.parts,
          ...(rule.fields.length === 0 ? {} : { fields: rule.fields }),
          ...(rule.edit === null ? {} : { edit: rule.edit }),
          source: rule.source,
          target: rule.target,
        }))
      : undefined;
  },
  of(holder, stored, row) {
    const release = lockReleaseOf(stored.get(holder));
    const all = holderLockCoverage(holder, stored);
    const { tags, fields } = all.counts;
    return {
      nodes: all.nodes.map((n) => n.id),
      targets: [...tags, ...fields],
      active: !release,
      state(remaining) {
        if (release) return { releasedAt: release.at };
        if (!all.any || remaining === false) return undefined;
        const here = (id: string) => stored.has(id);
        if (remaining)
          return {
            protected: { ...all.counts, tags: tags.filter(here), fields: fields.filter(here) },
          };
        return { protected: all.counts, retained: retainedLocks(holder, stored, manifestOf(row)) };
      },
    };
  },
  retained(holder, stored, manifest) {
    return retainedLocks(holder, stored, manifest?.locks ?? {});
  },
  blocks(id, holder, stored) {
    const nodeOf = (key: string) => stored.get(key);
    const foreign = (key: string) =>
      locksOn(nodeOf(key), nodeOf).filter((r) => r.holder !== holder);
    const rules = foreign(id);
    const parent = stored.parentOf(id);
    return {
      remove: rules.length
        ? { code: "foreign_lock", reason: "another holder's lock" }
        : parent !== undefined && foreign(parent).some((r) => r.parts.includes("children"))
          ? { code: "locked_children", reason: "locked child list" }
          : undefined,
      lift: rules.some((r) => r.parts.includes("node"))
        ? { code: "contains_locked", reason: "contains a locked child" }
        : undefined,
    };
  },
  needs: (node) => placedLocksOf(node).flatMap((entry) => entry.fields),
  leave(node) {
    if (!lockReleaseOf(node)) return node;
    const props = { ...node.props };
    delete props[LOCK_IDS.extensionLockReleaseField];
    return { ...node, props };
  },
};
export const lockGraph: GraphPart = { check: lockCheck, onOpen, fields: lockMerge, held };
