/**
 * What a command says of a node in Trash (DESIGN.md → Removal): one wording,
 * for the list of what is there and for every command that shows such a node.
 */
import type { KbContext } from "@kb/contracts";
import { excerptOf, type InTrash, type NodeId, refName } from "@kb/model";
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

/** How `id` is in Trash, as the line after what a command says of it; none where it is not there. */
export function inTrashLines(ctx: KbContext, id: NodeId, inTrash: InTrash | undefined): string[] {
  if (inTrash === undefined) return [];
  const { root, at, from } = inTrash;
  const under = root === id ? "" : `under ${nameOf(ctx, root)}, which is `;
  if (at === null) return [`${under}in Trash, no date`];
  const nodeOf = (node: NodeId) => ctx.index.getNode(node);
  const left =
    from === null
      ? null
      : { id: from, text: nodeOf(from) === undefined ? null : refName(from, nodeOf) };
  return [`${under}in Trash since ${at}, ${wasIn({ at, from: left })}`];
}
