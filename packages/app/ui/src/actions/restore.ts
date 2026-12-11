/**
 * History as invocations: the actions that take the graph from one state back
 * to another. Undo records these rather than a snapshot, so a restore is
 * written by the same actions every other edit is — actions remain the one
 * writer, and the server derives every rank a restore implies.
 *
 * Both states are whole graphs; each is read through one index
 * (`IndexedNodes`), never scanned per node it places.
 */
import type { WireNode } from "@kb/contracts";
import { IndexedNodes, type NodeGraph } from "@kb/model";
import type { PropValue } from "@kb/ui-sdk";

function propEntries(node: WireNode): Array<{ field: string; value: PropValue }> {
  return Object.entries(node.props).flatMap(([field, values]) =>
    values.map((value) => ({ field, value })),
  );
}

/** Each id's first index in `ids`: what `findIndex` answers, for every id at once. */
function firstIndexes(ids: readonly string[]): Map<string, number> {
  const indexes = new Map<string, number>();
  ids.forEach((id, index) => {
    if (!indexes.has(id)) indexes.set(id, index);
  });
  return indexes;
}

/** `cache`'s value for `key`, made the first time it is asked for. */
function cached<K, V>(cache: Map<K, V>, key: K, make: () => V): V {
  let value = cache.get(key);
  if (value === undefined) {
    value = make();
    cache.set(key, value);
  }
  return value;
}

/** A node's parent in a graph: an id, or null for a forest root. */
const parentIn = (graph: NodeGraph, id: string): string | null => graph.parentOf(id) ?? null;

/** The ids of a sibling group, in order (the roots in visible order). */
function groupIds(graph: NodeGraph, parent: string | null): string[] {
  const slots = graph.slots(parent);
  return Array.from({ length: slots.length }, (_, i) => slots.at(i)?.id ?? []).flat();
}

/** How many ancestors a node has in a graph. */
function depthIn(graph: NodeGraph, id: string): number {
  let count = 0;
  for (let parent = parentIn(graph, id); parent !== null; parent = parentIn(graph, parent)) {
    count += 1;
  }
  return count;
}

/**
 * Where a node sits in a graph, as action input: its parent (null: a root)
 * and its index in that sibling group. Restoring by position is how history
 * puts a node back; the rank it implies is the server's to derive, like any
 * other placement. Each group's positions are found once.
 */
function placements(graph: NodeGraph): (id: string) => { parent: string | null; position: number } {
  const positions = new Map<string | null, Map<string, number>>();
  return (id) => {
    const parent = parentIn(graph, id);
    const position = cached(positions, parent, () => firstIndexes(groupIds(graph, parent))).get(id);
    return { parent, position: position ?? -1 };
  };
}

/**
 * Each node's place in `graph`, as seen from `other`: its parent, and its
 * index among the siblings that share that parent in both graphs (a child id
 * `other` lists counts, as a node of it does). Counting only the shared
 * siblings is what keeps a neighbour's move from reading as this node's
 * move. Each group's shared siblings are counted once.
 */
function placeKeys(graph: NodeGraph, other: NodeGraph): (id: string) => string {
  const shared = new Map<string | null, Map<string, number>>();
  const isShared = (id: string, parent: string | null): boolean =>
    (other.has(id) || other.parentOf(id) !== undefined) && parentIn(other, id) === parent;
  return (id) => {
    const parent = parentIn(graph, id);
    const indexes = cached(shared, parent, () =>
      firstIndexes(groupIds(graph, parent).filter((member) => isShared(member, parent))),
    );
    return `${parent ?? ""}#${indexes.get(id) ?? -1}`;
  };
}

/** Build inverse invocations from two graph states; actions remain the one writer. */
export function restoreInvocations(
  from: WireNode[],
  to: WireNode[],
): Array<{ id: string; input: unknown }> {
  const fromById = new Map(from.map((node) => [node.id, node]));
  const toById = new Map(to.map((node) => [node.id, node]));
  const actions: Array<{ id: string; input: unknown }> = [];
  const removed = from.filter((node) => !toById.has(node.id));
  const removedIds = new Set(removed.map((node) => node.id));
  // Clear properties while their field definitions still resolve. Keep the
  // deletes ahead of the placement writes so positions count surviving siblings.
  for (const node of from) {
    if (removedIds.has(node.id)) continue;
    const unsetProps = Object.keys(node.props)
      .filter((field) => removedIds.has(field))
      .map((field) => ({ field }));
    if (unsetProps.length > 0) {
      actions.push({ id: "node.update", input: { id: node.id, unsetProps } });
    }
  }
  for (const node of removed) {
    actions.push({ id: "node.delete", input: { id: node.id } });
  }
  const fromGraph = IndexedNodes.of(from);
  const toGraph = IndexedNodes.of(to);
  const placementIn = placements(toGraph);
  const missing = to.filter((node) => !fromById.has(node.id));
  // Shallowest first, and left to right within a group, so each position is
  // counted over siblings that are already back.
  const restoreOrder = missing
    .map((node) => ({ node, depth: depthIn(toGraph, node.id), ...placementIn(node.id) }))
    .toSorted((a, b) => a.depth - b.depth || a.position - b.position);
  for (const { node, parent, position } of restoreOrder) {
    actions.push({
      id: "node.add",
      input: {
        id: node.id,
        text: node.text,
        props: propEntries(node),
        parent,
        position,
      },
    });
  }
  const placeInFrom = placeKeys(fromGraph, toGraph);
  const placeInTo = placeKeys(toGraph, fromGraph);
  for (const target of to) {
    const current = fromById.get(target.id);
    if (!current) continue;
    // Content and place, not rank: a rank is how the store encodes a place,
    // and it may settle ranks on any commit, so a node whose only difference
    // is a rank the store rewrote has nothing for history to restore.
    const { order: _was, ...was } = current;
    const { order: _is, ...is } = target;
    const moved = placeInFrom(target.id) !== placeInTo(target.id);
    if (!moved && JSON.stringify(was) === JSON.stringify(is)) continue;
    // One node.update, which removes before it adds: a restore is one
    // transaction, like every other replacement.
    const unsetProps = Object.keys(current.props)
      .filter((field) => !removedIds.has(field))
      .map((field) => ({ field }));
    const setProps = propEntries(target);
    actions.push({
      id: "node.update",
      input: {
        id: target.id,
        text: target.text,
        ...(unsetProps.length > 0 ? { unsetProps } : {}),
        ...(setProps.length > 0 ? { setProps } : {}),
        ...placementIn(target.id),
      },
    });
  }
  return actions;
}
