/**
 * What a node write means over a graph, stated once for every writer: core's
 * `node.add`, `node.addTree`, `node.update` and `node.putBack`, a view
 * proposal, and a family planning its own write (a canvas import, a day's
 * missing periods, days' untag interceptor). It is pure — a graph in, the
 * graph or the props out — so a planner with no services (a capture target,
 * an interceptor) reads the very answer the action writes, never an
 * approximation of it.
 *
 * A prop edit is `node.update`'s: the unsets first (a field's every value, or
 * the values equal to the one named), then the sets, where a single-valued
 * field's first set replaces what it held and a later one in the same edit
 * adds; a reference the field holds already is there once (`withValue`).
 */
import { cardinalityOf } from "./field-type.ts";
import { withValue } from "./field-value.ts";
import { isUnder } from "./forest.ts";
import { SYSTEM_IDS, type KbNode, type NodeId, type PropValue } from "./model.ts";
import type { NodeGraph } from "./node-graph.ts";
import { rankForInsert, type SiblingGroups } from "./order.ts";
import { present } from "./present.ts";
import { ResolveError, resolveFieldIn, resolveTagIn } from "./resolve.ts";
import { typeRefsOf } from "./node-like.ts";
import { trashRootOf } from "./trash.ts";

/** One value set on a field, the field by name or id. */
export interface PropEntry {
  field: string;
  value: PropValue;
}

/** One unset: the field's every value, or only those equal to `value`. */
interface PropUnset {
  readonly field: string;
  readonly value?: unknown;
}

/** What `node.update` edits of a node's props. */
export interface PropEdits {
  readonly setProps?: readonly PropEntry[] | undefined;
  readonly unsetProps?: readonly PropUnset[] | undefined;
}

/**
 * Write `entries` into `props`, fields resolved in `nodes`. What "set" means
 * is the field's to say: a many-valued field gains the value, and a
 * `cardinality: one` field has it replaced, in the same write. Two values
 * for one single-valued field in one call still land both, and
 * `txIntegrityError` refuses that, since it names two values for one slot.
 */
function applyProps(
  nodes: NodeGraph,
  props: Map<NodeId, PropValue[]>,
  entries: readonly PropEntry[],
): void {
  const replaced = new Set<NodeId>();
  for (const e of entries) {
    const fieldId = resolveFieldIn(nodes, e.field);
    const single = cardinalityOf(nodes.get(fieldId)?.props, (id) => nodes.get(id)) === "one";
    const held = single && !replaced.has(fieldId) ? [] : (props.get(fieldId) ?? []);
    if (single) replaced.add(fieldId);
    props.set(fieldId, withValue(held, e.value));
  }
}

/**
 * The props `node` holds under `edits`, fields resolved in `nodes`, the
 * graph `node` sits in; `node` is left as it was.
 */
export function editedProps(
  nodes: NodeGraph,
  node: { readonly id: NodeId; readonly props: Readonly<Record<NodeId, readonly PropValue[]>> },
  edits: PropEdits,
): Record<NodeId, PropValue[]> {
  const held = new Map(Object.entries(node.props).map(([field, values]) => [field, [...values]]));
  for (const u of edits.unsetProps ?? []) {
    const fieldId = resolveFieldIn(nodes, u.field);
    const kept =
      u.value === undefined
        ? []
        : (held.get(fieldId) ?? []).filter((pv) => JSON.stringify(pv) !== JSON.stringify(u.value));
    if (kept.length === 0) held.delete(fieldId);
    else held.set(fieldId, kept);
  }
  // Remove old values before adding replacements in the same update.
  if (edits.setProps) applyProps(nodes, held, edits.setProps);
  return Object.fromEntries(held);
}

/** A declaration may extend an add or a change of tags in the same plan.
 * The next declaration sees the values and rows its predecessors supplied. */
export type OnTagged = (input: {
  ownFields: readonly NodeId[];
  nodes: NodeGraph;
  node: KbNode;
  parent: NodeId | undefined;
  gained: readonly NodeId[];
  before: KbNode | undefined;
  source: "add" | "update" | "import";
}) => { node: KbNode; written?: readonly NodeId[]; deletes?: readonly NodeId[] };

export interface TagRules {
  readonly ownFields: readonly NodeId[];
  readonly onTagged: readonly OnTagged[];
}

function tagged(
  nodes: NodeGraph,
  node: KbNode,
  parent: NodeId | undefined,
  rules: TagRules,
  { source, before }: { source: "add" | "import" | "update"; before?: KbNode },
) {
  const written: NodeId[] = [];
  const deletes: NodeId[] = [];
  const held = new Set(typeRefsOf(before));
  if (before) {
    const initial = typeRefsOf(node);
    if (initial.length === held.size && initial.every((id) => held.has(id)))
      return { node, written, deletes };
  }
  for (const extend of rules.onTagged) {
    const gained = typeRefsOf(node).filter((id) => !held.has(id));
    const change = extend({
      nodes,
      parent,
      node,
      gained,
      before,
      source,
      ownFields: rules.ownFields,
    });
    node = change.node;
    if (change.written) written.push(...change.written);
    if (change.deletes) deletes.push(...change.deletes);
  }
  return { node, written, deletes };
}

