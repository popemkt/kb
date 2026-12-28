/**
 * What a command says of a node in Trash (DESIGN.md → Removal): one wording,
 * for the list of what is there and for every command that shows such a node.
 */
import type { KbContext } from "@kb/contracts";
import { excerptOf, type NodeId, refName } from "@kb/model";
import type { TrashList } from "./removal.ts";

/** A node's name, as a line says it. */
export const nameOf = (ctx: KbContext, id: NodeId): string =>
  excerptOf(refName(id, (at) => ctx.index.getNode(at)));

/** Where a node was before it went to Trash; nothing where it says no day. */
export function wasIn({ at, from }: Pick<TrashList["items"][number], "at" | "from">): string {
  if (at === null) return "";
  if (from === null) return "from the top level";
  return from.text === null ? "where it was is deleted" : `from ${excerptOf(from.text)}`;
}
