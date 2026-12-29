/**
 * The isomorphic node shape every reader is asked of, and the generic,
 * kind-agnostic readers over its props. They are the only place a prop is
 * decoded, so every resolution surface — ontology membership, ref-target
 * constraints, CLI receipts — reads the same bytes the same way.
 */
import { COMMIT_FIELDS, sameValue, SYSTEM_IDS, type NodeId, type PropValue } from "./model.ts";
import { own } from "./own.ts";

/**
 * Structural minimum both `KbNode` and `WireNode` satisfy — the reason one
 * resolver serves backend and browser.
 */
export interface NodeLike {
  readonly id: NodeId;
  readonly text: string;
  readonly props: Readonly<Record<string, readonly PropValue[]>>;
  readonly children: readonly NodeId[];
}

/** Ref values of a multi-valued ref field, in stored order. */
export function refValuesOf(node: Pick<NodeLike, "props"> | undefined, fieldId: string): NodeId[] {
  const refs: NodeId[] = [];
  for (const v of own(node?.props, fieldId) ?? [])
    if (v.t === "ref" && typeof v.v === "string") refs.push(v.v);
  return refs;
}

/** First non-empty str value of a single-valued str field. */
export function strValueOf(
  node: Pick<NodeLike, "props"> | undefined,
  fieldId: string,
): string | null {
  for (const v of own(node?.props, fieldId) ?? []) {
    if (v.t !== "str" || typeof v.v !== "string") continue;
    const trimmed = v.v.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

/**
 * TRUTH READER for the kind slot: the ids a node declares in `sys.f.type`.
 *
 * "n is tagged t", "n is a supertag", "n is a field" are all this one datum —
 * a tag node carries `sys.f.type → sys.tag`, an instance carries
 * `sys.f.type → <tag>`. Every membership / constraint / validity decision must
 * come through here.
 *
 * It is deliberately NOT the same list a UI renders as `#tag` chips: the
 * badge list drops the kind refs (`sys.tag`, `sys.field`) because a chip
 * saying "#tag" on a tag's own page would be nonsense. That is a *display*
 * rule. Reading badges back as truth is what made `sys.f.onto.include`
 * (`targetTag → sys.tag`) resolve to the empty set and the field unfillable.
 */
export function typeRefsOf(node: Pick<NodeLike, "props"> | undefined): NodeId[] {
  return refValuesOf(node, SYSTEM_IDS.typeField);
}

/**
 * What a row was made with, as whoever made it says it: the text and the
 * values it has before anything is written in it (its group's value, what
 * its query asks, the draft it was typed as).
 */
export interface Made {
  readonly text?: string | undefined;
  readonly props?: readonly { readonly field: NodeId; readonly value: PropValue }[] | undefined;
}

/**
 * Whether a row is empty: it has no children, and no text but spaces and no
 * value but its tags, or only what it was `made` with. A tag says something of
 * the words it is on, so beside a text it counts as any value does. The one
 * meaning of it, for a row that goes when it is left empty and for one a paste
 * takes the place of.
 */
export function isEmptyRow(
  node: Pick<NodeLike, "text" | "props" | "children">,
  made: Made = {},
): boolean {
  const isMade = (field: NodeId, value: PropValue) =>
    made.props?.some((one) => one.field === field && sameValue(one.value, value)) === true;
  const blank = node.text.trim() === "";
  return (
    (blank || node.text === made.text) &&
    node.children.length === 0 &&
    Object.entries(node.props).every(
      ([field, values]) =>
        COMMIT_FIELDS.includes(field) ||
        (blank && field === SYSTEM_IDS.typeField) ||
        values.every((value) => isMade(field, value)),
    )
  );
}

/**
 * The tags among `nodes` whose text is `name`, by id: how a reader that
 * knows a tag only by its name (`rule`, `gap`) finds it. Names are not
 * unique, so there may be several.
 */
export function tagIdsNamed(nodes: Iterable<NodeLike>, name: string): Set<NodeId> {
  const ids = new Set<NodeId>();
  for (const node of nodes) {
    if (node.text === name && typeRefsOf(node).includes(SYSTEM_IDS.tag)) ids.add(node.id);
  }
  return ids;
}

/**
 * Whether `node` defines a kind: it is a tag or a field, which other nodes
 * point at (by `sys.f.type`, or as a prop's key), so it is vocabulary they
 * are written in, not one more node to rewrite or merge away.
 */
export function definesKind(node: Pick<NodeLike, "props"> | undefined): boolean {
  return typeRefsOf(node).some((kind) => kind === SYSTEM_IDS.tag || kind === SYSTEM_IDS.field);
}

/**
 * Whether a chip may show `id`: it is a tag, and not a kind itself
 * (`sys.tag`, `sys.field`). One that is gone still has its chip, since the
 * node holds it: nothing shown would hide a value that is there.
 */
export function isChipTag(
  id: NodeId,
  nodeOf: (id: NodeId) => Pick<NodeLike, "props"> | undefined,
): boolean {
  if (id === SYSTEM_IDS.tag || id === SYSTEM_IDS.field) return false;
  const tag = nodeOf(id);
  return tag === undefined || typeRefsOf(tag).includes(SYSTEM_IDS.tag);
}

/**
 * DISPLAY: the tags a node's `#tag` chips show, by id — its kind slot
 * ({@link typeRefsOf}), only the refs a chip may show ({@link isChipTag}).
 * A chip saying "#tag" on a tag's own page would be
 * nonsense, which is the whole reason this list is not the graph: read it
 * back as membership and every supertag looks untagged. The page's chips
 * and an export that writes what a person reads both read this.
 */
export function chipTagsOf(
  node: Pick<NodeLike, "props"> | undefined,
  nodeOf: (id: NodeId) => Pick<NodeLike, "props"> | undefined,
): NodeId[] {
  return typeRefsOf(node).filter((id) => isChipTag(id, nodeOf));
}
