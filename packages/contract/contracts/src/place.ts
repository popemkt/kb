/**
 * A place kb chooses (DESIGN.md → Removal, "A place kb chooses is never in
 * Trash"): the day a capture goes to, the list a view node goes into. What
 * holds it in Trash is brought out first, in the write that needs it, and the
 * answer says so. {@link chosenPlace} is the one way that is asked, by core's
 * own writes and by a family that has a place of its own.
 */
import { Effect } from "effect";
import { z } from "zod";
import { currentIso, IndexedNodes, outOfTrash, refName, type StoredGraph } from "@kb/model";
import type { CapturePlan } from "./capture-target.ts";

/** A node as an answer names it: its id, and its plain name (`refName`). */
export const NamedNodeSchema = z.object({ id: z.string(), text: z.string() });
type NamedNode = z.infer<typeof NamedNodeSchema>;

/** Where a write puts its node, with what is written before that is a place. */
export interface Place extends CapturePlan {
  /** What came out of Trash so the place is not in it, the outermost first. */
  readonly restored: readonly NamedNode[];
}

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
  const nodes = IndexedNodes.over(stored, chosen.upserts);
  const { restored, written } = outOfTrash(nodes, chosen.parent, at);
  return {
    parent: chosen.parent,
    upserts: nodes.upserts(written),
    restored: restored.map((id) => ({ id, text: refName(id, (of) => nodes.get(of)) })),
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
export const sayingRestored = ({
  restored,
}: Pick<Place, "restored">): { restored?: NamedNode[] } =>
  restored.length === 0 ? {} : { restored: [...restored] };
