/**
 * What taking a node away means (DESIGN.md → Removal), stated once for every
 * write that does: `node.delete`, a batch of it, the node a `node.merge`
 * takes in, and a family that lets go of a node of its own (a forgotten
 * location). It is pure, over the graph the write is planned in.
 */
import type { NodeId } from "./model.ts";
import type { NodeGraph } from "./node-graph.ts";

/** What a removal writes, by id, and what became of the node: `absent` when there was none. */
export interface Removal {
  readonly outcome: "deleted" | "absent";
  /** The nodes it wrote into the graph it was planned in. */
  readonly written: readonly NodeId[];
  /** The nodes that go. The graph still holds them: a plan deletes nothing there (`NodeGraph`). */
  readonly deletes: readonly NodeId[];
}

/**
 * Take `id` out of `nodes`: it goes with everything under it, and every list
 * that names it lets go of it. Where there is no such node nothing is
 * deleted, and a list that still names it (a hand edit's) is mended.
 */
export function planRemoval(nodes: NodeGraph, id: NodeId, at: string): Removal {
  const written = letGo(nodes, id, at);
  if (!nodes.has(id)) return { outcome: "absent", written, deletes: [] };
  return { outcome: "deleted", written, deletes: [...subtreeOf(nodes, id)] };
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
