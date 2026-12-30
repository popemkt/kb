/** Stored lock records and their common coverage (DESIGN.md → Locks). */
import { z } from "zod";
import { canonicalJson } from "./canonical.ts";
import { SYSTEM_IDS, isSysPrefixed, type NodeId } from "./model.ts";
import type { NodeLike } from "./node-like.ts";

/** Every part a lock may protect, in canonical order. */
export const LOCK_PARTS = ["node", "children", "fields", "values"] as const;
export type LockPart = (typeof LOCK_PARTS)[number];

/** The holder id of a person's own lock (DECISIONS.md: held by people). */
export const LOCK_PEOPLE = "people";

export interface LockTagDeclaration {
  readonly parts: readonly LockPart[];
  readonly fields?: readonly NodeId[];
  readonly edit?: string;
}

export interface PlacedLockEntry extends LockTagDeclaration {
  readonly holder: string;
  readonly fields: readonly NodeId[];
}

export type LockFieldDeclaration = Pick<LockTagDeclaration, "edit">;
/** A declaration record, stored on the extension node from its manifest. */
export interface LockDeclaration {
  readonly tags?: Readonly<Record<NodeId, LockTagDeclaration>>;
  readonly fields?: Readonly<Record<NodeId, LockFieldDeclaration>>;
}

/** Whether `id` is in extension `family`'s own namespace. */
export function schemaNamespaceIssue(
  id: NodeId,
  family: string,
  kind: "tag" | "field",
  families: readonly string[] = [],
): string | null {
  const matches = (name: string) => {
    const prefix = kind === "tag" ? `sys.tag.${name}` : `sys.f.${name}`;
    return (
      id === prefix ||
      id.startsWith(prefix + ".") ||
      (!isSysPrefixed(id) && id.startsWith(name + "."))
    );
  };
  return matches(family) && !families.some((name) => name.length > family.length && matches(name))
    ? null
    : `${id} is not in ${family}'s namespace`;
}

export function lockDeclarationIssue(
  family: string,
  declaration: LockDeclaration,
  families: readonly string[] = [],
  owners?: ReadonlyMap<NodeId, string>,
): string | null {
  const validate = (id: NodeId, kind: "tag" | "field"): string | null => {
    const issue = schemaNamespaceIssue(id, family, kind, families);
    if (issue !== null) return `locks: ${issue}`;
    const owner = owners?.get(id);
    return owner !== undefined && owner !== family ? `locks: ${id} is seeded by ${owner}` : null;
  };
  const fields = Object.keys(declaration.fields ?? {});
  for (const [id, entry] of Object.entries(declaration.tags ?? {})) {
    const issue = validate(id, "tag");
    if (issue !== null) return issue;
    fields.push(...(entry.fields ?? []));
  }
  for (const id of fields) {
    const issue = validate(id, "field");
    if (issue !== null) return issue;
  }
  return null;
}

const edit = z.string().min(1).optional();
const scope = z.strictObject({
  parts: z
    .array(z.enum(LOCK_PARTS))
    .min(1)
    .transform((parts) => LOCK_PARTS.filter((part) => parts.includes(part))),
  fields: z.array(z.string().min(1)).default([]),
  edit,
});
const placed = scope.extend({ holder: z.string().min(1) });
const declaration = z.strictObject({
  tags: z.record(z.string(), scope).optional(),
  fields: z.record(z.string(), z.strictObject({ edit })).optional(),
});
const releaseRecord = z.strictObject({
  at: z.iso.datetime(),
  count: z.number().int().nonnegative(),
});

export type LockReleaseRecord = z.infer<typeof releaseRecord>;

type RecordNode = Pick<NodeLike, "props"> | undefined;
type UnknownKeys = { count: number };

function read<T>(schema: z.ZodType<T>, text: string, newer?: UnknownKeys): T | null {
  try {
    const result = schema.safeParse(JSON.parse(text));
    if (result.success) return result.data;
    if (newer && result.error.issues.every((issue) => issue.code === "unrecognized_keys"))
      newer.count++;
  } catch {
    return null;
  }
  return null;
}

/** Decode every placed entry a node holds in `sys.f.lock`. */
export function placedLocksOf(node: RecordNode, newer?: UnknownKeys): PlacedLockEntry[] {
  const entries: PlacedLockEntry[] = [];
  for (const value of node?.props[SYSTEM_IDS.lockField] ?? []) {
    const entry = value.t === "str" ? read(placed, value.v, newer) : null;
    if (entry !== null) entries.push(entry);
  }
  return entries;
}

export function placedByHolder(node: RecordNode) {
  return new Map(placedLocksOf(node).map((entry) => [entry.holder, entry]));
}

