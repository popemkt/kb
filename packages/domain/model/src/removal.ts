/**
 * What taking a node away means (DESIGN.md → Removal), stated once for every
 * write that does: `node.delete`, a batch of it, the node a `node.merge`
 * takes in, and a family that lets go of a node of its own (a forgotten
 * location). It is pure, over the graph the write is planned in.
 */
import { isUnder } from "./forest.ts";
import { isSysPrefixed, SYSTEM_IDS, type KbNode, type NodeId } from "./model.ts";
import type { NodeGraph } from "./node-graph.ts";
import { isEmptyRow, type Made } from "./node-like.ts";
import { planNodeMove } from "./node-write.ts";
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
  /** What it was made with, which is not lost: its maker takes it back, or it lives on elsewhere. */
  readonly made?: Made | undefined;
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
  if (node === undefined) return { outcome: "absent", written: letGo(nodes, id, at), deletes: [] };
  const inTrash = trashRootOf(nodes, id) !== undefined;
  // Trash itself, and what holds it, have none to go to: the commit refuses them.
  const saved = inTrash || (isTrashOn(nodes) && !isUnder(nodes, SYSTEM_IDS.trash, id));
  if (!saved || keepsNothing(node, keeps))
    return {
      outcome: "deleted",
      written: letGo(nodes, id, at),
      deletes: [...subtreeOf(nodes, id)],
    };
  const written = inTrash
    ? []
    : planNodeMove(nodes, node, { parent: SYSTEM_IDS.trash, position: 0 }, at);
  return { outcome: "trashed", written, deletes: [] };
}

/**
 * Whether nothing is lost when `node` is deleted: it is an empty row
 * (`isEmptyRow`), but for the node a reference row shows and where core says
 * it was, it is not a system node, and nothing else refers to it.
 */
function keepsNothing(node: KbNode, { made, referrersOf }: Keeps): boolean {
  if (isSysPrefixed(node.id)) return false;
  const { [SYSTEM_IDS.refTargetField]: _shown, ...props } = splitProvenance(node.props).held;
  if (!isEmptyRow({ ...node, props }, made)) return false;
  return [...referrersOf(node.id)].every((by) => by === node.id);
}

/** Take `id` out of every list that names it; the ids of the nodes whose lists they are. */
function letGo(nodes: NodeGraph, id: NodeId, at: string): NodeId[] {
  return nodes.parentsOf(id).map((parent) => {
    const children = parent.children.filter((child) => child !== id);
    nodes.put({ ...parent, children, updatedAt: at });
    return parent.id;
  });
}

/** `id`, then everything under it. */
function subtreeOf(nodes: NodeGraph, id: NodeId): ReadonlySet<NodeId> {
  const ids = new Set([id]);
  // A set gives what is added while it is walked, so this goes down to the leaves.
  for (const at of ids) for (const child of nodes.get(at)?.children ?? []) ids.add(child);
  return ids;
}
