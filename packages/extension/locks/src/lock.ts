/**
 * Locks (DESIGN.md → Data model → Locks; AGENTS.md → Data-plane freedom).
 *
 * Two records, both ordinary graph data read by this one evaluator:
 * - A placed lock is an entry in `sys.f.lock` on the locked node (text,
 *   many, one JSON entry per holder): `{ holder, parts, fields?, edit? }`.
 * - A declared lock is one JSON record in `sys.f.extension.locks` on the
 *   extension's own node: `{ tags: { tagId: { parts, fields?, edit? } },
 *   fields: { fieldId: { edit? } } }`. The host writes it from the
 *   extension's manifest (`<name>.manifest.json`) when a store opens; ids
 *   outside the extension's namespace are refused there.
 *
 * The four parts (`LOCK_PARTS`) and what each covers are stated once in
 * DESIGN.md; `locksOn` below answers, for a node and a graph, every active
 * lock rule that applies to it, by whom and why. Every surface (the commit
 * gate, `lockGestureRefusal`, the CLI's lock summary, the page) reads that
 * one answer; no surface keeps a second rule.
 *
 * A holder is `"people"` (a person's lock, held by people together) or an
 * extension node id (`sys.extension.<name>`). A person's lock stops the
 * person too until they release it; only the holder changes what it keeps,
 * except that any person may release a person's lock. Only a release mark
 * suspends an extension's locks, including while its code is absent.
 */
import {
  declaredLocksOf,
  lockRecordsOf,
  placedLocksOf,
  LOCK_PEOPLE,
  type PlacedLockEntry,
} from "./lock-record.ts";
import {
  LOCK_PARTS,
  type LockDeclaration,
  type LockTagDeclaration,
  type LockPart,
  type Gesture,
} from "@kb/contracts";
import {
  CREATION_FIELDS,
  SYSTEM_IDS,
  extensionNameOf,
  isExtensionNodeId,
  type KbNode,
  type NodeId,
  movedIn,
  sameIds,
  firstBool,
  refValuesOf,
  typeRefsOf,
  type NodeLike,
  compareRootOrder,
  rankOf,
  type StoredGraph,
  tagChains,
  templateFieldsOf,
  type TagChains,
  TRASH_FIELDS,
  type JudgedWrite,
  changedFields,
  nodesAfter,
  TxOver,
  type LockRefusal,
  type LockRefusalPart,
} from "@kb/model";
import { LOCK_FIELDS, LOCK_IDS } from "./ids.ts";
/** A resolved, active lock rule that applies to a node. */
export interface LockRule {
  readonly holder: string;
  readonly parts: readonly LockPart[];
  /** Which fields' values `values` covers; empty means every field. */
  readonly fields: readonly NodeId[];
  /** The holder's fully-qualified edit action, or null. */
  readonly edit: string | null;
  /** Where the rule came from, for "why" in a refusal or a surface. */
  readonly source: "placed" | "tag" | "field";
  /** The record or tag/field id that carries the rule. */
  readonly target: NodeId;
}

type LockLookup = (
  id: NodeId,
) => (Pick<NodeLike, "props"> & { readonly children?: readonly NodeId[] }) | undefined;

/** Whether a caller holds the lock held by `holder`. */
export type HoldsLock = (holder: string) => boolean;

/** A node reader that carries text too, so refusals can label the holder. */
type LockNodeOf = (id: NodeId) => Pick<NodeLike, "text" | "props"> | undefined;

/** Fields every aspect ignores as content changes. */
/** Whether `node` holds any lock metadata. */
function carriesLocks(node: KbNode): boolean {
  return LOCK_FIELDS.some((field) => (node.props[field]?.length ?? 0) > 0);
}

const IGNORED_LOCK_FIELDS: ReadonlySet<NodeId> = new Set([
  SYSTEM_IDS.typeField,
  ...LOCK_FIELDS,
  ...CREATION_FIELDS,
]);

interface LockPolicy {
  readonly records: typeof lockRecordsOf;
  unreadableHolder?: NodeId;
  readonly tag: Map<NodeId, LockRule[]>;
  readonly field: Map<NodeId, LockRule[]>;
}

function resolvedEdit(holder: NodeId, edit: string | undefined): string | null {
  if (edit === undefined || edit === "") return null;
  if (edit.startsWith("ext.")) return edit;
  const family = extensionNameOf(holder);
  return family === undefined ? edit : `ext.${family}.${edit}`;
}

function addDeclaration(policy: LockPolicy, holder: NodeId, declaration: LockDeclaration) {
  const add = (source: "tag" | "field", target: NodeId, entry: LockTagDeclaration) => {
    const rules = policy[source].get(target) ?? [];
    rules.push({
      holder,
      source,
      target,
      parts: entry.parts,
      fields: entry.fields ?? [],
      edit: resolvedEdit(holder, entry.edit),
    });
    policy[source].set(target, rules);
  };
  for (const [id, entry] of Object.entries(declaration.tags ?? {})) add("tag", id, entry);
  for (const [id, entry] of Object.entries(declaration.fields ?? {}))
    add("field", id, { ...entry, parts: ["values"], fields: [id] });
}

