/**
 * Whether a list keeps the ids a rule protects in it: the ones `kept` picks
 * hold the same places relative to each other before and after, none added
 * and none taken. Every other id may be added, moved or taken back around
 * them. The system-write rule asks it of a seeded node's template (what its
 * owner ships there). Of any node's children it asks, as the lock rule does,
 * which of those it keeps in place has moved ({@link movedIn}).
 */
import type { NodeId } from "./model.ts";

/** Whether two lists hold the same ids in the same order. */
export function sameIds(a: readonly NodeId[], b: readonly NodeId[]): boolean {
  return a.length === b.length && a.every((id, at) => b[at] === id);
}

/** Whether `next` holds exactly the ids of `before` that `kept` picks, in the order `before` holds them. */
export function keepsOrder(
  before: readonly NodeId[],
  next: readonly NodeId[],
  kept: (id: NodeId) => boolean,
): boolean {
  return sameIds(before.filter(kept), next.filter(kept));
}

/**
 * The id `kept` picks that a list moves as it goes from `before` to `next`:
 * one it lets go, else one it takes in, else the first that is out of its
 * order. Undefined when it moves none.
 */
export function movedIn(
  before: readonly NodeId[],
  next: readonly NodeId[],
  kept: (id: NodeId) => boolean,
): NodeId | undefined {
  const were = before.filter(kept);
  const are = next.filter(kept);
  const [alone] = new Set(were).symmetricDifference(new Set(are));
  return alone ?? were.find((id, at) => are[at] !== id);
}
