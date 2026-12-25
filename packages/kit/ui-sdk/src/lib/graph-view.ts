import { Option, Schema } from "effect";
import type { SchemaIndex } from "./schema";
import type { WireNode } from "@kb/contracts";
import {
  chipTagsOf,
  compareRootOrder,
  hasQueryDef,
  isScaffolding,
  nodeName,
  type NodeLike,
  shownNodeOf,
} from "@kb/model";
import { nameIn } from "./contextual-ref";
import { tagColorOf, tagPalette, type TagPalette } from "./tag-color";
import {
  drawsFields,
  resolveVisibleProps,
  type ResolvePropsOptions,
  type StoredNodes,
} from "./field-visibility";
import { hasText } from "./text";
import { placeOfInstance } from "./instance-key";
import {
  EXPANDED_STORAGE_KEY,
  EXPANSION_STORAGE_KEY,
  WORKSPACE_ROOT_ID,
  type OutlineNode,
  type ResolvedProp,
  type TagBadge,
} from "./types.ts";

/** DISPLAY: the `#tag` chips a row shows (`chipTagsOf`), each with its name and colour. */
function resolveTags(wire: WireNode, byId: Map<string, WireNode>, palette: TagPalette): TagBadge[] {
  return chipTagsOf(wire, (id) => byId.get(id)).map((typeId) => ({
    id: typeId,
    name: nodeName(typeId, (id) => byId.get(id)) || typeId,
    color: tagColorOf(typeId, palette),
  }));
}

/** Nodes that appear in some parent's children list. */
function childIdSet(nodes: WireNode[]): Set<string> {
  const kids = new Set<string>();
  for (const n of nodes) {
    for (const c of n.children) kids.add(c);
  }
  return kids;
}

/**
 * Top-level outline roots: the nodes nested under no other node, but the
 * store's scaffolding (`isScaffolding`), so a top-level tag is a root as any
 * node is (DESIGN-UI.md → Outline editor, "The home outline").
 */
export function forestRootIds(nodes: WireNode[]): string[] {
  const kids = childIdSet(nodes);
  return nodes
    .filter((n) => !kids.has(n.id) && !isScaffolding(n))
    .toSorted(compareRootOrder)
    .map((n) => n.id);
}

/**
 * Whether opening a row of `node` shows anything: the node the row shows (a
 * contextual reference's target) has children, a query or a field to draw,
 * set or not. A row that can open rests closed, so this is its default too
 * (`OutlineNode.collapsed`).
 */
function canOpen(node: NodeLike, nodes: StoredNodes): boolean {
  const shown = shownNodeOf(node, (id) => nodes.get(id));
  return shown.children.length > 0 || hasQueryDef(shown.props) || drawsFields(shown, nodes);
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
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
function sameOutlineNode(a: OutlineNode, b: OutlineNode): boolean {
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

/** Every map `wireToOutlineMap` built of part of a graph: a scope's projection. */
const partialProjections = new WeakSet<ReadonlyMap<string, OutlineNode>>();

/**
 * Whether `map` was projected from part of its graph (a node of `graph` is
 * not in `nodes`), so it is no schema: a definition outside it would be
 * missing (`lib/schema.ts`).
 */
export function isPartialProjection(map: ReadonlyMap<string, OutlineNode>): boolean {
  return partialProjections.has(map);
}

/**
 * The outline view model for `nodes`. Each node's tag chips — names and
 * colours — and whether it can open (`canOpen`; whether a row is open is the
 * reader's, per place: `isRowOpen`) are resolved against
 * `graph`: the whole graph, which is `nodes` itself unless `nodes` is a
 * projection of it (an ontology scope). The outline's structure comes from
 * `nodes`; what the schema means, and the tag palette (`tagPalette`, one
 * palette for the whole workspace), never depend on which content is shown
 * (`lib/schema.ts`).
 *
 * The projection is persistent: a node that projects to the value it had in
 * one of the `previous` maps keeps that object (the first such, in order), so
 * a node's identity changes exactly when what it shows does. That is what
 * lets a reader depend on the nodes it read instead of on the whole map
 * (`stores/graph-read.ts`).
 */
export function wireToOutlineMap(
  nodes: WireNode[],
  graph: readonly WireNode[] = nodes,
  previous: readonly ReadonlyMap<string, OutlineNode>[] = [],
): Map<string, OutlineNode> {
  const byId = new Map(graph.map((n) => [n.id, n]));
  const palette = tagPalette(graph);
  const parentOf = new Map<string, string>();
  for (const n of nodes) {
    for (const c of n.children) parentOf.set(c, n.id);
  }

  const map = new Map<string, OutlineNode>();
  const keep = (next: OutlineNode): void => {
    let kept = next;
    for (const earlier of previous) {
      const before = earlier.get(next.id);
      if (before !== undefined && sameOutlineNode(before, next)) {
        kept = before;
        break;
      }
    }
    map.set(next.id, kept);
  };
  const roots = forestRootIds(nodes);
  const rootSet = new Set(roots);

  keep({
    id: WORKSPACE_ROOT_ID,
    text: "Home",
    parentId: null,
    children: roots,
    collapsed: false,
    props: {},
    createdAt: "",
    updatedAt: "",
    tags: [],
  });

  for (const wire of nodes) {
    // A forest root is in no children list: the workspace is its parent.
    const parentId = parentOf.get(wire.id) ?? (rootSet.has(wire.id) ? WORKSPACE_ROOT_ID : null);
    const tags = resolveTags(wire, byId, palette);
    keep({
      id: wire.id,
      text: wire.text,
      parentId,
      children: [...wire.children],
      collapsed: canOpen(wire, byId),
      props: wire.props,
      createdAt: wire.createdAt,
      updatedAt: wire.updatedAt,
      tags,
    });
  }

  if (nodes !== graph && graph.some((n) => !map.has(n.id))) partialProjections.add(map);
  return map;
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
