/**
 * History as invocations: the actions that take the graph from one state back
 * to another. Undo records these rather than a snapshot, so a restore is
 * written by the same actions every other edit is — actions remain the one
 * writer, and the server derives every rank a restore implies.
 *
 * Both states are the part of the graph the write could change
 * (`StoreState.around`): in it a node stands under the parent it has in the
 * graph, and among all its siblings where one of them moved. Each is read
 * through one index (`IndexedNodes`), never scanned per node it places.
 */
import type { WireNode } from "@kb/contracts";
import {
  IndexedNodes,
  LOCK_PEOPLE,
  SYSTEM_IDS,
  TRASH_FIELDS,
  placedLocksOf,
  trashRootOf,
  type NodeGraph,
  type PropEntry,
} from "@kb/model";
import { isSeedChoiceId } from "@kb/seed";
import type { PropValue } from "@kb/ui-sdk";
import { placedAmong, type HistoryAction } from "@/lib/history-action";

const saysSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The values of `values` that `others` does not hold. */
const without = (values: readonly PropValue[], others: readonly PropValue[]): PropValue[] =>
  values.filter((value) => !others.some((other) => saysSame(value, other)));

/**
 * What gives `from`'s node the props of `to`'s: the values that differ, each
 * by itself, so another value the field has gained since stays. A field whose
 * values would come back in another order is written whole. The fields `gone`
 * removes are cleared already, and the fields `left` are not the gesture's.
 */