function lockPolicyOf(
  nodeOf: LockLookup,
  records = lockRecordsOf,
  stored?: StoredGraph,
): LockPolicy {
  const policy: LockPolicy = { tag: new Map(), field: new Map(), records };
  // An older store or merge can leave a holder outside the extensions list.
  // A broken mark there still leaves the extent of its protection unknown.
  if (stored) {
    for (const field of [LOCK_IDS.extensionLocksField, LOCK_IDS.extensionLockReleaseField])
      for (const node of stored.holding(field))
        if (isExtensionNodeId(node.id) && records(node).unreadable)
          policy.unreadableHolder ??= node.id;
  }
  for (const holder of nodeOf(SYSTEM_IDS.extensionsRoot)?.children ?? []) {
    if (!isExtensionNodeId(holder)) continue;
    const { declared, release, unreadable: invalid } = records(nodeOf(holder));
    if (invalid) policy.unreadableHolder ??= holder;
    if (declared && !release) addDeclaration(policy, holder, declared);
  }
  return policy;
}

/** What the host's extension catalog knows about a holder, when one is available. */
export interface HolderCatalogEntry {
  readonly name: string;
  readonly enabled: boolean;
  readonly shadowed?: string;
  readonly selection?: { readonly on: boolean };
}

/** Whether `holder`'s locks are active: only an explicit release mark deactivates a non-person holder. */
function isHolderActive(holder: string, nodeOf: LockLookup, policy: LockPolicy): boolean {
  if (holder === LOCK_PEOPLE) return true;
  return policy.records(nodeOf(holder)).release === null;
}

function placedRule(entry: PlacedLockEntry): LockRule {
  return {
    holder: entry.holder,
    parts: entry.parts,
    fields: entry.fields,
    edit: resolvedEdit(entry.holder, entry.edit),
    source: "placed",
    target: LOCK_IDS.lockField,
  };
}

function effectiveLocks(
  node: Pick<NodeLike, "props"> | undefined,
  nodeOf: LockLookup,
  chains: TagChains,
  policy: LockPolicy,
): LockRule[] {
  if (node === undefined) return [];
  const { entries, unreadable: invalid } = policy.records(node);
  const rules: LockRule[] = invalid ? [unreadable] : [];
  for (const entry of entries) {
    const rule = placedRule(entry);
    if (isHolderActive(rule.holder, nodeOf, policy)) rules.push(rule);
  }
  rules.push(...declaredRules(node, chains, policy));
  return rules;
}

function declaredRules(node: Pick<NodeLike, "props">, chains: TagChains, policy: LockPolicy) {
  const rules: LockRule[] = [];
  for (const kind of chains.kindsOf(node)) rules.push(...(policy.tag.get(kind) ?? []));
  if (policy.field.size > 0)
    for (const field of heldFieldsOf(node)) rules.push(...(policy.field.get(field) ?? []));
  return rules;
}

/**
 * Every active lock rule that applies to `node` in the graph `nodeOf`: its
 * placed entries, its tags' declared rules (through extending tags), and
 * declared field rules for the fields it carries values in.
 */
export function locksOn(
  node: Pick<NodeLike, "props"> | undefined,
  nodeOf: LockLookup,
  chains: TagChains = tagChains(nodeOf),
): LockRule[] {
  return effectiveLocks(node, nodeOf, chains, lockPolicyOf(nodeOf));
}

/** Human-readable label of a lock's holder, from the graph. */
export function lockHolderLabel(holder: string, nodeOf: LockNodeOf): string {
  if (holder === LOCK_PEOPLE) return LOCK_PEOPLE;
  const text = nodeOf(holder)?.text.trim();
  if (text !== undefined && text !== "") return text;
  return extensionNameOf(holder) ?? holder;
}

/**
 * The first active rule on `node` that keeps `part` and is not held by
 * `holds` (defaults to a person, who holds no lock), or null.
 */
export function nodeLockOf(
  node: Pick<NodeLike, "props"> | undefined,
  nodeOf: LockLookup,
  part: LockPart,
  holds: HoldsLock = () => false,
): LockRule | null {
  return (
    locksOn(node, nodeOf).find((rule) => rule.parts.includes(part) && !holds(rule.holder)) ?? null
  );
}

/**
 * The first active rule that keeps `fieldId`'s values on `node` and is not
 * held by `holds`: node/tag value rules first, then declared field rules.
 */
export function fieldValueLockOf(
  node: Pick<NodeLike, "props"> | undefined,
  fieldId: NodeId,
  nodeOf: LockLookup,
  holds: HoldsLock = () => false,
): LockRule | null {
  const policy = lockPolicyOf(nodeOf);
  const chains = tagChains(nodeOf);
  return valueLock(effectiveLocks(node, nodeOf, chains, policy), policy, fieldId, holds);
}

function valueLock(
  locks: readonly LockRule[],
  policy: LockPolicy,
  fieldId: string,
  holds: HoldsLock,
) {
  if (IGNORED_LOCK_FIELDS.has(fieldId)) return null;
  return (
    firstFieldLock(locks, fieldId, holds) ??
    firstFieldLock(policy.field.get(fieldId) ?? [], fieldId, holds)
  );
}

function holderStateOf(
  holder: string,
  nodeOf: LockNodeOf,
  catalog?: readonly HolderCatalogEntry[],
): LockRefusal["holderState"] {
  if (holder === LOCK_PEOPLE) return undefined;
  if (catalog !== undefined) {
    const name = extensionNameOf(holder);
    const row =
      name === undefined
        ? undefined
        : catalog.find((entry) => entry.name === name && entry.shadowed === undefined);
    if (row === undefined) return "gone";
    if (row.enabled) return undefined;
    return row.selection?.on === false ? "off" : "not_running";
  }
  const node = nodeOf(holder);
  if (node === undefined) return "gone";
  return firstBool(SYSTEM_IDS.extensionEnabledField)(node.props) === false ? "off" : undefined;
}