export function projectPropEdits(
  nodes: NodeGraph,
  node: KbNode,
  edits: PropEdits & { readonly text?: string | undefined },
  at: string,
  rules: TagRules,
) {
  const props = editedProps(nodes, node, edits);
  const draft = { ...node, text: edits.text ?? node.text, props, updatedAt: at };
  return tagged(nodes, draft, nodes.parentOf(node.id), rules, {
    source: "update",
    before: node,
  });
}

/**
 * The rank a node takes when it is placed at `position` in the sibling group
 * under `parent` (the forest roots when null), read from `groups` — the state
 * before the placement, which is why the node itself is excluded. The one
 * owner of the answer is `@kb/model`'s `rankForInsert`; the store's commit
 * settles it again against whatever it merges into.
 */
export function placedRank(
  groups: SiblingGroups<KbNode>,
  parent: NodeId | null,
  node: KbNode,
  position: number | undefined,
): string {
  const siblings = groups.slots(parent, node.id);
  return rankForInsert(siblings, position ?? siblings.length, node.order);
}

/** Where a move puts a node: under `parent`, or at the top level for null, at `position` there (the end without one). */
interface NodePlace {
  readonly parent: NodeId | null;
  readonly position?: number | undefined;
}

/**
 * What a move means, stated once: `node`, as it becomes, leaves every list
 * that names it and joins the group at its new place, with the rank that place
 * implies (`placedRank`), written into `nodes`. A node placed where it is only
 * changes its position there. It returns the ids it wrote, the node last. It
 * throws {@link ResolveError}, and a refused move writes nothing.
 */
export function planNodeMove(
  nodes: NodeGraph,
  node: KbNode,
  { parent, position }: NodePlace,
  at: string,
): NodeId[] {
  const { id } = node;
  if (parent !== null && !nodes.has(parent)) {
    throw new ResolveError("not_found", `node not found: ${parent}`, { id: parent });
  }
  if (parent !== null && isUnder(nodes, parent, id)) {
    throw new ResolveError(
      "invalid_move",
      `cannot move ${id} under itself or its own descendant ${parent}`,
      { id, parent },
    );
  }
  const order = placedRank(nodes, parent, node, position);
  const lists = nodes.parentsOf(id);
  for (const list of lists) {
    const children = list.children.filter((child) => child !== id);
    nodes.put({ ...list, children, updatedAt: at });
  }
  // Filed before it is put, so the node never passes through the roots.
  if (parent !== null) nodes.insertChild(parent, id, position, at);
  nodes.put({ ...node, order, updatedAt: at });
  return [...lists.map((list) => list.id), ...(parent === null ? [] : [parent]), id];
}

/**
 * What one add says, whoever says it: `node.add`'s input, its props as
 * values of the model, and its place decided: under `parent`, or at the
 * top level without one.
 */
export interface NodeAddPlanInput {
  readonly source?: "import" | undefined;
  readonly text: string;
  readonly props?: readonly PropEntry[] | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly parent?: NodeId | undefined;
  readonly position?: number | undefined;
}

/**
 * What one add means, stated once: the new node, and its parent with the
 * child filed in, written into `nodes` (checked, not stored). It returns the
 * ids it wrote; reading them back from `nodes` gives the upserts. It throws
 * {@link ResolveError}, and a refused add writes nothing; the effects below
 * lift it into a `DomainError`.
 */
export function planNodeAdd(
  nodes: NodeGraph,
  input: NodeAddPlanInput,
  id: NodeId,
  at: string,
  rules: TagRules,
): { node: KbNode; written: NodeId[] } {
  if (nodes.has(id)) {
    throw new ResolveError("ambiguous", `node id already exists: ${id}`, { id });
  }

  const held = new Map<NodeId, PropValue[]>();
  if (input.props) applyProps(nodes, held, input.props);
  const parentId = input.parent;
  const tags = (input.tags ?? []).map((name) => resolveTagIn(nodes, name));
  const types = tags.reduce(
    (refs, tag) => withValue(refs, { t: "ref", v: tag }),
    held.get(SYSTEM_IDS.typeField) ?? [],
  );
  if (types.length > 0) held.set(SYSTEM_IDS.typeField, types);
  const draft: KbNode = {
    id,
    text: input.text,
    props: Object.fromEntries(held),
    children: [],
    createdAt: at,
    updatedAt: at,
  };
  if (parentId !== undefined && !nodes.has(parentId)) {
    throw new ResolveError("not_found", `node not found: ${parentId}`, { id: parentId });
  }
  draft.order = placedRank(nodes, parentId ?? null, draft, input.position);
  const { node, written } = tagged(nodes, draft, parentId, rules, {
    source: input.source ?? "add",
  });
  written.push(id);
  if (parentId !== undefined) written.push(parentId);
  // Filed before it is put, so the node never passes through the roots.
  if (parentId !== undefined) nodes.insertChild(parentId, id, input.position, at);
  nodes.put(node);
  return { node, written };
}

