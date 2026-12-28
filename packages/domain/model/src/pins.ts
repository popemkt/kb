/**
 * The Pinned list (`SYSTEM_IDS.pinnedRoot`): its rows are contextual
 * references to the nodes a person pinned, in the person's order
 * (`@kb/ui-sdk`'s `lib/pinned.ts` says why it is a list). This is the one
 * reading of it, for the page that shows it and for a write that takes a
 * pin out.
 */
import { contextualTargetOf } from "./contextual-ref.ts";
import { SYSTEM_IDS, type NodeId } from "./model.ts";
import type { NodeLike } from "./node-like.ts";

/** What the list is read from: a graph, or the stored nodes a write is planned over. */
interface ListNodes {
  get(id: NodeId): Pick<NodeLike, "children" | "props"> | undefined;
}

/** The rows of the Pinned list, in its order. Empty when the person deleted it. */
export const pinnedRefIds = (nodes: ListNodes): readonly NodeId[] =>
  nodes.get(SYSTEM_IDS.pinnedRoot)?.children ?? [];

/** The rows that pin one of `ids`, in the list's order. */
export const pinsOf = (nodes: ListNodes, ids: ReadonlySet<NodeId>): readonly NodeId[] =>
  pinnedRefIds(nodes).filter((row) => ids.has(contextualTargetOf(nodes.get(row)) ?? ""));

/**
 * The rows that pin `id`, in the list's order. Several, because nothing
 * forbids pinning a node twice: two rows is a state the outline can reach
 * directly, and unpinning clears all of them, not the first one found.
 */
export const pinnedRefIdsFor = (nodes: ListNodes, id: NodeId): readonly NodeId[] =>
  pinsOf(nodes, new Set([id]));