export function lockRefusalFor(
  id: NodeId,
  rule: LockRule,
  part: LockRefusalPart,
  nodeOf: LockNodeOf,
  options?: { readonly field?: NodeId; readonly catalog?: readonly HolderCatalogEntry[] },
): LockRefusal {
  const holderState =
    rule === unreadable ? "unreadable" : holderStateOf(rule.holder, nodeOf, options?.catalog);
  return {
    rule: "kept",
    id,
    lock: rule.target,
    holder: rule.holder,
    by: lockHolderLabel(rule.holder, nodeOf),
    part,
    ...(options?.field === undefined ? {} : { field: options.field }),
    ...(rule.edit === null ? {} : { edit: rule.edit }),
    ...(holderState === undefined ? {} : { holderState }),
  };
}

/** A narrower manifest can release only stored rules. In particular, a
 * rejected declaration must never be able to install a new rule here. */
function narrowedDeclaration(stored: LockDeclaration, manifest: LockDeclaration) {
  const tags: Record<NodeId, LockTagDeclaration> = {};
  for (const [id, rule] of Object.entries(stored.tags ?? {})) {
    const next = manifest.tags?.[id];
    if (!next) continue;
    const old = rule.fields ?? [];
    const wanted = next.fields ?? [];
    const fields =
      old.length === 0 ? wanted : wanted.length === 0 ? old : old.filter((f) => wanted.includes(f));
    const parts = rule.parts.filter(
      (part) =>
        next.parts.includes(part) &&
        (part !== "values" || !old.length || !wanted.length || fields.length > 0),
    );
    if (parts.length) tags[id] = { ...next, parts, fields: parts.includes("values") ? fields : [] };
  }
  const fields = Object.fromEntries(
    Object.entries(manifest.fields ?? {}).filter(([id]) => stored.fields?.[id]),
  );
  return { tags, fields };
}

/** Does the old rule lose any protection? On a note, only populated
 * values count. Without a note, compare the scopes themselves. */
function losesProtection(rule: LockRule, kept: LockTagDeclaration | undefined, node?: KbNode) {
  if (!kept) return node === undefined || protectedPart(node, rule) !== null;
  if (rule.parts.some((part) => part !== "values" && !kept.parts.includes(part))) return true;
  if (!rule.parts.includes("values")) return false;
  const fields = kept.fields ?? [];
  const values = kept.parts.includes("values");
  if (node === undefined)
    return (
      !values ||
      (fields.length > 0 && (!rule.fields.length || rule.fields.some((id) => !fields.includes(id))))
    );
  return heldFieldsOf(node).some(
    (id) => coversField(rule, id) && (!values || (fields.length > 0 && !fields.includes(id))),
  );
}

/** All locks of a holder (even when released), or the declaration it would
 * lose by trimming to a manifest. Both use the commit gate's rule lookup. */
export function holderLockCoverage(
  holder: NodeId,
  stored: StoredGraph,
  manifest?: LockDeclaration,
) {
  const declaration = declaredLocksOf(stored.get(holder)) ?? {};
  const kept = manifest === undefined ? undefined : narrowedDeclaration(declaration, manifest);
  const policy: LockPolicy = { tag: new Map(), field: new Map(), records: lockRecordsOf };
  addDeclaration(policy, holder, declaration);
  for (const [id, rules] of policy.tag) {
    if (!rules.some((rule) => losesProtection(rule, kept?.tags[id]))) policy.tag.delete(id);
  }
  for (const id of Object.keys(kept?.fields ?? {})) policy.field.delete(id);
  const covered = new Map<NodeId, KbNode>();
  if (!kept) {
    for (const node of stored.holding(LOCK_IDS.lockField)) {
      if (placedLocksOf(node).some((entry) => entry.holder === holder)) covered.set(node.id, node);
    }
  }
  const placed = covered.size;
  const tags = [...policy.tag.keys()].toSorted();
  const fields = [...policy.field.keys()].toSorted();
  if (tags.length || fields.length) {
    const chains = tagChains((id) => stored.get(id));
    for (const node of stored.values()) {
      if (
        declaredRules(node, chains, policy).some(
          (rule) => rule.source === "field" || losesProtection(rule, kept?.tags[rule.target], node),
        )
      )
        covered.set(node.id, node);
    }
  }
  const nodes = [...covered.values()].toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const counts = { notes: nodes.length, tags, fields, placed };
  return { nodes, counts, kept, any: tags.length + fields.length + placed > 0 };
}

function sameProps(
  a: KbNode["props"][string] | undefined,
  b: KbNode["props"][string] | undefined,
): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

/** The set of fields `node` carries: non-empty prop keys ∪ template fields of its tags, minus ignored fields. */
function carriedFieldsOf(node: Pick<NodeLike, "props">, nodeOf: LockLookup): Set<NodeId> {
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

function ruleKey(rule: LockRule): string {
  return `${rule.holder}\0${rule.source}\0${rule.target}\0${rule.parts.join(",")}\0${rule.fields.join(",")}\0${rule.edit ?? ""}`;
}

/** Combine two lock lists without exact-rule duplicates, preserving order. */
function unionRules(first: readonly LockRule[], second: readonly LockRule[]): LockRule[] {
  if (second.length === 0) return [...first];
  if (first.length === 0) return [...second];
  const seen = new Set(first.map(ruleKey));
  const out = [...first];
  for (const rule of second) {
    const key = ruleKey(rule);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(rule);
    }
  }
  return out;
}

