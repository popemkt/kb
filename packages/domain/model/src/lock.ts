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
 * except that any person may release a person's lock. Switching an
 * extension off (`sys.f.extension.enabled = false`) releases its locks so
 * the owner can always reach their data by a deliberate step; switching it
 * back on re-engages them.
 */
import { canonicalJson } from "./canonical.ts";
import {
  SYSTEM_IDS,
  extensionNameOf,
  extensionNodeId,
  isExtensionNodeId,
  type KbNode,
  type NodeId,
} from "./model.ts";
import { movedIn, sameIds } from "./kept-order.ts";
import { firstBool } from "./node-config.ts";
import { typeRefsOf, type NodeLike } from "./node-like.ts";
import { compareRootOrder, rankOf } from "./order.ts";
import type { StoredGraph } from "./store-state.ts";
import { tagChains, templateFieldsOf, type TagChains } from "./tag-kinds.ts";
import { TRASH_FIELDS } from "./trash.ts";
import type { JudgedWrite } from "./trash-write.ts";
import { changedFields } from "./tx.ts";
import { TxOver } from "./tx-over.ts";
import type { LockRefusal, LockRefusalPart } from "./write-refusal.ts";

/** Every part a lock may protect, in canonical order. */
export const LOCK_PARTS = ["node", "children", "fields", "values"] as const;
export type LockPart = (typeof LOCK_PARTS)[number];

/** The holder id of a person's own lock (DECISIONS.md: held by people). */
export const LOCK_PEOPLE = "people";

/** The retired #311 aspect option ids, mapped back for legacy conversion. */
export const LOCK_KEEPS_OPTION_IDS: Readonly<Record<LockPart, NodeId>> = {
  node: "sys.lock.keeps.node",
  children: "sys.lock.keeps.children",
  fields: "sys.lock.keeps.fields",
  values: "sys.lock.keeps.values",
};

/** A placed lock entry stored in `sys.f.lock` on one node. */
export interface PlacedLockEntry {
  readonly holder: string;
  readonly parts: readonly LockPart[];
  /** Which fields' values `values` is scoped to; empty means every field. */
  readonly fields: readonly NodeId[];
  /** The holder's local or full action id a surface invokes with `{ id }`. */
  readonly edit?: string;
}

/** One tag entry of a declared lock, as the manifest names it. */
export interface LockTagDeclaration {
  readonly parts: readonly LockPart[];
  /** Which field values the `values` part keeps; absent means every field. */
  readonly fields?: readonly NodeId[];
  /** A local action id of the holder (`ext.<family>.<edit>` on the surface). */
  readonly edit?: string;
}

/** One field entry of a declared lock: that field's value on every node. */
export interface LockFieldDeclaration {
  readonly edit?: string;
}

/** A declaration record, stored on the extension node from its manifest. */
export interface LockDeclaration {
  readonly tags?: Readonly<Record<NodeId, LockTagDeclaration>>;
  readonly fields?: Readonly<Record<NodeId, LockFieldDeclaration>>;
}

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
const IGNORED_LOCK_FIELDS: ReadonlySet<NodeId> = new Set([
  SYSTEM_IDS.typeField,
  SYSTEM_IDS.lockField,
  SYSTEM_IDS.extensionLocksField,
]);

/** Whether `id` is in extension `family`'s own namespace. */
export function lockIdNamespaceIssue(
  id: NodeId,
  family: string,
  kind: "tag" | "field",
): string | null {
  const sysPrefix = kind === "tag" ? `sys.tag.${family}` : `sys.f.${family}`;
  const accepted =
    id === sysPrefix || id.startsWith(`${sysPrefix}.`) || id.startsWith(`${family}.`);
  return accepted ? null : `${id} is not in ${family}'s namespace`;
}

function lockIssue(message: string): string {
  return `locks: ${message}`;
}