function propEdits(
  from: WireNode,
  to: WireNode,
  gone: ReadonlySet<string>,
  left: readonly string[],
): { unsetProps?: Array<{ field: string; value?: PropValue }>; setProps?: PropEntry[] } {
  if (saysSame(from.props, to.props)) return {};
  const unsetProps: Array<{ field: string; value?: PropValue }> = [];
  const setProps: PropEntry[] = [];
  for (const field of new Set([...Object.keys(from.props), ...Object.keys(to.props)])) {
    if (left.includes(field)) continue;
    const was = from.props[field] ?? [];
    const is = to.props[field] ?? [];
    if (saysSame(was, is)) continue;
    const [lost, gained] = [without(was, is), without(is, was)];
    const whole = !saysSame([...without(was, lost), ...gained], is);
    if (whole) unsetProps.push({ field });
    else if (!gone.has(field)) unsetProps.push(...lost.map((value) => ({ field, value })));
    setProps.push(...(whole ? is : gained).map((value) => ({ field, value })));
  }
  return {
    ...(unsetProps.length > 0 ? { unsetProps } : {}),
    ...(setProps.length > 0 ? { setProps } : {}),
  };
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

/** Where a node sits: its place as action input, and the group its position is counted over. */
interface Placement {
  readonly place: { readonly parent: string | null; readonly position: number };
  readonly among: readonly string[];
}

/** What a node that stays where it is is given. */
const UNMOVED: Partial<Placement> = {};

/**
 * Where a node sits in a graph: its parent (null: a root) and its index in
 * that sibling group. Restoring by position is how history puts a node back;
 * the rank it implies is the server's to derive, like any other placement.
 * Each group is read once, and shared by what is placed in it.
 */
function placements(graph: NodeGraph): (id: string) => Placement {
  const groups = new Map<
    string | null,
    { readonly ids: readonly string[]; readonly positions: Map<string, number> }
  >();
  return (id) => {
    const parent = parentIn(graph, id);
    const { ids, positions } = cached(groups, parent, () => {
      const found = groupIds(graph, parent);
      return { ids: found, positions: firstIndexes(found) };
    });
    return { place: { parent, position: positions.get(id) ?? -1 }, among: ids };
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

/**
 * Lock changes replay as lock actions, never as a raw `sys.f.lock` write:
 * a person's entry is locked back with `node.lock` or released with
 * `node.unlock`. A change to an extension-held entry is left to the generic
 * path so the commit's lock refusal says why undo cannot replay it.
 */
function nonPeopleEntries(entries: ReturnType<typeof placedLocksOf>): string {
  return JSON.stringify(entries.filter((entry) => entry.holder !== LOCK_PEOPLE));
}

/** What a lock diff replays as: lock actions, and the field the node.update must leave alone. */
function lockRestore(
  from: WireNode,
  to: WireNode,
): {
  readonly left: string[];
  readonly actions: HistoryAction[];
} {
  const fromEntries = placedLocksOf(from);
  const toEntries = placedLocksOf(to);
  if (nonPeopleEntries(fromEntries) !== nonPeopleEntries(toEntries)) {
    return { left: [], actions: [] };
  }
  if (saysSame(from.props[SYSTEM_IDS.lockField], to.props[SYSTEM_IDS.lockField])) {
    return { left: [], actions: [] };
  }
  const before = fromEntries.find((entry) => entry.holder === LOCK_PEOPLE);
  const target = toEntries.find((entry) => entry.holder === LOCK_PEOPLE);
  const actions: HistoryAction[] = [];
  type Entry = (typeof fromEntries)[number];
  // Named fields can be subtracted individually. Narrowing all values must
  // release that part first and then restore the named scope.
  const diff = (
    id: "node.unlock" | "node.lock",
    entry: Entry | undefined,
    other: Entry | undefined,
  ) => {
    if (entry === undefined) return;
    const parts = entry.parts.filter((part) => other?.parts.includes(part) !== true);
    let fields = entry.fields;
    if (entry.parts.includes("values") && other?.parts.includes("values") === true) {
      fields = entry.fields.filter((field) => !other.fields.includes(field));
      if (entry.fields.length === 0 && other.fields.length > 0) parts.push("values");
      if (fields.length > 0 && (other.fields.length > 0 || id === "node.lock"))
        parts.push("values");
    }
    if (parts.length > 0)
      actions.push({
        id,
        input: {
          id: to.id,
          parts,
          ...(fields.length > 0 && parts.includes("values") ? { fields: [...fields] } : {}),
        },
      });
  };
  diff("node.unlock", before, target);
  diff("node.lock", target, before);
  return { left: [SYSTEM_IDS.lockField], actions };
}

function restoreInput(
  current: WireNode,
  target: WireNode,
  removedIds: ReadonlySet<string>,
  left: readonly string[],
  place: { readonly parent?: string | null; readonly position?: number } | undefined,
): Record<string, unknown> {
  return {
    ...(current.text === target.text ? {} : { text: target.text, expectedText: current.text }),
    ...propEdits(current, target, removedIds, left),
    ...place,
  };
}

/**
 * Build inverse invocations from two graph states; actions remain the one
 * writer. Each says only what differs, a node's text, its props or its place,
 * so what someone else has changed of it since stays; a node that went is put
 * back whole, with what went from under it (`node.putBack`). What the commit
 * wrote for itself is not the gesture's to take back: a seed choice stays, and
 * where a node was, written as it goes into Trash and cleared as it leaves,
 * the commit writes again.
 */
export function restoreInvocations(from: WireNode[], to: WireNode[]): HistoryAction[] {
  const fromById = new Map(from.map((node) => [node.id, node]));
  const toById = new Map(to.map((node) => [node.id, node]));
  const isMissing = (id: string | null): boolean =>
    id !== null && toById.has(id) && !fromById.has(id);
  const actions: HistoryAction[] = [];
  const removed = from.filter((node) => !toById.has(node.id) && !isSeedChoiceId(node.id));
  const removedIds = new Set(removed.map((node) => node.id));
  // Clear properties while their field definitions still resolve. Keep the
  // deletes ahead of the placement writes so positions count surviving
  // siblings, and what is put back ahead of the values and places that need it.
  for (const node of from) {
    if (removedIds.has(node.id)) continue;
    const unsetProps = Object.keys(node.props)
      .filter((field) => removedIds.has(field))
      .map((field) => ({ field }));
    if (unsetProps.length > 0) {
      actions.push({ id: "node.update", input: { id: node.id, unsetProps } });
    }
  }
  // A delete takes everything under it, rows added there since included, so
  // what stays steps out first; its own place is given to it below.
  for (const child of removed.flatMap((node) => node.children)) {
    if (toById.has(child)) actions.push({ id: "node.update", input: { id: child, parent: null } });
  }
  for (const node of removed) {
    actions.push({ id: "node.delete", input: { id: node.id } });
  }
  const fromGraph = IndexedNodes.of(from);
  const toGraph = IndexedNodes.of(to);
  const placementIn = placements(toGraph);
  const missing = to.filter((node) => !fromById.has(node.id));
  // Left to right, so each position is counted over siblings that are already back.
  const tops = missing
    .filter((node) => !isMissing(parentIn(toGraph, node.id)))
    .map((node) => ({ node, ...placementIn(node.id) }))
    .toSorted((x, y) => x.place.position - y.place.position);
  for (const { node, place, among } of tops) {
    const nodes = [node];
    const seen = new Set([node.id]);
    // The list grows as it is walked: each node is followed by what was under it.
    for (const above of nodes) {
      for (const id of above.children) {
        const child = isMissing(id) ? toById.get(id) : undefined;
        if (child === undefined || seen.has(id)) continue;
        seen.add(id);
        nodes.push(child);
      }
    }
    actions.push(placedAmong({ id: "node.putBack", input: { nodes, ...place } }, among));
  }
  const placeInFrom = placeKeys(fromGraph, toGraph);
  const placeInTo = placeKeys(toGraph, fromGraph);
  // A row a sibling was moved past has another index, but its own rank still: it was not moved.
  const passed = (was: WireNode, is: WireNode): boolean =>
    was.order !== undefined &&
    was.order === is.order &&
    parentIn(fromGraph, was.id) === parentIn(toGraph, is.id);
  const crossed = (id: string): boolean =>
    (trashRootOf(fromGraph, id) === undefined) !== (trashRootOf(toGraph, id) === undefined);
  for (const target of to) {
    const current = fromById.get(target.id);
    if (!current) continue;
    const moved = placeInFrom(target.id) !== placeInTo(target.id) && !passed(current, target);
    const { place, among } = moved ? placementIn(target.id) : UNMOVED;
    const lockReplay = lockRestore(current, target);
    const input = restoreInput(
      current,
      target,
      removedIds,
      [...(crossed(target.id) ? TRASH_FIELDS : []), ...lockReplay.left],
      place,
    );
    for (const action of lockReplay.actions) actions.push(placedAmong(action, among));
    if (Object.keys(input).length === 0) continue;
    // One node.update, which removes before it adds: a restore is one
    // transaction, like every other replacement.
    actions.push(placedAmong({ id: "node.update", input: { id: target.id, ...input } }, among));
  }
  return actions;
}