type FullNodeOf = (id: NodeId) => KbNode | undefined;

interface LockSnapshot {
  readonly nodeOf: FullNodeOf;
  readonly beforeChains: TagChains;
  readonly beforePolicy: LockPolicy;
  readonly beforeLocksCache: Map<NodeId, LockRule[]>;
}

interface GraphDelta extends LockSnapshot {
  readonly afterNodeOf: FullNodeOf;
  readonly afterChains: TagChains;
  readonly afterPolicy: LockPolicy;

  readonly afterLocksCache: Map<NodeId, LockRule[]>;
  readonly stored: StoredGraph | undefined;
  readonly tx: { readonly upserts: readonly KbNode[]; readonly deletes: readonly NodeId[] };
  readonly authoredUpserts: ReadonlyMap<NodeId, KbNode> | undefined;
  readonly catalog: readonly HolderCatalogEntry[] | undefined;
  afterGraph?: TxOver;
  beforeRootIds?: readonly NodeId[];
  afterRootIds?: readonly NodeId[];
}

function refusalFor(
  delta: GraphDelta,
  id: NodeId,
  rule: LockRule,
  part: LockRefusalPart,
  field?: NodeId,
): LockRefusal {
  return lockRefusalFor(id, rule, part, delta.nodeOf, {
    ...(field === undefined ? {} : { field }),
    ...(delta.catalog === undefined ? {} : { catalog: delta.catalog }),
  });
}

/**
 * Whether a write changes a tag's inheritance/template or takes a field away
 * or retypes it: one reading of `before → next`, with `next` undefined on
 * removal. Additive template slots never need the graph walk; an inherited
 * declaration can be gained as well as lost even when no instance was written.
 */
function schemaImpact(delta: GraphDelta, removes: readonly NodeId[]) {
  const fields = new Set<NodeId>();
  let tags = false;
  const { field, fieldTypeField, fieldsField, extendsField } = SYSTEM_IDS;
  const inspect = (before: KbNode | undefined, next: KbNode | undefined) => {
    if (before === undefined) {
      if (refValuesOf(next, extendsField).length > 0) tags = true;
      return;
    }
    if (before.props === next?.props) return;
    if (
      (typeRefsOf(before).includes(field) && !typeRefsOf(next).includes(field)) ||
      !sameProps(before.props[fieldTypeField], next?.props[fieldTypeField])
    ) {
      fields.add(before.id);
    }
    if (
      !sameProps(before.props[extendsField], next?.props[extendsField]) ||
      refValuesOf(before, fieldsField).some((id) => !refValuesOf(next, fieldsField).includes(id))
    ) {
      tags = true;
    }
  };
  for (const id of removes) inspect(delta.nodeOf(id), undefined);
  for (const next of delta.tx.upserts) inspect(delta.nodeOf(next.id), next);
  return { tags, fields };
}

/** For one decision only. The same lock text can occur on both sides of a
 * change, in the holder policy and again when checking a sibling list. */
function snapshotForWrite(
  nodeOf: FullNodeOf,
  stored: StoredGraph | undefined,
  upserts: readonly KbNode[],
): LockSnapshot | null {
  if (
    stored !== undefined &&
    LOCK_FIELDS.every((field) => stored.holding(field).next().done === true) &&
    !upserts.some(carriesLocks)
  )
    return null;
  return readLocks(memoizedNodeOf(nodeOf), stored);
}

