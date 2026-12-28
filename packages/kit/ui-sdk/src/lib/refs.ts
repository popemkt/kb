import {
  descriptionOf,
  closesCycle,
  declaresOptionSet,
  isAcyclicField,
  nodeName,
  refValuesOf,
  targetQueryOf,
  targetTagsOf,
} from "@kb/model";
import { allowedRefsOf } from "./field-type";
import { liveRows, type FieldContext, type SchemaIndex } from "./schema";
import { orderCandidates, type PickerCandidate } from "./picker";
import { recentPicks } from "./picker-recency";
import { recentNodes } from "./recents";
import type { NodeMap, OutlineNode } from "./types";
import { isSysPrefixed, WORKSPACE_ROOT_ID } from "./types";

/**
 * Which nodes a ref picker may offer.
 *
 * One rule, one place. `allowed` is the field node's own declaration
 * (`sys.f.targetTag` / `sys.f.targetQuery`, resolved by lib/field-type), and
 * when a field declares its targets those targets *are* the candidate set —
 * the "hide infrastructure nodes" heuristic below is not entitled to overrule
 * data. That heuristic exists only to keep the seeded ontology out of
 * open-ended search, so it applies only when nothing is declared.
 *
 * Getting this precedence backwards is what made `sys.f.fieldType` unfillable:
 * it declares `#field-type`, whose every member is `sys.ft.*`, so a blanket
 * sys skip left the picker with nothing to offer at all.
 */
function isOfferable(id: string, allowed: Set<string> | null): boolean {
  if (allowed) return allowed.has(id);
  return id !== WORKSPACE_ROOT_ID && !isSysPrefixed(id);
}

/** What a ref field's picker searches, and within which declared set. */
export interface RefSearch {
  /** The field's declared targets, or null when it declares none. */
  readonly allowed: Set<string> | null;
  /** The nodes candidates are drawn from. */
  readonly pool: ReadonlyMap<string, OutlineNode>;
}

/**
 * The one rule for where a ref field's picker looks. A field that declares
 * its targets has an option set, and an option set is schema: its members are
 * offered whatever the outline shows. A field that declares nothing is an open
 * search for a node to point at — navigation, like `[[` — so it searches the
 * outline as shown, and under an ontology scope offers members only
 * (DESIGN-UI.md → Scope is a projection).
 */
export function refSearchOf(context: FieldContext, fieldId: string): RefSearch {
  const allowed = allowedRefsOf(context, fieldId);
  return { allowed, pool: allowed === null ? context.outline : context.schema };
}

/**
 * Which of a ref field's candidates the node holding its value may not take:
 * those whose chain through the field reaches the holder, when the field
 * declares its values never close a cycle (`sys.f.acyclic`). A picker shows
 * them, refused. A value no node holds yet (a query's slot) closes nothing.
 *
 * GAP [[01M39YM7FQ9S231XW8JBA5MG0E]] — only the picker refuses such a value;
 * the commit does not yet.
 */
export function closesCycleOf(
  schema: SchemaIndex,
  fieldId: string,
  holder: string | null,
): (id: string) => boolean {
  if (holder === null || !isAcyclicField(schema.get(fieldId))) return () => false;
  return (id) => closesCycle((ref) => schema.get(ref), fieldId, holder, id);
}

/**
 * Where a node minted from a ref field's picker goes, so that it is one of
 * the field's allowed values the moment it exists: a new option is a child of
 * the field (the children carrier), a new target of a tag-constrained field
 * carries the field's first target tag, and an open field's new target is a
 * top-level node. A field whose targets are a query offers no create: kb
 * cannot mint a node a query is guaranteed to return.
 */
export type RefCreation =
  | { readonly kind: "child"; readonly parentId: string }
  | { readonly kind: "tagged"; readonly tagId: string }
  | { readonly kind: "root" };

export function refCreationOf(context: FieldContext, fieldId: string): RefCreation | null {
  const field = context.schema.get(fieldId);
  if (declaresOptionSet(field)) return { kind: "child", parentId: fieldId };
  const query = targetQueryOf(field);
  if (query !== null && query !== "") return null;
  const [tagId] = targetTagsOf(field);
  if (tagId !== undefined) return { kind: "tagged", tagId };
  return { kind: "root" };
}

type Holder = Pick<OutlineNode, "id" | "props">;

/**
 * How many of the person's nodes hold each id `heldBy` names of them. kb's
 * own nodes (`sys.*`) are not counted, nor what is in Trash: what a picker
 * offers first is the person's vocabulary, not the one kb describes itself
 * with.
 */
function usesOf(nodes: NodeMap, heldBy: (node: Holder) => Iterable<string>): Map<string, number> {
  const uses = new Map<string, number>();
  for (const node of liveRows(nodes)) {
    if (isSysPrefixed(node.id)) continue;
    for (const id of new Set(heldBy(node))) uses.set(id, (uses.get(id) ?? 0) + 1);
  }
  return uses;
}

