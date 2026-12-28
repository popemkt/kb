/**
 * What taking a node away means (DESIGN.md → Removal), stated once for every
 * write that does: `node.delete`, a batch of it, the node a `node.merge`
 * takes in, a family that lets go of a node of its own (a forgotten
 * location), and `node.purge`. It is pure, over the graph the write is planned
 * in.
 */
import { isUnder } from "./forest.ts";
import { isSysPrefixed, SYSTEM_IDS, type KbNode, type NodeId } from "./model.ts";
import type { NodeGraph } from "./node-graph.ts";
import { isEmptyRow, type Made } from "./node-like.ts";
import { planNodeMove } from "./node-write.ts";
import { pinsOf } from "./pins.ts";
import { isTrashOn, splitProvenance, trashRootOf } from "./trash.ts";

/** What a removal writes, by id, and what became of the node: `absent` when there was none. */
export interface Removal {
  readonly outcome: "trashed" | "deleted" | "absent";
  /** The nodes it wrote into the graph it was planned in. */
  readonly written: readonly NodeId[];
  /** The nodes that go. The graph still holds them: a plan deletes nothing there (`NodeGraph`). */
  readonly deletes: readonly NodeId[];
}

/** What says whether anything is lost when a node is deleted, beside the node itself. */
export interface Keeps {
  /**
   * The nodes deleted together, this one and those the same write deletes
   * right after it, each with what it was made with. That is not lost: its
   * maker takes it back, or it lives on elsewhere.
   */
  readonly going: ReadonlyMap<NodeId, Made | undefined>;
  /** Who refers to a node in the graph as it stands (`NodeIndex.referrersOf`). Asked last, and only of a node that holds nothing. */
  readonly referrersOf: (id: NodeId) => Iterable<NodeId>;
}

/**
 * Take `id` out of `nodes`, with everything under it. In a store whose Trash
 * is on it goes to the top of Trash, unless it keeps nothing; else, and where
 * Trash is off, it is deleted, and every list that names it lets go of it.
 * One that is in Trash already stays there, whether Trash is on or off: only
 * deleting it for good (`node.purge`) goes further.
 *
 * Where there is no such node, a list that still names it (a hand edit's) is
 * mended. It throws `ResolveError` where Trash is on and the store has none.
 */
export function planRemoval(nodes: NodeGraph, id: NodeId, keeps: Keeps, at: string): Removal {
  const node = nodes.get(id);
  if (node === undefined)
    return { outcome: "absent", written: letGo(nodes, [id], new Set([id]), at), deletes: [] };
  const inTrash = trashRootOf(nodes, id) !== undefined;
  // Trash itself, and what holds it, have none to go to: the commit refuses them.
  const saved = inTrash || (isTrashOn(nodes) && !isUnder(nodes, SYSTEM_IDS.trash, id));
  if (!saved || keepsNothing(nodes, id, keeps))
    return { outcome: "deleted", ...planPurge(nodes, [id], at) };
  const written = inTrash
    ? []
    : planNodeMove(nodes, node, { parent: SYSTEM_IDS.trash, position: 0 }, at);
  return { outcome: "trashed", written, deletes: [] };
}

/** Delete `ids` for good, each with everything under it, and the pins of what goes. */
export function planPurge(
  nodes: NodeGraph,
  ids: readonly NodeId[],
  at: string,
): Omit<Removal, "outcome"> {
  const under = subtreesOf(nodes, ids);
  const pins = barePins(nodes, under);
  const going = new Set([...under, ...pins]);
  return { written: letGo(nodes, [...ids, ...pins], going, at), deletes: [...going] };
}

/**
 * The rows that pin one of `ids` and hold nothing of their own. A pin is a
 * way to its node (`pins.ts`), so without it there is nothing to keep; one a
 * person wrote in or filed something under is a row as any other.
 */
function barePins(
  nodes: { get(id: NodeId): KbNode | undefined },
  ids: ReadonlySet<NodeId>,
): NodeId[] {
  return pinsOf(nodes, ids).filter((id) => {
    const pin = nodes.get(id);
    return pin !== undefined && pin.children.length === 0 && holdsNothing(pin);
  });
}

/**
 * Everything that goes when `ids` are deleted for good: each with what is
 * under it, and their pins ({@link planPurge}). So who would miss them is
 * asked of all of it, and a pin, which goes with its node, is not among those.
 */
export function goingWith(
  nodes: { get(id: NodeId): KbNode | undefined },
  ids: Iterable<NodeId>,
): ReadonlySet<NodeId> {
  const under = subtreesOf(nodes, ids);
  return new Set([...under, ...barePins(nodes, under)]);
}

/** Whether nothing is written on `node` but which node it shows, as a reference row does, and where core says it was. */
function holdsNothing(node: KbNode, made?: Made): boolean {
  const { [SYSTEM_IDS.refTargetField]: _shown, ...props } = splitProvenance(node.props).held;
  return isEmptyRow({ ...node, props, children: [] }, made);
}

/**
 * Whether nothing is lost when `id` is deleted: it is an empty row
 * ({@link holdsNothing}), it is not a system node, and what refers to it or is
 * under it goes with it and holds nothing either. So rows that name each other
 * go together.
 */
export function keepsNothing(
  nodes: { get(id: NodeId): KbNode | undefined },
  id: NodeId,
  { going, referrersOf }: Keeps,
): boolean {
  const judged = new Set([id]);
  const goWithIt = (ids: Iterable<NodeId>): boolean => {
    const others = [...ids];
    for (const other of others) judged.add(other);
    return others.every((other) => going.has(other));
  };
  // A set gives what is added while it is walked.
  for (const one of judged) {
    const node = nodes.get(one);
    if (node === undefined || isSysPrefixed(one)) return false;
    if (!holdsNothing(node, going.get(one))) return false;
    if (!goWithIt(node.children) || !goWithIt(referrersOf(one))) return false;
  }
  return true;
}

/** Every list that names one of `ids` and stays lets go of what is `going`; the ids of the nodes whose lists they are. */
function letGo(
  nodes: NodeGraph,
  ids: readonly NodeId[],
  going: ReadonlySet<NodeId>,
  at: string,
): NodeId[] {
  const lists = new Map(ids.flatMap((id) => nodes.parentsOf(id)).map((list) => [list.id, list]));
  const staying = [...lists.values()].filter((list) => !going.has(list.id));
  for (const list of staying) {
    const children = list.children.filter((child) => !going.has(child));
    nodes.put({ ...list, children, updatedAt: at });
  }
  return staying.map((list) => list.id);
}

/** `ids`, and everything under them, each node before what is under it. */
export function subtreesOf(
  nodes: { get(id: NodeId): Pick<KbNode, "children"> | undefined },
  ids: Iterable<NodeId>,
): ReadonlySet<NodeId> {
  const found = new Set(ids);
  // A set gives what is added while it is walked, so this goes down to the leaves.
  for (const id of found) for (const child of nodes.get(id)?.children ?? []) found.add(child);
  return found;
}
