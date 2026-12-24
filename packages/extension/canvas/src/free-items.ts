/**
 * What an act may take of a canvas's items: what a lock (`locked`, `./doc.ts`)
 * holds back, asked in this one place.
 */
import type { CanvasNode } from "./doc.ts";

/**
 * The items among `ids` that an act may take: those on the canvas that are
 * not locked. Every act that takes items by name or by selection — a
 * transform, an arrangement, a group or ungroup, delete, a marquee,
 * select-all — asks this, and only this, what a lock holds back.
 */
export function freeItems(nodes: readonly CanvasNode[], ids: Iterable<string>): Set<string> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  return new Set([...ids].filter((id) => byId.has(id) && byId.get(id)?.locked !== true));
}