/**
 * How many of the person's nodes hold each ref value of `fieldId`. A tag is
 * a ref value of the kind field, so the same count serves the tag and field
 * value pickers.
 */
export const refUses = (nodes: NodeMap, fieldId: string): Map<string, number> =>
  usesOf(nodes, (node) => refValuesOf(node, fieldId));

/** How many of the person's nodes hold a value of each field. */
export const fieldUses = (nodes: NodeMap): Map<string, number> =>
  usesOf(nodes, (node) =>
    Object.entries(node.props).flatMap(([id, values]) => (values.length > 0 ? [id] : [])),
  );

/**
 * Where a node is, in a word or two: the name of the node it is under, else
 * its first tag's. None for a top-level node with no tag.
 */
export function placeOf(nodes: NodeMap, id: string): string | undefined {
  const node = nodes.get(id);
  const parentId = node?.parentId ?? WORKSPACE_ROOT_ID;
  const parent =
    parentId === WORKSPACE_ROOT_ID ? "" : nodeName(parentId, (other) => nodes.get(other));
  return parent === "" ? node?.tags.find((tag) => tag.state === "live")?.name : parent;
}

/**
 * Every node of a map that is not in Trash as a picker candidate, in label
 * order. Sorting is the expensive half of a candidate list, and it depends on
 * the map alone, so it is derived once per map identity and shared by every
 * picker that reads it.
 */
const labelOrdered = new WeakMap<ReadonlyMap<string, OutlineNode>, readonly PickerCandidate[]>();

function candidatesInLabelOrder(
  nodes: ReadonlyMap<string, OutlineNode>,
): readonly PickerCandidate[] {
  const cached = labelOrdered.get(nodes);
  if (cached !== undefined) return cached;
  // A node is offered by its name, its title read plain (DESIGN.md →
  // Display text), so a pick writes words, not markup, into its label.
  const nodeOf = (id: string) => nodes.get(id);
  const place = (id: string) => placeOf(nodes, id);
  const all = liveRows(nodes).map((n) => ({
    id: n.id,
    label: nodeName(n.id, nodeOf),
    hint: descriptionOf(n),
    place,
  }));
  const sorted = all.toSorted((a, b) => a.label.localeCompare(b.label));
  labelOrdered.set(nodes, sorted);
  return sorted;
}

/**
 * The nodes of `nodes` a node picker may offer, as picker candidates, in
 * label order — the candidate source every node picker shares, the pickers
 * that make a reference through `referenceCandidates`. Matching and
 * ranking against a query are the engine's (`pickerRows`, lib/picker).
 *
 * The declared constraint is an *input*, applied before the engine ranks and
 * limits. Post-filtering an already-limited list was the other half of the
 * bug `isOfferable` describes: an allowed node that ranked 13th disappeared.
 * Filtering keeps the shared label order, which is stable, so it is the order
 * the offered set alone would sort to.
 */
export function nodeCandidates(
  nodes: ReadonlyMap<string, OutlineNode>,
  options: { allowed?: Set<string> | null; exclude?: (id: string) => boolean } = {},
): PickerCandidate[] {
  const { allowed = null, exclude } = options;
  return candidatesInLabelOrder(nodes).filter(
    (c) => isOfferable(c.id, allowed) && exclude?.(c.id) !== true,
  );
}

/** `nodeId` and every node above it in `nodes`, nearest first. */
export function selfAndAbove(nodes: NodeMap, nodeId: string): Set<string> {
  const held = new Set<string>();
  let id: string | null = nodeId;
  while (id !== null && !held.has(id)) {
    held.add(id);
    id = nodes.get(id)?.parentId ?? null;
  }
  return held;
}

/** What the pickers that make a reference remember their picks under (`notePick`). */
export const REFERENCE_PICKS = "reference";

/**
 * The nodes a reference made in the node `from` may point at. With nothing
 * typed the ones referenced lately lead, then those the outline last stood
 * at (Recent), but neither `from` nor a node it is under: a person writing
 * in a page does not mean the page.
 */
export function referenceCandidates(nodes: NodeMap, from: string | null): PickerCandidate[] {
  const here = from === null ? new Set<string>() : selfAndAbove(nodes, from);
  return orderCandidates(nodeCandidates(nodes), {
    recent: [...recentPicks(REFERENCE_PICKS), ...recentNodes()].filter((id) => !here.has(id)),
  });
}

/** The reference token a `[[` pick inserts. */
export function formatRefToken(id: string, label: string): string {
  const clean = label.replace(/[[\]]/g, "").trim() || id;
  return `[[${id}|${clean}]]`;
}

/** Detect open `[[query` at cursor for autocomplete UI. */
export function openRefQuery(
  text: string,
  cursor: number,
): { start: number; query: string } | null {
  const before = text.slice(0, cursor);
  const m = before.match(/\[\[([^\][]*?)$/);
  if (!m) return null;
  return {
    start: before.length - m[0].length,
    query: m[1] ?? "",
  };
}