function readLocks(nodeOf: FullNodeOf, stored?: StoredGraph): LockSnapshot {
  const cache = new Map<string, ReturnType<typeof lockRecordsOf>>();
  const empty = lockRecordsOf(undefined);
  const records: typeof lockRecordsOf = (node) => {
    if (!node || !LOCK_FIELDS.some((field) => (node.props[field]?.length ?? 0) > 0)) return empty;
    const key = JSON.stringify(LOCK_FIELDS.map((field) => node.props[field]));
    const prior = cache.get(key);
    if (prior) return prior;
    const result = lockRecordsOf(node);
    cache.set(key, result);
    return result;
  };
  return {
    nodeOf,
    beforePolicy: lockPolicyOf(nodeOf, records, stored),
    beforeChains: tagChains(nodeOf),
    beforeLocksCache: new Map(),
  };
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

// A newer writer may have placed a lock since open. No family can claim
// the lock field itself. Keep every part, including place during rank repair.
const unreadable: LockRule = placedRule({
  holder: LOCK_IDS.lockField,
  parts: LOCK_PARTS,
  fields: [],
});

function cachedBeforeLocks(node: KbNode | undefined, delta: LockSnapshot): LockRule[] {
  if (node === undefined) return [];
  const hit = delta.beforeLocksCache.get(node.id);
  if (hit !== undefined) return hit;
  const computed = effectiveLocks(node, delta.nodeOf, delta.beforeChains, delta.beforePolicy);
  delta.beforeLocksCache.set(node.id, computed);
  return computed;
}

function cachedAfterLocks(next: KbNode | undefined, delta: GraphDelta): LockRule[] {
  if (next === undefined) return [];
  const hit = delta.afterLocksCache.get(next.id);
  if (hit !== undefined) return hit;
  const computed = effectiveLocks(next, delta.afterNodeOf, delta.afterChains, delta.afterPolicy);
  delta.afterLocksCache.set(next.id, computed);
  return computed;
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
  return unionRules(cachedBeforeLocks(before, delta), cachedAfterLocks(next, delta)).some(
    (rule) => rule.parts.includes("node") && !holds(rule.holder),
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

function carriesPlacedLock(node: Pick<KbNode, "props"> | undefined): boolean {
  return (node?.props[LOCK_IDS.lockField]?.length ?? 0) > 0;
}

function policyHasNodeLock(policy: LockPolicy, holds: HoldsLock): boolean {
  for (const rules of policy.tag.values()) {
    if (rules.some((rule) => rule.parts.includes("node") && !holds(rule.holder))) return true;
  }
  return false;
}

function placedNodePartLockOn(
  node: KbNode | undefined,
  nodeOf: LockLookup,
  policy: LockPolicy,
  holds: HoldsLock,
): LockRule | null {
  if (!carriesPlacedLock(node)) return null;
  const { entries, unreadable: invalid } = policy.records(node);
  if (invalid) return unreadable;
  for (const entry of entries) {
    if (
      entry.parts.includes("node") &&
      !holds(entry.holder) &&
      isHolderActive(entry.holder, nodeOf, policy)
    )
      return placedRule(entry);
  }
  return null;
}

function tagNodePartLockOn(
  node: KbNode | undefined,
  chains: TagChains,
  policy: LockPolicy,
  holds: HoldsLock,
): LockRule | null {
  if (node === undefined || node.props[SYSTEM_IDS.typeField] === undefined) return null;
  for (const kind of chains.kindsOf(node)) {
    for (const rule of policy.tag.get(kind) ?? []) {
      if (rule.parts.includes("node") && !holds(rule.holder)) return rule;
    }
  }
  return null;
}

/** Active unheld placed `node`-part locks in the before/after graph, or `null` without `stored`. */
function placedNodeLocksOf(delta: GraphDelta, holds: HoldsLock): Map<NodeId, LockRule> | null {
  if (delta.stored === undefined) return null;
  const locks = new Map<NodeId, LockRule>();
  const inspect = (id: NodeId) => {
    if (locks.has(id)) return;
    const rule =
      placedNodePartLockOn(delta.nodeOf(id), delta.nodeOf, delta.beforePolicy, holds) ??
      placedNodePartLockOn(delta.afterNodeOf(id), delta.afterNodeOf, delta.afterPolicy, holds);
    if (rule !== null) locks.set(id, rule);
  };
  for (const node of delta.stored.holding(LOCK_IDS.lockField)) inspect(node.id);
  for (const node of delta.tx.upserts) if (carriesPlacedLock(node)) inspect(node.id);
  return locks;
}

/** Slice away the unchanged prefix and suffix of two sibling lists. */
function changedSpan(
  before: readonly NodeId[],
  next: readonly NodeId[],
): readonly [readonly NodeId[], readonly NodeId[]] {
  let start = 0;
  const limit = Math.min(before.length, next.length);
  while (start < limit && before[start] === next[start]) start += 1;
  let beforeEnd = before.length;
  let nextEnd = next.length;
  while (beforeEnd > start && nextEnd > start && before[beforeEnd - 1] === next[nextEnd - 1]) {
    beforeEnd -= 1;
    nextEnd -= 1;
  }
  return [before.slice(start, beforeEnd), next.slice(start, nextEnd)];
}

/** When `before` → `next` (already span-trimmed) shifts one element across the rest, return that id. */
function singleMovedId(before: readonly NodeId[], next: readonly NodeId[]): NodeId | undefined {
  const len = before.length;
  if (len !== next.length || len < 2) return undefined;
  if (before[0] === next[len - 1] && before.every((id, i) => i === 0 || id === next[i - 1])) {
    return before[0];
  }
  if (next[0] === before[len - 1] && next.every((id, i) => i === 0 || id === before[i - 1])) {
    return next[0];
  }
  return undefined;
}

/** Check whether `before` → `next` violates placement for children `node`-locked before or after the write. */
function childPlacementRefusal(
  beforeChildren: readonly NodeId[],
  nextChildren: readonly NodeId[],
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  if (sameIds(beforeChildren, nextChildren)) return null;
  const tagCanLock =
    policyHasNodeLock(delta.beforePolicy, holds) || policyHasNodeLock(delta.afterPolicy, holds);
  const directLockedChild = (childId: NodeId): LockRule | null =>
    placedNodePartLockOn(delta.nodeOf(childId), delta.nodeOf, delta.beforePolicy, holds) ??
    placedNodePartLockOn(delta.afterNodeOf(childId), delta.afterNodeOf, delta.afterPolicy, holds) ??
    (tagCanLock
      ? (tagNodePartLockOn(delta.nodeOf(childId), delta.beforeChains, delta.beforePolicy, holds) ??
        tagNodePartLockOn(delta.afterNodeOf(childId), delta.afterChains, delta.afterPolicy, holds))
      : null);

  const [beforeSpan, nextSpan] = changedSpan(beforeChildren, nextChildren);
  const firstLocked = (
    ids: readonly NodeId[],
    ruleOf: (id: NodeId) => LockRule | null,
  ): LockRefusal | null => {
    for (const id of ids) {
      const lock = ruleOf(id);
      if (lock !== null) return refusalFor(delta, id, lock, "place");
    }
    return null;
  };
  if (beforeSpan.length === 0) return firstLocked(nextSpan, directLockedChild);
  if (nextSpan.length === 0) return firstLocked(beforeSpan, directLockedChild);
  const moved = singleMovedId(beforeSpan, nextSpan);
  if (moved !== undefined && directLockedChild(moved) === null) return null;

  const placedNodeLocks = placedNodeLocksOf(delta, holds);
  if (!tagCanLock && placedNodeLocks !== null && placedNodeLocks.size === 0) return null;
  const lockedChild = (childId: NodeId): LockRule | null => {
    const placed =
      placedNodeLocks !== null
        ? (placedNodeLocks.get(childId) ?? null)
        : (placedNodePartLockOn(delta.nodeOf(childId), delta.nodeOf, delta.beforePolicy, holds) ??
          placedNodePartLockOn(
            delta.afterNodeOf(childId),
            delta.afterNodeOf,
            delta.afterPolicy,
            holds,
          ));
    if (placed !== null || !tagCanLock) return placed;
    return (
      tagNodePartLockOn(delta.nodeOf(childId), delta.beforeChains, delta.beforePolicy, holds) ??
      tagNodePartLockOn(delta.afterNodeOf(childId), delta.afterChains, delta.afterPolicy, holds)
    );
  };

  const offender = movedIn(beforeSpan, nextSpan, (id) => lockedChild(id) !== null);
  if (offender === undefined) return null;
  const lock = lockedChild(offender);
  return lock === null ? null : refusalFor(delta, offender, lock, "place");
}

function coversField(rule: LockRule, field: NodeId): boolean {
  return rule.fields.length === 0 || rule.fields.includes(field);
}

/** First unheld lock in `locks` that keeps `field`'s values. */
function firstFieldLock(
  locks: readonly LockRule[],
  field: NodeId,
  holds: HoldsLock = () => false,
): LockRule | null {
  return (
    locks.find(
      (rule) => rule.parts.includes("values") && coversField(rule, field) && !holds(rule.holder),
    ) ?? null
  );
}

/** First unheld lock in `locks` that keeps `field`'s values. */
function valueRefusalFor(
  id: NodeId,
  field: NodeId,
  locks: readonly LockRule[],
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  if (IGNORED_LOCK_FIELDS.has(field)) return null;
  const lock = firstFieldLock(locks, field, holds);
  return lock === null ? null : refusalFor(delta, id, lock, "value", field);
}

function existingNodeRefusal(
  before: KbNode,
  next: KbNode,
  allLocks: readonly LockRule[],
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  if (allLocks.includes(unreadable) && delta.authoredUpserts?.has(next.id) !== false)
    return refusalFor(delta, next.id, unreadable, "lock");
  const nodeLock = allLocks.find((rule) => rule.parts.includes("node") && !holds(rule.holder));
  if (nodeLock !== undefined) {
    if (before.text !== next.text) return refusalFor(delta, next.id, nodeLock, "text");
    if (!sameProps(before.props[SYSTEM_IDS.typeField], next.props[SYSTEM_IDS.typeField])) {
      return refusalFor(delta, next.id, nodeLock, "tags");
    }
    if (before.order !== next.order && orderMovedAgainstSiblings(before, next, delta, holds)) {
      return refusalFor(delta, next.id, nodeLock, "place");
    }
  }

  const childrenLock = allLocks.find(
    (rule) => rule.parts.includes("children") && !holds(rule.holder),
  );
  if (childrenLock !== undefined && !sameIds(before.children, next.children)) {
    return refusalFor(delta, next.id, childrenLock, "children");
  }

  const fieldsLock = allLocks.find((rule) => rule.parts.includes("fields") && !holds(rule.holder));
  if (fieldsLock !== undefined) {
    const beforeCarried = carriedFieldsOf(before, delta.nodeOf);
    for (const field of templateFieldsOf(typeRefsOf(before), delta.afterNodeOf)) {
      if (!IGNORED_LOCK_FIELDS.has(field)) beforeCarried.add(field);
    }
    const diff = changedFieldSet(beforeCarried, carriedFieldsOf(next, delta.afterNodeOf));
    if (diff !== null) return refusalFor(delta, next.id, fieldsLock, "fields", diff);
  }

  for (const field of changedFields(before, next)) {
    const refused = valueRefusalFor(next.id, field, allLocks, delta, holds);
    if (refused !== null) return refused;
  }
  return null;
}

/** A declared values rule protects populated fields. A placed scope is itself protected. */
function protectedPart(
  node: KbNode,
  rule: LockRule,
): { part: LockRefusalPart; field?: NodeId } | null {
  if (rule.parts.includes("node")) return { part: "delete" };
  if (rule.parts.includes("children")) return { part: "children" };
  if (rule.parts.includes("fields")) return { part: "fields" };
  const field = heldFieldsOf(node).find((id) => coversField(rule, id));
  if (field !== undefined) return { part: "value", field };
  if (rule.source !== "placed") return null;
  return rule.fields.length > 0 ? { part: "value", field: rule.fields[0] } : { part: "delete" };
}

function tagTransition(
  node: KbNode,
  rules: readonly LockRule[],
  other: readonly LockRule[],
  holds: HoldsLock,
): LockRule | undefined {
  return rules.find(
    (rule) =>
      rule.source === "tag" &&
      !holds(rule.holder) &&
      !other.some(
        (match) =>
          match.source === "tag" && match.target === rule.target && match.holder === rule.holder,
      ) &&
      protectedPart(node, rule) !== null,
  );
}

function schemaFieldRefusal(
  [before, next]: readonly [KbNode, KbNode],
  delta: GraphDelta,
  holds: HoldsLock,
  locks: readonly LockRule[],
  fields: ReadonlySet<NodeId>,
): LockRefusal | null {
  const carried = carriedFieldsOf(before, delta.nodeOf);
  const fieldRule = locks.find((rule) => rule.parts.includes("fields") && !holds(rule.holder));
  if (fieldRule !== undefined) {
    const kept = carriedFieldsOf(next, delta.afterNodeOf);
    for (const id of carried)
      if (fields.has(id) || !kept.has(id))
        return refusalFor(delta, before.id, fieldRule, "fields", id);
  }
  for (const id of fields) {
    if (IGNORED_LOCK_FIELDS.has(id)) continue;
    const hasValue = (before.props[id]?.length ?? 0) > 0;
    const hasSlot = carried.has(id);
    const rule = locks.find(
      (candidate) =>
        candidate.parts.includes("values") &&
        coversField(candidate, id) &&
        !holds(candidate.holder) &&
        (hasValue || (candidate.source === "placed" && (hasSlot || candidate.fields.includes(id)))),
    );
    if (rule !== undefined) return refusalFor(delta, before.id, rule, "value", id);
  }
  return null;
}

function schemaRefusal(
  delta: GraphDelta,
  holds: HoldsLock,
  removes: readonly NodeId[],
): LockRefusal | null {
  if (delta.stored === undefined) return null;
  const { tags, fields } = schemaImpact(delta, removes);
  if (!tags && fields.size === 0) return null;
  for (const before of delta.stored.values()) {
    if (
      !carriesLocks(before) &&
      before.props[SYSTEM_IDS.typeField] === undefined &&
      delta.beforePolicy.field.size === 0
    )
      continue;
    const next = delta.afterNodeOf(before.id);
    if (next === undefined) continue;
    const prior = cachedBeforeLocks(before, delta);
    const after = cachedAfterLocks(next, delta);
    if (prior.length + after.length === 0) continue;
    const locks = unionRules(prior, after);
    if (tags) {
      const changed =
        tagTransition(before, prior, after, holds) ?? tagTransition(next, after, prior, holds);
      if (changed !== undefined)
        return refusalFor(delta, before.id, changed, "lock", SYSTEM_IDS.extendsField);
    }
    const refused = schemaFieldRefusal([before, next], delta, holds, locks, fields);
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

/**
 * Whether removing `before` destroys any unheld protected part, a held value,
 * or an active lock carrier. Deleting and moving into Trash are removals.
 */
function removalRefusal(
  removes: readonly NodeId[],
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  for (const id of removes) {
    const before = delta.nodeOf(id);
    if (before === undefined) continue;
    const after = delta.afterNodeOf(id);
    const next =
      after === undefined ? undefined : withCallerProvenance(after, before, delta.authoredUpserts);
    for (const rule of unionRules(
      cachedBeforeLocks(before, delta),
      cachedAfterLocks(next, delta),
    )) {
      if (holds(rule.holder)) continue;
      const protectedScope =
        protectedPart(before, rule) ?? (next === undefined ? null : protectedPart(next, rule));
      if (protectedScope !== null)
        return refusalFor(delta, id, rule, protectedScope.part, protectedScope.field);
    }
    const carrier = [
      ...(delta.beforePolicy.tag.get(id) ?? []),
      ...(delta.beforePolicy.field.get(id) ?? []),
    ].find((rule) => !holds(rule.holder));
    if (carrier !== undefined)
      return refusalFor(delta, id, carrier, "lock", LOCK_IDS.extensionLocksField);
  }
  return null;
}

/**
 * `next` with its Trash provenance fields taken from what the caller wrote
 * (`authored`), or before when the caller did not write the node: the commit's
 * own additions and clearing of those fields are free, while a caller's edit
 * is judged (DESIGN.md → Locks).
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
 * that `holds` does not hold, or null when every lock admits it. Evaluates
 * both the graph before the write and the graph after it, and both policies
 * when the write changes one; schema changes are checked on every node they
 * affect.
 */
export function lockTxRefusal(
  write: JudgedWrite,
  nodeOf: (id: NodeId) => KbNode | undefined,
  holds: HoldsLock,
  stored?: StoredGraph,
  options: {
    readonly snapshot?: LockSnapshot;
    readonly after?: FullNodeOf;
    readonly authored?: {
      readonly upserts: readonly KbNode[];
      readonly deletes: readonly NodeId[];
    };
    readonly catalog?: readonly HolderCatalogEntry[];
  } = {},
): LockRefusal | null {
  const { upserts, removes } = write;
  const tx: { readonly upserts: readonly KbNode[]; readonly deletes: readonly NodeId[] } = {
    upserts,
    deletes: write.deletes ?? removes,
  };
  const snapshot = options.snapshot ?? snapshotForWrite(nodeOf, stored, upserts);
  if (!snapshot) return null;
  const { nodeOf: readBefore, beforePolicy } = snapshot;
  const invalid = beforePolicy.unreadableHolder;
  if (invalid !== undefined) return lockRefusalFor(invalid, unreadable, "lock", readBefore);
  const afterNodeOf = options.after ?? nodesAfter(readBefore, tx).get;
  const delta: GraphDelta = {
    ...snapshot,
    afterNodeOf,
    afterChains: tagChains(afterNodeOf),
    // A page gesture never changes the declarations.
    afterPolicy: options.snapshot ? beforePolicy : lockPolicyOf(afterNodeOf, beforePolicy.records),
    afterLocksCache: new Map(),
    stored,
    tx,
    authoredUpserts:
      options.authored === undefined
        ? undefined
        : new Map(options.authored.upserts.map((node) => [node.id, node] as const)),
    catalog: options.catalog,
  };

  return judgeDelta(delta, holds, removes);
}

function judgeDelta(
  delta: GraphDelta,
  holds: HoldsLock,
  removes: readonly string[],
): LockRefusal | null {
  const removal = removalRefusal(removes, delta, holds);
  if (removal !== null) return removal;

  for (const next of delta.tx.upserts) {
    const before = delta.nodeOf(next.id);
    const judged = withCallerProvenance(next, before, delta.authoredUpserts);
    const beforeLocks = cachedBeforeLocks(before, delta);
    const nextLocks = cachedAfterLocks(judged, delta);
    const changed =
      tagTransition(judged, nextLocks, beforeLocks, holds) ??
      (before === undefined ? undefined : tagTransition(before, beforeLocks, nextLocks, holds));
    if (changed !== undefined) return refusalFor(delta, next.id, changed, "tags");
    if (before !== undefined) {
      const nodeRefused = existingNodeRefusal(
        before,
        judged,
        unionRules(beforeLocks, nextLocks),
        delta,
        holds,
      );
      if (nodeRefused !== null) return nodeRefused;
    } else {
      for (const field of heldFieldsOf(judged)) {
        const refused = valueRefusalFor(judged.id, field, nextLocks, delta, holds);
        if (refused !== null) return refused;
      }
    }

    const placed = childPlacementRefusal(before?.children ?? [], judged.children, delta, holds);
    if (placed !== null) return placed;
  }

  return schemaRefusal(delta, holds, removes);
}

const PERSON_HOLDS: HoldsLock = () => false;

// One immutable lookup per page graph state. Server checks always build
// from the live store, including a second read inside the write exclusion.
const snapshots = new WeakMap<FullNodeOf, LockSnapshot>();
function snapshotOf(nodeOf: FullNodeOf): LockSnapshot {
  let read = snapshots.get(nodeOf);
  if (!read) {
    read = readLocks(nodeOf);
    snapshots.set(nodeOf, read);
  }
  return read;
}

export function pageLocks(nodeOf: FullNodeOf, id: string, field?: string): readonly LockRule[] {
  const snapshot = snapshotOf(nodeOf);
  const rules = cachedBeforeLocks(nodeOf(id), snapshot);
  if (field === undefined) return rules;
  const rule = valueLock(rules, snapshot.beforePolicy, field, PERSON_HOLDS);
  if (rule) return [rule];
  const fields = rules.find((part) => part.parts.includes("fields"));
  const node = nodeOf(id);
  return fields &&
    node &&
    !IGNORED_LOCK_FIELDS.has(field) &&
    !carriedFieldsOf(node, nodeOf).has(field)
    ? [fields]
    : [];
}

function gestureChange(write: JudgedWrite, nodeOf: FullNodeOf) {
  return lockTxRefusal(write, nodeOf, PERSON_HOLDS, undefined, { snapshot: snapshotOf(nodeOf) });
}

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
    return gestureChange(
      { upserts: [{ ...parent, children: parent.children.filter((c) => c !== id) }], removes: [] },
      nodeOf,
    );
  }
  const lock = pageLocks(nodeOf, id).find((rule) => rule.parts.includes("node"));
  return lock ? lockRefusalFor(node.id, lock, "place", nodeOf) : null;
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
  return gestureChange({ upserts: [{ ...node, props }], removes: [] }, nodeOf);
}

/**
 * Whether `gesture` would be refused by an active lock for a person, asked
 * through {@link lockTxRefusal} so disabled UI controls match the commit rule.
 */
export function lockGestureRefusal(
  gesture: Gesture,
  nodeOf: (id: NodeId) => KbNode | undefined,
): LockRefusal | null {
  switch (gesture.kind) {
    case "change":
      return gestureChange(gesture.change, nodeOf);
    case "text":
    case "children":
    case "value": {
      const field = gesture.kind === "value" ? gesture.field : undefined;
      const rules = pageLocks(nodeOf, gesture.id, field);
      const part = gesture.kind === "children" ? "children" : "node";
      const rule = field === undefined ? rules.find((r) => r.parts.includes(part)) : rules[0];
      return rule
        ? lockRefusalFor(
            gesture.id,
            rule,
            gesture.kind,
            nodeOf,
            field === undefined ? {} : { field },
          )
        : null;
    }
    case "delete": {
      const parent = parentNodeOf(gesture.parentId, nodeOf);
      const upserts =
        parent === undefined
          ? []
          : [{ ...parent, children: parent.children.filter((child) => child !== gesture.id) }];
      return gestureChange({ upserts, removes: [gesture.id] }, nodeOf);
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
      return gestureChange({ upserts: [{ ...node, props }], removes: [] }, nodeOf);
    }
    case "addField": {
      const node = nodeOf(gesture.id);
      if (node === undefined) return null;
      const props = {
        ...node.props,
        __kb_lock_probe_field__: [{ t: "str" as const, v: "" }],
      };
      return gestureChange({ upserts: [{ ...node, props }], removes: [] }, nodeOf);
    }
    default:
      return null;
  }
}
