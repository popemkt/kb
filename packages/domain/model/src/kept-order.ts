/**
 * Whether a list keeps the ids a rule protects in it: the ones `kept` picks
 * hold the same places relative to each other before and after, none added
 * and none taken. Every other id may be added, moved or taken back around
 * them. The system-write rule asks it of a seeded node's lists (what its
 * owner ships), and the lock rule of any node's children (the ones a lock
 * keeps in place).
 */
import type { NodeId } from "./model.ts";

/** Whether `next` holds exactly the ids of `before` that `kept` picks, in the order `before` holds them. */
export function keepsOrder(
  before: readonly NodeId[],
  next: readonly NodeId[],
  kept: (id: NodeId) => boolean,
): boolean {
  const held = before.filter(kept);
  const holds = next.filter(kept);
  return held.length === holds.length && held.every((id, at) => holds[at] === id);
}
