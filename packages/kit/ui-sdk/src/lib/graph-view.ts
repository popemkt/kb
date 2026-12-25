import { Option, Schema } from "effect";
import type { SchemaIndex } from "./schema";
import { nameIn } from "./contextual-ref";
import { resolveVisibleProps, type ResolvePropsOptions } from "./field-visibility";
import { hasText } from "./text";
import { placeOfInstance } from "./instance-key";
import {
  EXPANDED_STORAGE_KEY,
  EXPANSION_STORAGE_KEY,
  type OutlineNode,
  type ResolvedProp,
  type TagBadge,
} from "./types.ts";

export function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

function sameTags(a: readonly TagBadge[], b: readonly TagBadge[]): boolean {
  return (
    a.length === b.length &&
    a.every((tag, i) => {
      const other = b[i];
      return (
        other !== undefined &&
        tag.id === other.id &&
        tag.name === other.name &&
        tag.color === other.color
      );
    })
  );
}

function sameProps(a: OutlineNode["props"], b: OutlineNode["props"]): boolean {
  if (a === b) return true;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => {
    const left = a[key] ?? [];
    const right = b[key];
    return (
      right !== undefined &&
      left.length === right.length &&
      left.every((value, i) => {
        const other = right[i];
        return (
          value === other || (other !== undefined && value.t === other.t && value.v === other.v)
        );
      })
    );
  });
}

/** Whether two projections of a node are the same value, field by field. */
export function sameOutlineNode(a: OutlineNode, b: OutlineNode): boolean {
  return a.collapsed === b.collapsed && sameMeaning(a, b);
}

/**
 * Whether two projections of a node say the same about it, whatever their
 * expansion: everything but `collapsed`, which is the outline's view state
 * and nothing a schema reader asks (`lib/schema.ts`).
 */
export function sameMeaning(a: OutlineNode, b: OutlineNode): boolean {
  return (
    a === b ||
    (a.text === b.text &&
      a.parentId === b.parentId &&
      a.createdAt === b.createdAt &&
      a.updatedAt === b.updatedAt &&
      sameIds(a.children, b.children) &&
      sameTags(a.tags, b.tags) &&
      sameProps(a.props, b.props))
  );
}

/**
 * The rows the reader opened, each by the place it stands at
 * (`placeOfInstance`). A row that can open rests closed, so what the reader
 * opened is all there is to keep.
 */
export type Expansion = ReadonlySet<string>;

/**
 * Whether the row of `node` drawn at `instanceKey` is open: the reader opened
 * it at its place, or nothing is under it to close (`collapsed`).
 */
export function isRowOpen(node: OutlineNode, instanceKey: string, expansion: Expansion): boolean {
  return !node.collapsed || expansion.has(placeOfInstance(instanceKey));
}

export function resolveProps(
  node: OutlineNode,
  schema: SchemaIndex,
  opts?: ResolvePropsOptions,
): ResolvedProp[] {
  return resolveVisibleProps(node, schema, opts);
}

/** Resolve a ref prop to a label: its target's name when present, otherwise null. */
function resolveRefLabel(refId: string, schema: SchemaIndex): string | null {
  if (!schema.has(refId)) return null;
  // A ref value is labelled by its target's name (DESIGN.md → Display text).
  return nameIn(schema, refId) || refId;
}

export function formatPropValue(
  value: OutlineNode["props"][string][number],
  schema: SchemaIndex,
): string {
  switch (value.t) {
    case "ref": {
      const resolved = resolveRefLabel(value.v, schema);
      return resolved ?? value.v;
    }
    case "bool":
      return value.v ? "true" : "false";
    case "num":
      return String(value.v);
    case "date":
    case "str":
      return value.v;
    default:
      return JSON.stringify(value);
  }
}
// off-graph: device-local — which rows are open and which nodes show their debug fields are this screen's view of the graph, not facts about it
/**
 * Persisted set of node ids in localStorage — the one storage shape for
 * "which nodes has the user flagged for this?" (expanded rows, per-node debug
 * fields). Callers own the key; this owns the encoding and the failure modes.
 */
export function loadIdSet(key: string): Set<string> {
  try {
    const raw = localStorage.getItem(key);
    if (!hasText(raw)) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((x): x is string => typeof x === "string"));
  } catch {
    return new Set();
  }
}

export function saveIdSet(key: string, ids: Set<string>): void {
  try {
    localStorage.setItem(key, JSON.stringify([...ids]));
  } catch {
    // ignore quota / private mode
  }
}

/** The stored form of an expansion: the places opened. */
const StoredExpansion = Schema.Struct({ open: Schema.Array(Schema.String) });

const decodeStoredExpansion = Schema.decodeUnknownOption(Schema.fromJsonString(StoredExpansion));

/**
 * Where a stored row stands: a place as it is stored, or, for a bare node id,
 * as an older build stored an open node, that node's place in the outline's
 * tree (`placeOfId`). A place always has a separator; an id never.
 */
function storedPlace(key: string, placeOfId: (id: string) => string): string {
  return key.includes("/") ? key : placeOfId(key);
}

/** The expansion stored under `kb-expansion`, or null when it is absent or unreadable. */
function readStoredExpansion(placeOfId: (id: string) => string): Expansion | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(EXPANSION_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!hasText(raw)) return null;
  const stored = Option.getOrNull(decodeStoredExpansion(raw));
  return stored === null ? null : new Set(stored.open.map((key) => storedPlace(key, placeOfId)));
}

/**
 * The expansion kept in storage, shared by every tab: `kb-expansion`, or,
 * while that is absent or unreadable, the legacy `kb-expanded` open ids. A node
 * id stored by an older build is read as the node's tree place (`placeOfId`).
 * A read writes nothing.
 */
export function loadExpansion(placeOfId: (id: string) => string): Expansion {
  return (
    readStoredExpansion(placeOfId) ?? new Set([...loadIdSet(EXPANDED_STORAGE_KEY)].map(placeOfId))
  );
}

/** A tab's changes to its expansion: whether each place it changed is open now. */
export type ExpansionChanges = ReadonlyMap<string, boolean>;

/**
 * Apply `changes` onto the expansion storage holds now, never a snapshot of
 * this tab's: the other rows another tab opened survive as they are. One
 * write, so the stored form is never half-written.
 */
export function saveExpansionChanges(
  changes: ExpansionChanges,
  placeOfId: (id: string) => string,
): void {
  const open = new Set(loadExpansion(placeOfId));
  for (const [place, isOpen] of changes) {
    if (isOpen) open.add(place);
    else open.delete(place);
  }
  try {
    localStorage.setItem(EXPANSION_STORAGE_KEY, JSON.stringify({ open: [...open] }));
  } catch {
    // ignore quota / private mode
  }
}