/** Check a manifest's lock declaration for shape and namespacing; null when valid. */
export function lockDeclarationIssue(family: string, declaration: LockDeclaration): string | null {
  const issue = lockIssue;
  const validateTag = (tagId: NodeId, entry: LockTagDeclaration): string | null => {
    const namespace = lockIdNamespaceIssue(tagId, family, "tag");
    if (namespace !== null) return issue(namespace);
    if (entry.parts.length === 0) return issue(`tag ${tagId} names no parts`);
    if (new Set(entry.parts).size !== entry.parts.length)
      return issue(`tag ${tagId} names a part twice`);
    if (entry.parts.some((part) => !LOCK_PARTS.includes(part)))
      return issue(`tag ${tagId} names an unknown part`);
    if (entry.fields !== undefined && entry.fields.length > 0 && !entry.parts.includes("values"))
      return issue(`tag ${tagId} scopes fields without the values part`);
    for (const field of entry.fields ?? []) {
      const fieldNamespace = lockIdNamespaceIssue(field, family, "field");
      if (fieldNamespace !== null) return issue(fieldNamespace);
    }
    if (entry.edit !== undefined && (entry.edit.trim() === "" || entry.edit.startsWith("ext.")))
      return issue(`tag ${tagId} edit must be a local action id of ${family}`);
    return null;
  };
  for (const [tagId, entry] of Object.entries(declaration.tags ?? {})) {
    const bad = validateTag(tagId, entry);
    if (bad !== null) return bad;
  }
  for (const [fieldId, entry] of Object.entries(declaration.fields ?? {})) {
    const namespace = lockIdNamespaceIssue(fieldId, family, "field");
    if (namespace !== null) return issue(namespace);
    if (entry.edit !== undefined && (entry.edit.trim() === "" || entry.edit.startsWith("ext.")))
      return issue(`field ${fieldId} edit must be a local action id of ${family}`);
  }
  return null;
}

function isPart(value: unknown): value is LockPart {
  return typeof value === "string" && (LOCK_PARTS as readonly string[]).includes(value);
}

function partsOf(raw: unknown): LockPart[] {
  if (!Array.isArray(raw)) return [];
  const named = new Set(raw.filter(isPart));
  return LOCK_PARTS.filter((part) => named.has(part));
}

function fieldIdsOf(raw: unknown): NodeId[] {
  if (!Array.isArray(raw)) return [];
  return [
    ...new Set(raw.filter((value): value is string => typeof value === "string" && value !== "")),
  ];
}

function objectOf(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const object: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) object[key] = value;
  return object;
}

/** Decode one placed entry from its JSON record, or null when it is not one. */
export function parsePlacedLock(value: unknown): PlacedLockEntry | null {
  const object = typeof value === "string" ? objectOf(parseJson(value)) : objectOf(value);
  if (object === null) return null;
  const holder = object["holder"];
  if (typeof holder !== "string" || holder === "") return null;
  const parts = partsOf(object["parts"]);
  if (parts.length === 0) return null;
  const edit =
    typeof object["edit"] === "string" && object["edit"] !== "" ? object["edit"] : undefined;
  return {
    holder,
    parts,
    fields: fieldIdsOf(object["fields"]),
    ...(edit === undefined ? {} : { edit }),
  };
}

/** Decode every placed entry a node holds in `sys.f.lock`. */
export function placedLocksOf(node: Pick<NodeLike, "props"> | undefined): PlacedLockEntry[] {
  const entries: PlacedLockEntry[] = [];
  for (const value of node?.props[SYSTEM_IDS.lockField] ?? []) {
    const entry = value.t === "str" ? parsePlacedLock(value.v) : null;
    if (entry !== null) entries.push(entry);
  }
  return entries;
}

