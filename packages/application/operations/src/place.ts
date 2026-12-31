/** Where an add puts its node (DESIGN.md → Provider roles, the capture target). */
import { Effect } from "effect";
import { CaptureTarget, chosenPlace, type Place } from "@kb/contracts";
import type { DomainError, NodeId, StoredGraph, TagRules } from "@kb/model";

/** The place a caller names, taken as named: nothing is made, and nothing comes out of Trash. */
export const namedPlace = (parent: NodeId | null): Place => ({ parent, upserts: [], restored: [] });

/**
 * Where `node.add`'s input puts the node, in the store that holds `stored`:
 * under the parent it names, at the top level for null, and where the
 * capture target says for none ({@link chosenPlace}).
 */
export const placeOf = Effect.fn("node.add.place")(function* (
  parent: NodeId | null | undefined,
  stored: StoredGraph,
  rules: TagRules,
): Effect.fn.Return<Place, DomainError, CaptureTarget> {
  if (parent !== undefined) return namedPlace(parent);
  const target = yield* CaptureTarget;
  return yield* chosenPlace(yield* target(stored, rules), stored);
});
