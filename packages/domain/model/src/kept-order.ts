/**
 * Whether a list keeps the ids a rule protects in it: the ones `kept` picks
 * hold the same places relative to each other before and after, none added
 * and none taken. Every other id may be added, moved or taken back around
 * them. The system-write rule asks it of a seeded node's lists (what its
 * owner ships), and the lock rule of any node's children (the ones a lock
 * keeps in place).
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