/** Encode one placed entry as the canonical JSON text stored in `sys.f.lock`. */
export function encodePlacedLock(entry: PlacedLockEntry): string {
  const parts = partsOf(entry.parts);
  return canonicalJson({
    holder: entry.holder,
    parts,
    ...(entry.fields.length === 0 ? {} : { fields: [...entry.fields] }),
    ...(entry.edit === undefined ? {} : { edit: entry.edit }),
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/** Decode a stored declaration record, or null when absent or malformed. */
export function parseLockDeclaration(text: string | undefined): LockDeclaration | null {
  if (text === undefined) return null;
  const object = objectOf(parseJson(text));
  if (object === null) return null;
  const tags: Record<NodeId, LockTagDeclaration> = {};
  const fields: Record<NodeId, LockFieldDeclaration> = {};
  for (const [tagId, raw] of Object.entries(objectOf(object["tags"]) ?? {})) {
    const entry = objectOf(raw);
    if (entry === null) continue;
    const parts = partsOf(entry["parts"]);
    if (parts.length === 0) continue;
    const scope = fieldIdsOf(entry["fields"]);
    const edit =
      typeof entry["edit"] === "string" && entry["edit"] !== "" ? entry["edit"] : undefined;
    tags[tagId] = { parts, fields: scope, ...(edit === undefined ? {} : { edit }) };
  }
  for (const [fieldId, raw] of Object.entries(objectOf(object["fields"]) ?? {})) {
    const entry = objectOf(raw);
    if (entry === null) continue;
    const edit =
      typeof entry["edit"] === "string" && entry["edit"] !== "" ? entry["edit"] : undefined;
    fields[fieldId] = edit === undefined ? {} : { edit };
  }
  if (Object.keys(tags).length === 0 && Object.keys(fields).length === 0) return null;
  return { tags, fields };
}

/** The declaration record of an extension node, or null. */
export function declaredLocksOf(node: Pick<NodeLike, "props"> | undefined): LockDeclaration | null {
  const raw = node?.props[SYSTEM_IDS.extensionLocksField]?.find((value) => value.t === "str");
  return raw?.t === "str" ? parseLockDeclaration(raw.v) : null;
}

/** Encode a declaration record as the canonical JSON text stored on its node. */
export function encodeLockDeclaration(declaration: LockDeclaration): string {
  const tags: Record<NodeId, LockTagDeclaration> = {};
  for (const tagId of Object.keys(declaration.tags ?? {}).toSorted()) {
    const entry = declaration.tags?.[tagId];
    if (entry === undefined) continue;
    const scope = entry.fields ?? [];
    tags[tagId] = {
      parts: partsOf(entry.parts),
      ...(scope.length === 0 ? {} : { fields: [...scope] }),
      ...(entry.edit === undefined ? {} : { edit: entry.edit }),
    };
  }
  const fields: Record<NodeId, LockFieldDeclaration> = {};
  for (const fieldId of Object.keys(declaration.fields ?? {}).toSorted()) {
    const entry = declaration.fields?.[fieldId];
    if (entry === undefined) continue;
    fields[fieldId] = entry.edit === undefined ? {} : { edit: entry.edit };
  }
  return canonicalJson({
    ...(Object.keys(tags).length === 0 ? {} : { tags }),
    ...(Object.keys(fields).length === 0 ? {} : { fields }),
  });
}

/** The family a tag/field id names by its namespace prefix, or null. */
function familyFromLockId(id: NodeId, kind: "tag" | "field"): string | null {
  const sysPrefix = kind === "tag" ? "sys.tag." : "sys.f.";
  const rest = id.startsWith(sysPrefix) ? id.slice(sysPrefix.length) : id;
  const dot = rest.indexOf(".");
  if (dot <= 0) return rest === id || rest === "" ? null : rest;
  return rest.slice(0, dot);
}

interface DeclaredRule {
  readonly holder: NodeId;
  readonly parts: readonly LockPart[];
  readonly fields: readonly NodeId[];
  readonly edit: string | null;
  readonly source: "tag" | "field";
  readonly target: NodeId;
}

interface LockPolicy {
  readonly nodeOf: LockLookup;
  readonly tagRules: Map<NodeId, DeclaredRule[]>;
  readonly fieldRules: Map<NodeId, DeclaredRule[]>;
  readonly fallbackTags: Map<NodeId, DeclaredRule[]>;
  readonly parsedExtensions: Map<NodeId, LockDeclaration | null>;
}

function resolvedEdit(holder: NodeId, edit: string | undefined): string | null {
  if (edit === undefined || edit === "") return null;
  if (edit.startsWith("ext.")) return edit;
  const family = extensionNameOf(holder);
  return family === undefined ? edit : `ext.${family}.${edit}`;
}

function declarationFor(policy: LockPolicy, extensionId: NodeId): LockDeclaration | null {
  const held = policy.parsedExtensions.get(extensionId);
  if (held !== undefined) return held;
  const parsed = declaredLocksOf(policy.nodeOf(extensionId) ?? undefined);
  policy.parsedExtensions.set(extensionId, parsed);
  return parsed;
}

function addDeclarationRules(
  policy: LockPolicy,
  extensionId: NodeId,
  declaration: LockDeclaration,
): void {
  for (const [tagId, entry] of Object.entries(declaration.tags ?? {})) {
    const list = policy.tagRules.get(tagId) ?? [];
    list.push({
      holder: extensionId,
      parts: entry.parts,
      fields: entry.fields ?? [],
      edit: resolvedEdit(extensionId, entry.edit),
      source: "tag",
      target: tagId,
    });
    policy.tagRules.set(tagId, list);
  }
  for (const fieldId of Object.keys(declaration.fields ?? {})) {
    const entry = declaration.fields?.[fieldId];
    const list = policy.fieldRules.get(fieldId) ?? [];
    list.push({
      holder: extensionId,
      parts: ["values"],
      fields: [fieldId],
      edit: resolvedEdit(extensionId, entry?.edit),
      source: "field",
      target: fieldId,
    });
    policy.fieldRules.set(fieldId, list);
  }
}

function lockPolicyOf(nodeOf: LockLookup): LockPolicy {
  const policy: LockPolicy = {
    nodeOf,
    tagRules: new Map(),
    fieldRules: new Map(),
    fallbackTags: new Map(),
    parsedExtensions: new Map(),
  };
  const root = nodeOf(SYSTEM_IDS.extensionsRoot);
  for (const extensionId of root?.children ?? []) {
    if (!isExtensionNodeId(extensionId)) continue;
    const declaration = declarationFor(policy, extensionId);
    if (declaration !== null) addDeclarationRules(policy, extensionId, declaration);
  }
  return policy;
}

function fallbackTagRules(policy: LockPolicy, tagId: NodeId): readonly DeclaredRule[] {
  const cached = policy.fallbackTags.get(tagId);
  if (cached !== undefined) return cached;
  const family = familyFromLockId(tagId, "tag");
  const rules: DeclaredRule[] = [];
  if (family !== null) {
    const extensionId = extensionNodeId(family);
    if (!policy.tagRules.has(tagId)) {
      const declaration = declarationFor(policy, extensionId);
      const entry = declaration?.tags?.[tagId];
      if (entry !== undefined) {
        rules.push({
          holder: extensionId,
          parts: entry.parts,
          fields: entry.fields ?? [],
          edit: resolvedEdit(extensionId, entry.edit),
          source: "tag",
          target: tagId,
        });
      }
    }
  }
  policy.fallbackTags.set(tagId, rules);
  return rules;
}

function fallbackFieldRules(policy: LockPolicy, fieldId: NodeId): readonly DeclaredRule[] {
  const family = familyFromLockId(fieldId, "field");
  if (family === null) return [];
  const extensionId = extensionNodeId(family);
  const declaration = declarationFor(policy, extensionId);
  const entry = declaration?.fields?.[fieldId];
  if (entry === undefined) return [];
  return [
    {
      holder: extensionId,
      parts: ["values"],
      fields: [fieldId],
      edit: resolvedEdit(extensionId, entry.edit),
      source: "field",
      target: fieldId,
    },
  ];
}

function tagDeclaredRules(policy: LockPolicy, tagId: NodeId): readonly DeclaredRule[] {
  const direct = policy.tagRules.get(tagId) ?? [];
  const fallback = fallbackTagRules(policy, tagId);
  return fallback.length === 0 ? direct : [...direct, ...fallback];
}

function fieldDeclaredRules(policy: LockPolicy, fieldId: NodeId): readonly DeclaredRule[] {
  const direct = policy.fieldRules.get(fieldId) ?? [];
  return direct.length === 0 ? fallbackFieldRules(policy, fieldId) : direct;
}

/** Whether `holder`'s locks are active: an extension switched off releases its locks. */
function isHolderActive(holder: string, nodeOf: LockLookup): boolean {
  if (!isExtensionNodeId(holder)) return true;
  const props = nodeOf(holder)?.props;
  return props === undefined || firstBool(SYSTEM_IDS.extensionEnabledField)(props) !== false;
}

function placedRule(entry: PlacedLockEntry): LockRule {
  return {
    holder: entry.holder,
    parts: entry.parts,
    fields: entry.fields,
    edit: resolvedEdit(entry.holder, entry.edit),
    source: "placed",
    target: SYSTEM_IDS.lockField,
  };
}

function declaredRule(declared: DeclaredRule): LockRule {
  return {
    holder: declared.holder,
    parts: declared.parts,
    fields: declared.fields,
    edit: declared.edit,
    source: declared.source,
    target: declared.target,
  };
}

function effectiveLocks(
  node: Pick<NodeLike, "props"> | undefined,
  nodeOf: LockLookup,
  chains: TagChains,
  policy: LockPolicy,
): LockRule[] {
  if (node === undefined) return [];
  const rules: LockRule[] = [];
  for (const entry of placedLocksOf(node)) {
    const rule = placedRule(entry);
    if (isHolderActive(rule.holder, nodeOf)) rules.push(rule);
  }
  for (const kind of chains.kindsOf(node)) {
    for (const declared of tagDeclaredRules(policy, kind)) {
      if (!isHolderActive(declared.holder, nodeOf)) continue;
      rules.push(declaredRule(declared));
    }
  }
  for (const field of Object.keys(node.props)) {
    if (IGNORED_LOCK_FIELDS.has(field) || (node.props[field]?.length ?? 0) === 0) continue;
    for (const declared of fieldDeclaredRules(policy, field)) {
      if (!isHolderActive(declared.holder, nodeOf)) continue;
      rules.push(declaredRule(declared));
    }
  }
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
  if (IGNORED_LOCK_FIELDS.has(fieldId)) return null;
  const policy = lockPolicyOf(nodeOf);
  const chains = tagChains(nodeOf);
  const onNode = effectiveLocks(node, nodeOf, chains, policy).find(
    (rule) =>
      rule.source !== "field" &&
      rule.parts.includes("values") &&
      (rule.fields.length === 0 || rule.fields.includes(fieldId)) &&
      !holds(rule.holder),
  );
  if (onNode !== undefined) return onNode;
  return (
    fieldDeclaredRules(policy, fieldId)
      .filter((rule) => isHolderActive(rule.holder, nodeOf) && !holds(rule.holder))
      .map((rule) => declaredRule(rule))[0] ?? null
  );
}

function refusalFor(
  id: NodeId,
  rule: LockRule,
  part: LockRefusalPart,
  nodeOf: LockNodeOf,
  field?: NodeId,
): LockRefusal {
  return {
    rule: "kept",
    id,
    lock: rule.target,
    holder: rule.holder,
    by: lockHolderLabel(rule.holder, nodeOf),
    part,
    ...(field === undefined ? {} : { field }),
    ...(rule.edit === null ? {} : { edit: rule.edit }),
  };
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

interface GraphDelta {
  readonly nodeOf: FullNodeOf;
  readonly afterNodeOf: FullNodeOf;
  readonly beforeChains: TagChains;
  readonly afterChains: TagChains;
  readonly beforePolicy: LockPolicy;
  readonly afterPolicy: LockPolicy;
  readonly policyChanged: boolean;
  readonly schemaChanged: boolean;
  readonly beforeLocksCache: Map<NodeId, LockRule[]>;
  readonly afterLocksCache: Map<NodeId, LockRule[]>;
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
  SYSTEM_IDS.extensionLocksField,
  SYSTEM_IDS.extensionEnabledField,
]);

function touchesLockSchema(
  tx: { readonly upserts: readonly KbNode[]; readonly deletes: readonly NodeId[] },
  nodeOf: FullNodeOf,
): { readonly policyChanged: boolean; readonly schemaChanged: boolean } {
  let policyChanged = false;
  let schemaChanged = false;
  for (const next of tx.upserts) {
    const before = nodeOf(next.id);
    if (before === undefined) {
      if (Object.keys(next.props).some((field) => LOCK_SCHEMA_FIELDS.has(field))) {
        policyChanged = true;
        if (
          next.props[SYSTEM_IDS.fieldsField] !== undefined ||
          next.props[SYSTEM_IDS.extendsField] !== undefined
        ) {
          schemaChanged = true;
        }
      }
      continue;
    }
    if (before.props === next.props) continue;
    const changed = changedFields(before, next);
    if (changed.some((field) => LOCK_SCHEMA_FIELDS.has(field))) {
      policyChanged = true;
      if (changed.includes(SYSTEM_IDS.fieldsField) || changed.includes(SYSTEM_IDS.extendsField)) {
        schemaChanged = true;
      }
    }
  }
  for (const id of tx.deletes) {
    const before = nodeOf(id);
    if (before === undefined) continue;
    if (typeRefsOf(before).includes(SYSTEM_IDS.tag)) {
      policyChanged = true;
      schemaChanged = true;
    } else if (
      isExtensionNodeId(id) ||
      declaredLocksOf(before) !== null ||
      placedLocksOf(before).length > 0
    ) {
      policyChanged = true;
    }
  }
  return { policyChanged, schemaChanged };
}

function txTouchesLockData(
  tx: { readonly upserts: readonly KbNode[]; readonly deletes: readonly NodeId[] },
  nodeOf: FullNodeOf,
): boolean {
  for (const next of tx.upserts) {
    const before = nodeOf(next.id);
    if (before === undefined) {
      if (
        (next.props[SYSTEM_IDS.lockField]?.length ?? 0) > 0 ||
        (next.props[SYSTEM_IDS.extensionLocksField]?.length ?? 0) > 0
      ) {
        return true;
      }
      continue;
    }
    if (
      !sameProps(before.props[SYSTEM_IDS.lockField], next.props[SYSTEM_IDS.lockField]) ||
      !sameProps(
        before.props[SYSTEM_IDS.extensionLocksField],
        next.props[SYSTEM_IDS.extensionLocksField],
      )
    ) {
      return true;
    }
  }
  for (const id of tx.deletes) {
    const before = nodeOf(id);
    if (
      before !== undefined &&
      ((before.props[SYSTEM_IDS.lockField]?.length ?? 0) > 0 ||
        (before.props[SYSTEM_IDS.extensionLocksField]?.length ?? 0) > 0)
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

function cachedBeforeLocks(node: KbNode | undefined, delta: GraphDelta): LockRule[] {
  if (node === undefined) return [];
  const hit = delta.beforeLocksCache.get(node.id);
  if (hit !== undefined) return hit;
  const computed = effectiveLocks(node, delta.nodeOf, delta.beforeChains, delta.beforePolicy);
  delta.beforeLocksCache.set(node.id, computed);
  return computed;
}

function cachedAfterLocks(
  before: KbNode | undefined,
  next: KbNode | undefined,
  delta: GraphDelta,
): LockRule[] {
  if (next === undefined) return [];
  const hit = delta.afterLocksCache.get(next.id);
  if (hit !== undefined) return hit;
  if (
    !delta.policyChanged &&
    before !== undefined &&
    sameProps(before.props[SYSTEM_IDS.lockField], next.props[SYSTEM_IDS.lockField]) &&
    sameProps(before.props[SYSTEM_IDS.typeField], next.props[SYSTEM_IDS.typeField])
  ) {
    const reused = cachedBeforeLocks(before, delta);
    delta.afterLocksCache.set(next.id, reused);
    return reused;
  }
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
  return unionRules(cachedBeforeLocks(before, delta), cachedAfterLocks(before, next, delta)).some(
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
  const lockedChild = (childId: NodeId): LockRule | null => {
    const before = delta.nodeOf(childId);
    const next = delta.afterNodeOf(childId);
    const all = unionRules(cachedBeforeLocks(before, delta), cachedAfterLocks(before, next, delta));
    return all.find((rule) => rule.parts.includes("node") && !holds(rule.holder)) ?? null;
  };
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

function coversField(rule: LockRule, field: NodeId): boolean {
  return rule.fields.length === 0 || rule.fields.includes(field);
}

function fieldRuleRefusal(
  id: NodeId,
  field: NodeId,
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  for (const rule of fieldDeclaredRules(delta.beforePolicy, field)) {
    if (!isHolderActive(rule.holder, delta.nodeOf) || holds(rule.holder)) continue;
    return refusalFor(id, declaredRule(rule), "value", delta.nodeOf, field);
  }
  for (const rule of fieldDeclaredRules(delta.afterPolicy, field)) {
    if (!isHolderActive(rule.holder, delta.afterNodeOf) || holds(rule.holder)) continue;
    return refusalFor(id, declaredRule(rule), "value", delta.nodeOf, field);
  }
  return null;
}

/** First unheld lock in `locks` or declared field rules that keeps `field`'s values. */
function valueRefusalFor(
  id: NodeId,
  field: NodeId,
  locks: readonly LockRule[],
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  if (IGNORED_LOCK_FIELDS.has(field)) return null;
  const lock = locks.find(
    (entry) =>
      entry.source !== "field" &&
      entry.parts.includes("values") &&
      coversField(entry, field) &&
      !holds(entry.holder),
  );
  if (lock !== undefined) return refusalFor(id, lock, "value", delta.nodeOf, field);
  return fieldRuleRefusal(id, field, delta, holds);
}

function newNodeRefusal(
  next: KbNode,
  nextLocks: readonly LockRule[],
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  const nodeLock = nextLocks.find((rule) => rule.parts.includes("node") && !holds(rule.holder));
  if (nodeLock !== undefined) return refusalFor(next.id, nodeLock, "tags", delta.nodeOf);

  const childrenLock = nextLocks.find(
    (rule) => rule.parts.includes("children") && !holds(rule.holder),
  );
  if (childrenLock !== undefined && next.children.length > 0)
    return refusalFor(next.id, childrenLock, "children", delta.nodeOf);

  const fieldsLock = nextLocks.find((rule) => rule.parts.includes("fields") && !holds(rule.holder));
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

function existingNodeRefusal(
  before: KbNode,
  next: KbNode,
  allLocks: readonly LockRule[],
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  const nodeLock = allLocks.find((rule) => rule.parts.includes("node") && !holds(rule.holder));
  if (nodeLock !== undefined) {
    if (before.text !== next.text) return refusalFor(next.id, nodeLock, "text", delta.nodeOf);
    if (!sameProps(before.props[SYSTEM_IDS.typeField], next.props[SYSTEM_IDS.typeField])) {
      return refusalFor(next.id, nodeLock, "tags", delta.nodeOf);
    }
    if (before.order !== next.order && orderMovedAgainstSiblings(before, next, delta, holds)) {
      return refusalFor(next.id, nodeLock, "place", delta.nodeOf);
    }
  }

  const childrenLock = allLocks.find(
    (rule) => rule.parts.includes("children") && !holds(rule.holder),
  );
  if (childrenLock !== undefined && !sameIds(before.children, next.children)) {
    return refusalFor(next.id, childrenLock, "children", delta.nodeOf);
  }

  const fieldsLock = allLocks.find((rule) => rule.parts.includes("fields") && !holds(rule.holder));
  if (fieldsLock !== undefined) {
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

function tagScopeRules(
  tagId: NodeId,
  chains: TagChains,
  policy: LockPolicy,
  nodeOf: FullNodeOf,
  holds: HoldsLock,
): LockRule[] {
  const rules: LockRule[] = [];
  for (const ancestor of chains.ancestors(tagId)) {
    for (const declared of tagDeclaredRules(policy, ancestor)) {
      if (!isHolderActive(declared.holder, nodeOf) || holds(declared.holder)) continue;
      rules.push(declaredRule(declared));
    }
  }
  return rules;
}

function schemaNodeRefusal(
  beforeNode: KbNode,
  afterNode: KbNode,
  delta: GraphDelta,
  holds: HoldsLock,
): LockRefusal | null {
  const beforeLocks = cachedBeforeLocks(beforeNode, delta);
  const afterLocks = cachedAfterLocks(beforeNode, afterNode, delta);
  const fieldsRule = unionRules(beforeLocks, afterLocks).find(
    (rule) => rule.parts.includes("fields") && !holds(rule.holder),
  );
  if (fieldsRule !== undefined) {
    const beforeCarried = carriedFieldsOf(beforeNode, delta.nodeOf);
    const afterCarried = carriedFieldsOf(afterNode, delta.afterNodeOf);
    const lost = [...beforeCarried].find(
      (field) => !IGNORED_LOCK_FIELDS.has(field) && !afterCarried.has(field),
    );
    if (lost !== undefined) {
      return refusalFor(beforeNode.id, fieldsRule, "fields", delta.nodeOf, lost);
    }
  }
  const lostRule = beforeLocks.find(
    (rule) => !holds(rule.holder) && !afterLocks.some((after) => ruleKey(after) === ruleKey(rule)),
  );
  return lostRule === undefined
    ? null
    : refusalFor(beforeNode.id, lostRule, "lock", delta.nodeOf, SYSTEM_IDS.extendsField);
}

function schemaTagRefusal(tagId: NodeId, delta: GraphDelta, holds: HoldsLock): LockRefusal | null {
  const beforeTemplate = templateFieldsOf([tagId], delta.nodeOf);
  const afterTemplate = templateFieldsOf([tagId], delta.afterNodeOf);
  const beforeRules = tagScopeRules(
    tagId,
    delta.beforeChains,
    delta.beforePolicy,
    delta.nodeOf,
    holds,
  );
  const afterRules = tagScopeRules(
    tagId,
    delta.afterChains,
    delta.afterPolicy,
    delta.afterNodeOf,
    holds,
  );
  const lostRule = beforeRules.find(
    (rule) => !afterRules.some((after) => ruleKey(after) === ruleKey(rule)),
  );
  if (lostRule !== undefined) {
    return refusalFor(tagId, lostRule, "lock", delta.nodeOf, SYSTEM_IDS.extendsField);
  }
  const fieldsRule = unionRules(beforeRules, afterRules).find((rule) =>
    rule.parts.includes("fields"),
  );
  if (fieldsRule === undefined) return null;
  const afterSet = new Set(afterTemplate);
  const lost = beforeTemplate.find(
    (field) => !afterSet.has(field) && !IGNORED_LOCK_FIELDS.has(field),
  );
  return lost === undefined ? null : refusalFor(tagId, fieldsRule, "fields", delta.nodeOf, lost);
}

/**
 * Schema changes are checked on every node they affect: a tag's template or
 * inheritance can change what nodes of it (or extending tags) carry and are
 * protected by. Found through the graph's tags, not only the written nodes.
 */
function schemaRefusal(delta: GraphDelta, holds: HoldsLock): LockRefusal | null {
  const stored = delta.stored;
  if (stored === undefined || !delta.schemaChanged) return null;
  const written = new Set<NodeId>(delta.tx.deletes);
  for (const node of delta.tx.upserts) written.add(node.id);
  const beforeNodes = [...stored.values()].toSorted((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  for (const beforeNode of beforeNodes) {
    if (written.has(beforeNode.id)) continue;
    const afterNode = delta.afterNodeOf(beforeNode.id);
    if (afterNode === undefined) continue;
    const refused = schemaNodeRefusal(beforeNode, afterNode, delta, holds);
    if (refused !== null) return refused;
  }
  const tagIds = new Set<NodeId>();
  for (const node of beforeNodes) {
    if (typeRefsOf(node).includes(SYSTEM_IDS.tag)) tagIds.add(node.id);
  }
  for (const node of delta.tx.upserts) {
    if (typeRefsOf(node).includes(SYSTEM_IDS.tag)) tagIds.add(node.id);
  }
  for (const id of delta.tx.deletes) {
    if (typeRefsOf(delta.nodeOf(id) ?? { props: {} }).includes(SYSTEM_IDS.tag)) tagIds.add(id);
  }
  for (const tagId of [...tagIds].toSorted()) {
    const refused = schemaTagRefusal(tagId, delta, holds);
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
    const locks = cachedBeforeLocks(before, delta);
    const nodeLock = locks.find((rule) => rule.parts.includes("node") && !holds(rule.holder));
    if (nodeLock !== undefined) return refusalFor(id, nodeLock, "delete", delta.nodeOf);
    const childrenLock = locks.find(
      (rule) => rule.parts.includes("children") && !holds(rule.holder),
    );
    if (childrenLock !== undefined) {
      return refusalFor(id, childrenLock, "children", delta.nodeOf);
    }
    const fieldsLock = locks.find((rule) => rule.parts.includes("fields") && !holds(rule.holder));
    if (fieldsLock !== undefined) return refusalFor(id, fieldsLock, "fields", delta.nodeOf);
    const heldFields = heldFieldsOf(before);
    for (const lock of locks) {
      if (!lock.parts.includes("values") || holds(lock.holder)) continue;
      const field = heldFields.find((candidate) => coversField(lock, candidate));
      if (field !== undefined) return refusalFor(id, lock, "value", delta.nodeOf, field);
    }
    for (const field of heldFields) {
      const fieldRule = fieldRuleRefusal(id, field, delta, holds);
      if (fieldRule !== null) return fieldRule;
    }
    if (typeRefsOf(before).includes(SYSTEM_IDS.tag)) {
      const declared = tagScopeRules(
        id,
        delta.beforeChains,
        delta.beforePolicy,
        delta.nodeOf,
        holds,
      )[0];
      if (declared !== undefined) {
        return refusalFor(id, declared, "lock", delta.nodeOf, SYSTEM_IDS.extensionLocksField);
      }
    }
    const fieldRule = fieldDeclaredRules(delta.beforePolicy, id).find(
      (rule) => isHolderActive(rule.holder, delta.nodeOf) && !holds(rule.holder),
    );
    if (fieldRule !== undefined) {
      return refusalFor(
        id,
        declaredRule(fieldRule),
        "lock",
        delta.nodeOf,
        SYSTEM_IDS.extensionLocksField,
      );
    }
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
  authored?: { readonly upserts: readonly KbNode[]; readonly deletes: readonly NodeId[] },
): LockRefusal | null {
  const { upserts, removes } = write;
  const tx: { readonly upserts: readonly KbNode[]; readonly deletes: readonly NodeId[] } = {
    upserts,
    deletes: write.deletes ?? removes,
  };
  const readBefore = memoizedNodeOf(nodeOf);
  if (stored !== undefined && !stored.hasLocks && !txTouchesLockData(tx, readBefore)) return null;
  const deletedIds = new Set(tx.deletes);
  const upsertsById = new Map(upserts.map((node) => [node.id, node] as const));
  const afterNodeOf: FullNodeOf = (id) =>
    deletedIds.has(id) ? undefined : (upsertsById.get(id) ?? readBefore(id));
  const { policyChanged, schemaChanged } = touchesLockSchema(tx, readBefore);
  const beforeChains = tagChains(readBefore);
  const afterChains = tagChains(afterNodeOf);
  const delta: GraphDelta = {
    nodeOf: readBefore,
    afterNodeOf,
    beforeChains,
    afterChains,
    beforePolicy: lockPolicyOf(readBefore),
    afterPolicy: lockPolicyOf(afterNodeOf),
    policyChanged: policyChanged || schemaChanged,
    schemaChanged,
    beforeLocksCache: new Map(),
    afterLocksCache: new Map(),
    stored,
    tx,
    authoredUpserts:
      authored === undefined
        ? undefined
        : new Map(authored.upserts.map((node) => [node.id, node] as const)),
  };

  const removal = removalRefusal(removes, delta, holds);
  if (removal !== null) return removal;

  for (const next of upserts) {
    const before = readBefore(next.id);
    const judged = withCallerProvenance(next, before, delta.authoredUpserts);
    const beforeLocks = cachedBeforeLocks(before, delta);
    const nextLocks = cachedAfterLocks(before, judged, delta);
    const nodeRefused =
      before === undefined
        ? newNodeRefusal(judged, nextLocks, delta, holds)
        : existingNodeRefusal(before, judged, unionRules(beforeLocks, nextLocks), delta, holds);
    if (nodeRefused !== null) return nodeRefused;

    const placed = childPlacementRefusal(before?.children ?? [], judged.children, delta, holds);
    if (placed !== null) return placed;
  }

  if (schemaChanged) {
    const schema = schemaRefusal(delta, holds);
    if (schema !== null) return schema;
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