/** What putting a node back says: the node and what was under it as a store held them, and its place. */
interface NodePutBackPlanInput {
  /** The node, then each node that was under it, in any order. */
  readonly nodes: readonly KbNode[];
  readonly parent?: NodeId | undefined;
  readonly position?: number | undefined;
}

/** The node each of the nodes put back goes under, and the one of them it follows there. */
type PutBackPlaces = ReadonlyMap<
  NodeId,
  { readonly parent: NodeId | null; readonly after?: NodeId | undefined }
>;

/** Where each of `held` goes, by its own lists, `top` under `parent` and each after the one it is under. */
function putBackPlaces(
  held: ReadonlyMap<NodeId, KbNode>,
  top: NodeId,
  parent: NodeId | null,
): PutBackPlaces {
  const places = new Map<NodeId, { parent: NodeId | null; after?: NodeId | undefined }>([
    [top, { parent }],
  ]);
  // Each node placed is read in its turn, so this grows as it is walked.
  for (const id of places.keys()) {
    let after: NodeId | undefined;
    for (const child of held.get(id)?.children ?? []) {
      if (!held.has(child) || places.has(child)) continue;
      places.set(child, { parent: id, after });
      after = child;
    }
  }
  const loose = [...held.keys()].find((id) => !places.has(id));
  if (loose !== undefined)
    throw new ResolveError("invalid_input", `node ${loose} is not under ${top}`, { id: loose });
  return places;
}

/**
 * What putting a node back means, stated once: the first of `input.nodes` at
 * its place, and under it the others as their own lists say, each whole,
 * with its dates and the keys this kb does not know. They are what a store
 * held, so nothing is worked out of them as an add does (a field by its
 * name, a parent's child tags, what a tag fills). A child that is not among
 * them is left out of the list that names it: it is gone, or stands
 * somewhere else and is moved back by a write of its own.
 *
 * One of them that is in Trash was kept when the rest went, or someone put it
 * there. It is moved out to the place it is given, as it stands: what it holds
 * by now stays, and what is under it by now comes with it.
 *
 * It answers every id that is back, the nodes among them it put back as they
 * were given, and every id it wrote into `nodes`. It throws
 * {@link ResolveError}, and a refused one writes nothing.
 */
export function planNodePutBack(
  nodes: NodeGraph,
  input: NodePutBackPlanInput,
  at: string,
): { back: NodeId[]; putBack: KbNode[]; written: NodeId[] } {
  const { parent, position } = input;
  const held = new Map(input.nodes.map((node) => [node.id, node]));
  const [top] = input.nodes;
  if (top === undefined || held.size < input.nodes.length) {
    throw new ResolveError("invalid_input", "a node to put back is given once");
  }
  /** Those of them that are in Trash. */
  const standing = new Set([...held.keys()].filter((id) => nodes.has(id)));
  const taken = [...standing].find((id) => trashRootOf(nodes, id) === undefined);
  if (taken !== undefined)
    throw new ResolveError("ambiguous", `node id already exists: ${taken}`, { id: taken });
  if (parent !== undefined && !nodes.has(parent)) {
    throw new ResolveError("not_found", `node not found: ${parent}`, { id: parent });
  }
  const places = putBackPlaces(held, top.id, parent ?? null);

  const putBack: KbNode[] = [];
  const written = new Set<NodeId>();
  // Each after the node it is under, which is there by then.
  for (const [id, { parent: under, after }] of places) {
    const list = (under === null ? undefined : nodes.get(under)?.children) ?? [];
    const index = after === undefined ? 0 : list.indexOf(after) + 1;
    const place = { parent: under, position: id === top.id ? position : index };
    if (standing.has(id)) {
      if (nodes.parentOf(id) === under) continue;
      const stands = present(nodes.get(id), "a node in Trash is there");
      for (const wrote of planNodeMove(nodes, stands, place, at)) written.add(wrote);
      continue;
    }
    const given = present(held.get(id), "a node to put back is given");
    const node: KbNode = {
      ...given,
      // Those in Trash come into the list as they are moved there.
      children: given.children.filter(
        (child) => places.get(child)?.parent === id && !standing.has(child),
      ),
      ...(id === top.id ? { order: placedRank(nodes, under, given, position) } : {}),
    };
    // Filed before it is put, so the node never passes through the roots. The list of one put back names it already.
    if (under !== null && (id === top.id || standing.has(under))) {
      nodes.insertChild(under, id, place.position, at);
      written.add(under);
    }
    nodes.put(node);
    putBack.push(node);
    written.add(id);
  }
  return { back: [...places.keys()], putBack, written: [...written] };
}
