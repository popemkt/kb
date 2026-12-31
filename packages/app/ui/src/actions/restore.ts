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
import { lockRecords } from "@kb/bundled";
import type { ActionRequest, WireNode } from "@kb/contracts";
import {
  COMMIT_FIELDS,
  IndexedNodes,
  TRASH_FIELDS,
  trashRootOf,
  walkUp,
  type Made,
  type NodeGraph,
  type PropEntry,
  writtenIn,
  type Written,
} from "@kb/model";
import { isSeedChoiceId } from "@kb/seed";
import type { PropValue } from "@kb/ui-sdk";
import { pruneRow } from "@/actions/plan";
import type { HistoryDirection } from "@/lib/history-action";

const saysSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** The values of `values` that `others` does not hold. */
const without = (values: readonly PropValue[], others: readonly PropValue[]): PropValue[] =>
  values.filter((value) => !others.some((other) => saysSame(value, other)));

/**
 * What gives `from`'s node the props of `to`'s: the values that differ, each
 * by itself, so another value the field has gained since stays. A field whose
 * values would come back in another order is written whole. The fields `left`
 * are not the gesture's.
 */
function propEdits(
  from: WireNode,
  to: WireNode,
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
    unsetProps.push(...(whole ? [{ field }] : lost.map((value) => ({ field, value }))));
    setProps.push(...(whole ? is : gained).map((value) => ({ field, value })));
  }
  return {
    ...(unsetProps.length > 0 ? { unsetProps } : {}),
    ...(setProps.length > 0 ? { setProps } : {}),
  };
}

/** A text goes back only over the text the edit left. */
const textEdit = (from: WireNode, to: WireNode) =>
  from.text === to.text ? {} : { text: to.text, expectedText: from.text };

/** A split may have moved the words elsewhere before the empty row went.
 * Replay that edit first, then ask whether its row is still empty. */
function deletion(node: WireNode, press: HistoryDirection, empty?: WireNode): ActionRequest[] {
  const { id } = node;
  const { text, props } = empty ?? node;
  const made: Made = {
    text,
    props: Object.entries(props).flatMap(([field, values]) =>
      values.map((value) => ({ field, value })),
    ),
  };
  if (empty === undefined) {
    return [{ id: "node.delete", input: press === "undo" ? { id, made } : { id } }];
  }
  const edit = { ...textEdit(node, empty), ...propEdits(node, empty, COMMIT_FIELDS) };
  const actions: ActionRequest[] = [];
  if (Object.keys(edit).length > 0) actions.push({ id: "node.update", input: { id, ...edit } });
  actions.push(pruneRow(id, made));
  return actions;
}

/**
 * `removed` in the order they are deleted, so that each holds nothing and is
 * named by nothing by the time it goes: after what is under it, and after
 * what names it (`written`). So each is judged by itself, but for rows that
 * name each other: those have no such order, and are judged together.
 */
