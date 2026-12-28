/**
 * Where an add puts its node (DESIGN.md → Provider roles, the capture
 * target): the place its input names, or the capture target's for none,
 * and the graph the add is planned in with what that place needs made; and
 * what an answer says of a place that is, or was, in Trash.
 *
 * A place kb chose is never in Trash (DESIGN.md → Removal): what holds it
 * there is brought out first, in the add's own transaction.
 */
import { Effect } from "effect";
import { z } from "zod";
import { CaptureTarget, type CapturePlan } from "@kb/contracts";
import {
  currentIso,
  IndexedNodes,
  type InTrash,
  inTrashOf,
  outOfTrash,
  present,
  refName,
  type DomainError,
  type KbNode,
  type NodeId,
  type StoredGraph,
} from "@kb/model";

/** A node as an answer names it: its id, and its plain name (`refName`). */
export const NamedNodeSchema = z.object({ id: z.string(), text: z.string() });
type NamedNode = z.infer<typeof NamedNodeSchema>;

/** The place of an add, with what is written before it is one. */
export interface Place extends CapturePlan {
  /** What came out of Trash so the place is not in it, the outermost first. */
  readonly restored: readonly NamedNode[];
}

/** The place a caller names, taken as named: nothing is made, and nothing comes out of Trash. */
export const namedPlace = (parent: NodeId | null): Place => ({ parent, upserts: [], restored: [] });

/**
 * Where `node.add`'s input puts the node, in the store that holds `stored`:
 * under the parent it names, at the top level for null, and where the
 * capture target says for none, with what the target makes there first and
 * out of Trash.
 */
export const placeOf = Effect.fn("node.add.place")(function* (
  parent: NodeId | null | undefined,
  stored: StoredGraph,
): Effect.fn.Return<Place, DomainError, CaptureTarget> {
  if (parent !== undefined) return namedPlace(parent);
  const target = yield* CaptureTarget;
  const chosen = yield* target(stored);
  if (chosen.parent === null) return { ...chosen, restored: [] };
  const at = yield* currentIso;
  const { graph, upserts } = placedGraph(stored, chosen.upserts);
  const { restored, written } = outOfTrash(graph, chosen.parent, at);
  return {
    parent: chosen.parent,
    upserts: upserts(written),
    restored: restored.map((id) => ({ id, text: refName(id, (of) => graph.get(of)) })),
  };
});

/** What an answer says came out of Trash for a place kb chose; absent when nothing did. */
export const RestoredSchema = z
  .array(NamedNodeSchema)
  .optional()
  .describe(
    "what came out of Trash because the place kb chose was in it, the outermost first; absent when nothing did",
  );

/** `place` as an answer says it, by {@link RestoredSchema}. */
export const sayingRestored = ({ restored }: Place): { restored?: NamedNode[] } =>
  restored.length === 0 ? {} : { restored: [...restored] };

/** How the node an answer is about is in Trash, by ids alone: a script may read a node and not its root. */
export const InTrashSchema = z
  .object({
    root: z.string().describe("the node that was put there: this one, or one it is under"),
    at: z.string().nullable().describe("the day it was put there; null when nothing says"),
    from: z
      .string()
      .nullable()
      .describe(
        "the node root was under; null for the top level, or with no at, when nothing says",
      ),
  })
  .optional()
  .describe("how the node is in Trash; absent when it is not there");

/** How `id` is in Trash as an answer says it, by {@link InTrashSchema}. */
export function sayingInTrash(stored: StoredGraph, id: NodeId): { inTrash?: InTrash } {
  const inTrash = inTrashOf(stored, id);
  return inTrash === undefined ? {} : { inTrash };
}

/**
 * The graph over `stored` an add is planned in, with what its place needs
 * `made` already put, so the add sees it and lands with it. `upserts` reads
 * back what was made and whatever the add then `wrote`.
 */
export function placedGraph(
  stored: StoredGraph,
  made: readonly KbNode[],
): { graph: IndexedNodes; upserts: (wrote: Iterable<NodeId>) => KbNode[] } {
  const graph = IndexedNodes.over(stored);
  for (const node of made) graph.put(node);
  const upserts = (wrote: Iterable<NodeId>): KbNode[] =>
    [...new Set([...made.map((node) => node.id), ...wrote])].map((id) =>
      present(graph.get(id), "a written node is in the graph"),
    );
  return { graph, upserts };
}
