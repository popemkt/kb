import type { KbNode, NodeId } from "./model.ts";
import type { StoredGraph } from "./store-state.ts";
import type { TxOver } from "./tx-over.ts";

/**
 * The outline is a forest: every child exists, has one parent and is listed
 * once by it, no node is its own ancestor, and no node outlives the subtree
 * it was deleted from unless the transaction writes it. {@link forestError}
 * says whether a transaction leaves one, and what is wrong when it does not.
 */

/** What stops the state `next` reads from being a forest, naming the first thing wrong; null when it is one. */
export function forestError(next: TxOver): string | null {
  // A forest stays one or not by what the transaction reaches. What is wrong
  // when it does not, or with a set that was never one, is read off the whole.
  if (next.base.isForest && keepsForest(next)) return null;
  const nodes = new Map<NodeId, KbNode>();
  for (const node of next.values()) nodes.set(node.id, node);
  const parentOf = parentsIn(nodes);
  return childError(nodes) ?? orphanError(next, parentOf) ?? cycleError(nodes, parentOf);
}

/**
 * Whether a transaction over a forest leaves one, read from the nodes it
 * writes, the subtrees it deletes and the ancestors of what it places: what
 * it does not reach was a forest and still is.
 */
export function keepsForest(next: TxOver): boolean {
  if (next.listsTwice || next.leavesListed) return false;
  for (const { id, children } of next.written.values())
    for (const child of children)
      if (child === id || !next.has(child) || next.keptParentOf(child) !== undefined) return false;
  for (const id of next.underDeleted())
    if (next.has(id) && next.parentOf(id) === undefined) return false;
  // A new cycle runs through a node the transaction writes.
  return cycleAbove(next.written.keys(), (id) => next.parentOf(id)) === undefined;
}

/**
 * Whether the roots lead to every node, in a state whose every child is a
 * node listed once: that makes it a forest, since what no root leads to is on
 * a cycle or under one.
 */
export function rootsReachAll(state: StoredGraph): boolean {
  const roots = state.roots();
  const open = Array.from({ length: roots.length }, (_, i) => roots.at(i));
  let reached = 0;
  while (open.length > 0) {
    const node = open.pop();
    if (node === undefined) continue;
    reached += 1;
    for (const child of node.children) open.push(state.get(child));
  }
  return reached === state.size;
}

function childError(nodes: ReadonlyMap<NodeId, KbNode>): string | null {
  const parentOf = new Map<NodeId, NodeId>();
  for (const node of nodes.values()) {
    const local = new Set<NodeId>();
    for (const childId of node.children) {
      if (childId === node.id) return `node ${node.id} cannot parent itself`;
      if (!nodes.has(childId)) return `node ${node.id} references missing child ${childId}`;
      if (local.has(childId)) return `node ${node.id} references child ${childId} twice`;
      local.add(childId);
      const parent = parentOf.get(childId);
      if (parent !== undefined && parent !== node.id) return `node ${childId} has multiple parents`;
      parentOf.set(childId, node.id);
    }
  }
  return null;
}

function parentsIn(nodes: ReadonlyMap<NodeId, KbNode>): Map<NodeId, NodeId> {
  const parentOf = new Map<NodeId, NodeId>();
  for (const node of nodes.values())
    for (const childId of node.children) parentOf.set(childId, node.id);
  return parentOf;
}

function orphanError(next: TxOver, parentOf: ReadonlyMap<NodeId, NodeId>): string | null {
  for (const id of next.underDeleted())
    if (next.has(id) && !parentOf.has(id)) return `delete would orphan descendant ${id}`;
  return null;
}

function cycleError(
  nodes: ReadonlyMap<NodeId, KbNode>,
  parentOf: ReadonlyMap<NodeId, NodeId>,
): string | null {
  const at = cycleAbove(nodes.keys(), (id) => parentOf.get(id));
  return at === undefined ? null : `cycle detected at ${at}`;
}

/**
 * The first node walking up from one of `starts` comes back to; undefined
 * when every walk ends. A walk that ended is not taken again.
 */
function cycleAbove(
  starts: Iterable<NodeId>,
  parentOf: (id: NodeId) => NodeId | undefined,
): NodeId | undefined {
  const ends = new Set<NodeId>();
  for (const start of starts) {
    const path = new Set<NodeId>();
    let cursor: NodeId | undefined = start;
    while (cursor !== undefined && !ends.has(cursor)) {
      if (path.has(cursor)) return cursor;
      path.add(cursor);
      cursor = parentOf(cursor);
    }
    for (const id of path) ends.add(id);
  }
  return undefined;
}

/**
 * `from`, then each node above it, nearest first. A set edited by hand can
 * hold a cycle, so the walk ends at a node it has passed.
 */
export function* walkUp(
  from: NodeId | null | undefined,
  parentOf: (id: NodeId) => NodeId | null | undefined,
): IterableIterator<NodeId> {
  const passed = new Set<NodeId>();
  for (let at = from; at !== null && at !== undefined && !passed.has(at); at = parentOf(at)) {
    passed.add(at);
    yield at;
  }
}

/** Whether `id` is `above`, or is under it. */
export function isUnder(
  nodes: { parentOf(id: NodeId): NodeId | null | undefined },
  id: NodeId,
  above: NodeId,
): boolean {
  for (const at of walkUp(id, (node) => nodes.parentOf(node))) if (at === above) return true;
  return false;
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