function inDeleteOrder(removed: readonly WireNode[], written: Written): WireNode[] {
  const byId = new Map(removed.map((node) => [node.id, node]));
  const ordered = new Set<WireNode>();
  const reached = new Set<string>();
  // Its own stack, for an outline can be deeper than calls may be.
  const stack = removed.toReversed();
  for (let node = stack.at(-1); node !== undefined; node = stack.at(-1)) {
    const again = reached.has(node.id);
    reached.add(node.id);
    const first = again
      ? []
      : [...node.children, ...(written.get(node.id)?.keys() ?? [])]
          .filter((id) => !reached.has(id))
          .flatMap((id) => byId.get(id) ?? []);
    stack.push(...first.toReversed());
    if (first.length > 0) continue;
    ordered.add(node);
    stack.pop();
  }
  return [...ordered];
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

/** Sibling order is needed only while placing rows that crossed into Trash. */
interface Placement {
  readonly place: { readonly parent: string | null; readonly position: number };
  readonly among: readonly string[];
}

/**
 * Where a node sits in a graph: its parent (null: a root) and its index in
 * that sibling group. Restoring by position is how history puts a node back;
 * the rank it implies is the server's to derive, like any other placement.
 * Each group is read once, and shared by what is placed in it.
 * GAP [[01MAP90YHHYEYJP51P76BY3HHJ]] A peer removing a sibling can move that index.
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

/** What one node that stays is given back, in the parts it is written in. */
interface Edit {
  /** Its text, and the values it loses: what may name a node that goes. */
  readonly sheds: Record<string, unknown>;
  /** The values it gains, which may name a node that comes back. */
  readonly gains: Record<string, unknown>;
  /** Its place, which may be under one; null for a node that stays where it is. */
  readonly placement: Placement | null;
  /** Person-placed lock actions (`node.unlock` / `node.lock`) replaying `sys.f.lock`. */
  readonly locks: readonly ActionRequest[];
}

/**
 * Lock changes replay as lock actions, never as a raw `sys.f.lock` write:
 * a person's entry is locked back with `node.lock` or released with
 * `node.unlock`. A change to an extension-held entry is left to the generic
 * path so the commit's lock refusal says why undo cannot replay it.
 */
function nonPeopleEntries(entries: ReturnType<typeof lockRecords.placed>): string {
  return JSON.stringify(entries.filter((entry) => entry.holder !== lockRecords.people));
}

/** What a lock diff replays as: lock actions, and the field the node.update must leave alone. */
function lockRestore(
  from: WireNode,
  to: WireNode,
): {
  readonly left: string[];
  readonly actions: ActionRequest[];
} {
  const fromEntries = lockRecords.placed(from);
  const toEntries = lockRecords.placed(to);
  if (nonPeopleEntries(fromEntries) !== nonPeopleEntries(toEntries)) {
    return { left: [], actions: [] };
  }
  if (saysSame(from.props[lockRecords.ids.lockField], to.props[lockRecords.ids.lockField])) {
    return { left: [], actions: [] };
  }
  const before = fromEntries.find((entry) => entry.holder === lockRecords.people);
  const target = toEntries.find((entry) => entry.holder === lockRecords.people);
  const actions: ActionRequest[] = [];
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
  return { left: [lockRecords.ids.lockField], actions };
}

/**
 * Build inverse invocations from two graph states; actions remain the one
 * writer. Each says only what differs, a node's text, its props or its place,
 * so what someone else has changed of it since stays; a node that went is put
 * back whole, with what went from under it (`node.putBack`). What the commit
 * wrote for itself is not the gesture's to take back: a seed choice stays, and
 * where a node was, written as it goes into Trash and cleared as it leaves,
 * the commit writes again.
 *
 * In order: what stays lets go of what goes, so a delete finds nothing that
 * names it and a value is taken off while its field is there; the deletes;
 * what comes back; and last the values and places that need it
 * (`inPlacingOrder`).
 *
 * `press` is what they are for. An undo deletes what the gesture made, and
 * says so (`made`): that is no loss. A redo deletes what the gesture deleted,
 * so it goes where a delete goes by now. A row left empty (`pruned`) goes
 * as it did on the way out, with the same protection against later edits.
 */
export function restoreInvocations(
  from: WireNode[],
  to: WireNode[],
  press: HistoryDirection,
  pruned?: ReadonlyMap<string, WireNode>,
): ActionRequest[] {
  const fromById = new Map(from.map((node) => [node.id, node]));
  const toById = new Map(to.map((node) => [node.id, node]));
  const leftEmpty = (node: WireNode) => pruned?.get(node.id);
  const isMissing = (id: string | null): boolean =>
    id !== null && toById.has(id) && !fromById.has(id);
  const removed = from.filter((node) => !toById.has(node.id) && !isSeedChoiceId(node.id));
  const written = writtenIn(
    { get: (id) => fromById.get(id), values: () => from.values() },
    new Set(removed.map((node) => node.id)),
  );
  const fromGraph = IndexedNodes.of(from);
  const toGraph = IndexedNodes.of(to);
  const edits = editsBetween(fromGraph, toGraph, to);
  const actions: ActionRequest[] = [];
  const update = (id: string, input: Record<string, unknown>): void => {
    if (Object.keys(input).length === 0) return;
    actions.push({ id: "node.update", input: { id, ...input } });
  };

  const namesRemoved = new Set([...written.values()].flatMap((writers) => [...writers.keys()]));
  for (const [id, { sheds }] of edits) if (namesRemoved.has(id)) update(id, sheds);
  // A delete takes everything under it, rows added there since included, so
  // what stays steps out first; its own place is given to it below.
  for (const child of removed.flatMap((node) => node.children))
    if (toById.has(child)) update(child, { parent: null });
  for (const node of inDeleteOrder(removed, written))
    actions.push(...deletion(node, press, leftEmpty(node)));

  const placementIn = placements(toGraph);
  const missing = to.filter((node) => !fromById.has(node.id));
  // Left to right, so each position is counted over siblings that are already back.
  const tops = missing
    .filter((node) => !isMissing(parentIn(toGraph, node.id)))
    .map((node) => ({ node, ...placementIn(node.id) }))
    .toSorted((x, y) => x.place.position - y.place.position);
  for (const { node, place } of tops) {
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
    const condition = leftEmpty(node) === undefined ? {} : { when: "absent" };
    actions.push({ id: "node.putBack", input: { nodes, ...place, ...condition } });
  }
  // One node.update for a node that had nothing to let go of first, which
  // removes before it adds, like every other replacement. Unlock before the
  // update and lock after so a lock change combined with an edit replays cleanly.
  for (const [id, { sheds, gains, placement, locks }] of inPlacingOrder(
    edits,
    fromGraph,
    toGraph,
  )) {
    for (const action of locks) if (action.id === "node.unlock") actions.push(action);
    update(id, { ...(namesRemoved.has(id) ? {} : sheds), ...gains, ...placement?.place });
    for (const action of locks) if (action.id === "node.lock") actions.push(action);
  }
  return actions;
}

const positionIn = ({ placement }: Edit): number => placement?.place.position ?? 0;

/**
 * `edits` in the order they are made, each place counted over the siblings
 * that are there by then: left to right. But a row that goes into Trash from
 * under another that does goes before it, the deepest first. The commit
 * writes where a row was as it goes in from outside, and one that is taken in
 * with what it was under is inside already.
 */
function inPlacingOrder(
  edits: ReadonlyMap<string, Edit>,
  fromGraph: NodeGraph,
  toGraph: NodeGraph,
): [string, Edit][] {
  const goesIn = (id: string): boolean =>
    edits.has(id) && trashRootOf(toGraph, id) === id && trashRootOf(fromGraph, id) === undefined;
  /** How many of the rows that go into Trash row `id`, one of them, is under. */
  const under = new Map(
    [...edits.keys()].filter(goesIn).map((id) => {
      const above = [...walkUp(id, (at) => fromGraph.parentOf(at))];
      return [id, above.filter(goesIn).length - 1];
    }),
  );
  const depth = (id: string): number => under.get(id) ?? 0;
  const ordered = [...edits].toSorted(
    ([a, x], [b, y]) => depth(b) - depth(a) || positionIn(x) - positionIn(y),
  );
  const waiting = new Set(
    ordered.flatMap(([id, { placement }]) => (placement === null ? [] : [id])),
  );
  return ordered.map(([id, edit]) => {
    waiting.delete(id);
    if (edit.placement === null || depth(id) === 0) return [id, edit];
    const among = edit.placement.among.filter((other) => !waiting.has(other));
    const place = { ...edit.placement.place, position: among.indexOf(id) };
    return [id, { ...edit, placement: { place, among } }];
  });
}

/** Commit-written fields that are never the gesture's to replay (even without crossing Trash). */
const ALWAYS_LEFT_COMMIT_FIELDS: readonly string[] = COMMIT_FIELDS.filter(
  (field) => !TRASH_FIELDS.includes(field),
);

/** What each node that is in both states is given back, for those that differ. */
function editsBetween(
  fromGraph: NodeGraph,
  toGraph: NodeGraph,
  to: readonly WireNode[],
): Map<string, Edit> {
  const placementIn = placements(toGraph);
  const placeInFrom = placeKeys(fromGraph, toGraph);
  const placeInTo = placeKeys(toGraph, fromGraph);
  // A row a sibling was moved past has another index, but its own rank still: it was not moved.
  const passed = (was: WireNode, is: WireNode): boolean =>
    was.order !== undefined &&
    was.order === is.order &&
    parentIn(fromGraph, was.id) === parentIn(toGraph, is.id);
  const crossed = (id: string): boolean =>
    (trashRootOf(fromGraph, id) === undefined) !== (trashRootOf(toGraph, id) === undefined);
  return new Map(
    to.flatMap((target): [string, Edit][] => {
      const current = fromGraph.get(target.id);
      if (current === undefined) return [];
      const moved = placeInFrom(target.id) !== placeInTo(target.id) && !passed(current, target);
      const placement = moved ? placementIn(target.id) : null;
      const lockReplay = lockRestore(current, target);
      const { unsetProps, setProps } = propEdits(current, target, [
        ...(crossed(target.id) ? COMMIT_FIELDS : ALWAYS_LEFT_COMMIT_FIELDS),
        ...lockReplay.left,
      ]);
      const sheds = {
        ...textEdit(current, target),
        ...(unsetProps === undefined ? {} : { unsetProps }),
      };
      const gains = setProps === undefined ? {} : { setProps };
      return placement === null &&
        lockReplay.actions.length === 0 &&
        Object.keys({ ...sheds, ...gains }).length === 0
        ? []
        : [[target.id, { sheds, gains, placement, locks: lockReplay.actions }]];
    }),
  );
}
