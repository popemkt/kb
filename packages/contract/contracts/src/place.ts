/**
 * Where an add puts its node (DESIGN.md → Provider roles, the capture
 * target): the place its input names, or the capture target's for none,
 * and the graph the add is planned in with what that place needs made; and
 * what an answer says of a place that is, or was, in Trash.
 *
 * A place kb chose is never in Trash (DESIGN.md → Removal): what holds it
 * there is brought out first, in the write that needs it. {@link chosenPlace}
 * is the one way that is asked, by an add here and by a family that finds a
 * place of its own.
 */
import { Effect } from "effect";
import { z } from "zod";
import {
  currentIso,
  IndexedNodes,
  outOfTrash,
  present,
  refName,
  type DomainError,
  type KbNode,
  type NodeId,
  type StoredGraph,
} from "@kb/model";
import { CaptureTarget, type CapturePlan } from "./capture-target.ts";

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
 * `chosen`, a place kb chose in the store that holds `stored`, as one that is
 * not in Trash: with what brings it out there among its writes, beside what
 * it needs made.
 */
export const chosenPlace = Effect.fn("place.chosen")(function* (
  chosen: CapturePlan,
  stored: StoredGraph,
): Effect.fn.Return<Place> {
  if (chosen.parent === null) return { ...chosen, restored: [] };
  const at = yield* currentIso;
  const { nodes, upserts } = placedGraph(stored, chosen.upserts);
  const { restored, written } = outOfTrash(nodes, chosen.parent, at);
  return {
    parent: chosen.parent,
    upserts: upserts(written),
    restored: restored.map((id) => ({ id, text: refName(id, (of) => nodes.get(of)) })),
  };
});

/**
 * Where `node.add`'s input puts the node, in the store that holds `stored`:
 * under the parent it names, at the top level for null, and where the
 * capture target says for none ({@link chosenPlace}).
 */
export const placeOf = Effect.fn("node.add.place")(function* (
  parent: NodeId | null | undefined,
  stored: StoredGraph,
): Effect.fn.Return<Place, DomainError, CaptureTarget> {
  if (parent !== undefined) return namedPlace(parent);
  const target = yield* CaptureTarget;
  return yield* chosenPlace(yield* target(stored), stored);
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

/**
 * The graph over `stored` an add is planned in, with what its place needs
 * `made` already put, so the add sees it and lands with it. `upserts` reads
 * back what was made and whatever the add then `wrote`.
 */
export function placedGraph(
  stored: StoredGraph,
  made: readonly KbNode[],
): { nodes: IndexedNodes; upserts: (wrote: Iterable<NodeId>) => KbNode[] } {
  const nodes = IndexedNodes.over(stored);
  for (const node of made) nodes.put(node);
  const upserts = (wrote: Iterable<NodeId>): KbNode[] =>
    [...new Set([...made.map((node) => node.id), ...wrote])].map((id) =>
      present(nodes.get(id), "a written node is in the graph"),
    );
  return { nodes, upserts };
}
