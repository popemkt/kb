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
import { trashedIn } from "./trash.ts";

/** What the list is read from: a graph, or the stored nodes a write is planned over. */
interface ListNodes {
  get(id: NodeId): Pick<NodeLike, "children" | "props"> | undefined;
}

/** The rows the list holds, in its order, wherever it is. */
const rowsIn = (nodes: ListNodes): readonly NodeId[] =>
  nodes.get(SYSTEM_IDS.pinnedRoot)?.children ?? [];

/** The rows that pin one of `ids`, in the list's order, also where the list is in Trash. */
export const pinsOf = (nodes: ListNodes, ids: ReadonlySet<NodeId>): readonly NodeId[] =>
  rowsIn(nodes).filter((row) => ids.has(contextualTargetOf(nodes.get(row)) ?? ""));

/**
 * The rows of the Pinned list, in its order: none when the person deleted it,
 * to Trash or for good. A caller that has what is in Trash (`trashedIn`)
 * passes it.
 */
export const pinnedRefIds = (
  nodes: ListNodes,
  trashed: ReadonlyMap<NodeId, NodeId> = trashedIn(nodes),
): readonly NodeId[] => (trashed.has(SYSTEM_IDS.pinnedRoot) ? [] : rowsIn(nodes));

/**
 * The rows of {@link pinnedRefIds} that pin `id`, in the list's order.
 * Several, because nothing forbids pinning a node twice: two rows is a state
 * the outline can reach directly, and unpinning clears all of them, not the
 * first one found.
 */
export const pinnedRefIdsFor = (
  nodes: ListNodes,
  id: NodeId,
  trashed?: ReadonlyMap<NodeId, NodeId>,
): readonly NodeId[] =>
  pinnedRefIds(nodes, trashed).filter((row) => contextualTargetOf(nodes.get(row)) === id);