/** The declaration record of an extension node, or null. */
export function declaredLocksOf(node: RecordNode, newer?: UnknownKeys): LockDeclaration | null {
  const raw = node?.props[SYSTEM_IDS.extensionLocksField]?.find((value) => value.t === "str");
  const entry = raw?.t === "str" ? read(declaration, raw.v, newer) : null;
  return entry && (Object.keys(entry.tags ?? {}).length || Object.keys(entry.fields ?? {}).length)
    ? entry
    : null;
}

export function lockReleaseOf(node: RecordNode, newer?: UnknownKeys): LockReleaseRecord | null {
  const raw = node?.props[SYSTEM_IDS.extensionLockReleaseField]?.find((value) => value.t === "str");
  return raw?.t === "str" ? read(releaseRecord, raw.v, newer) : null;
}

export function unreadableLockMessage(id: NodeId): string {
  return `${id} has a lock record this version of kb cannot read. Open the store with a compatible version.`;
}

/** A check uses the same decoded records to judge both readability and coverage. */
export function lockRecordsOf(node: RecordNode) {
  const newer = { count: 0 };
  const entries = placedLocksOf(node, newer);
  const declared = declaredLocksOf(node, newer);
  const release = lockReleaseOf(node, newer);
  const count = (field: NodeId) => node?.props[field]?.length ?? 0;
  const missing =
    count(SYSTEM_IDS.lockField) -
    entries.length +
    count(SYSTEM_IDS.extensionLocksField) -
    Number(declared !== null) +
    count(SYSTEM_IDS.extensionLockReleaseField) -
    Number(release !== null);
  const duplicate =
    entries.length > 1 && new Set(entries.map((entry) => entry.holder)).size !== entries.length;
  return {
    entries,
    declared,
    release,
    unreadable: duplicate || missing > 0,
    newer: !duplicate && missing > 0 && missing === newer.count,
  };
}

export function unreadableLockOn(node: RecordNode): boolean {
  return lockRecordsOf(node).unreadable;
}

function write(entry: LockTagDeclaration) {
  return {
    parts: LOCK_PARTS.filter((part) => entry.parts.includes(part)),
    fields: (entry.fields?.length ?? 0) > 0 ? entry.fields : undefined,
    edit: entry.edit,
  };
}

export function encodePlacedLock(entry: PlacedLockEntry): string {
  return canonicalJson({ holder: entry.holder, ...write(entry) });
}

export function encodeLockDeclaration(record: LockDeclaration): string {
  const tags = Object.entries(record.tags ?? {});
  return canonicalJson({
    tags: tags.length
      ? Object.fromEntries(tags.map(([id, entry]) => [id, write(entry)]))
      : undefined,
    fields: Object.keys(record.fields ?? {}).length ? record.fields : undefined,
  });
}

export function encodeLockRelease(record: LockReleaseRecord): string {
  return canonicalJson({ at: record.at, count: record.count });
}

/** Only entries protecting values contribute a field scope. An empty scope covers all. */
export function joinLocks(
  a: LockTagDeclaration | undefined,
  b: LockTagDeclaration,
  warn?: (message: string) => void,
) {
  const parts = LOCK_PARTS.filter(
    (part) => a?.parts.includes(part) === true || b.parts.includes(part),
  );
  const scopes = [a, b].flatMap((entry) =>
    entry?.parts.includes("values") === true ? [entry.fields ?? []] : [],
  );
  const fields = scopes.some((ids) => !ids.length) ? [] : [...new Set(scopes.flat())].toSorted();
  if (a?.edit !== undefined && b.edit !== undefined && a.edit !== b.edit)
    warn?.(`different edit actions (${a.edit}, ${b.edit}), kept ${a.edit}`);
  const action = a?.edit ?? b.edit;
  return { parts, fields, ...(action !== undefined ? { edit: action } : {}) };
}

export function joinDeclarations(
  a: LockDeclaration | null,
  b: LockDeclaration,
  warn?: (message: string) => void,
): LockDeclaration {
  const tags = { ...a?.tags };
  for (const [id, entry] of Object.entries(b.tags ?? {}))
    tags[id] = joinLocks(tags[id], entry, warn);
  const fields = { ...a?.fields };
  for (const [id, entry] of Object.entries(b.fields ?? {})) {
    const rule = { parts: ["values"], fields: [id] } as const;
    const { edit: action } = joinLocks({ ...rule, ...fields[id] }, { ...rule, ...entry }, warn);
    fields[id] = action !== undefined ? { edit: action } : {};
  }
  return { tags, fields };
}
