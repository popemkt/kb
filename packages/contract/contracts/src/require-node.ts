/**
 * The node an action names, or the action's refusal: the one reader every
 * action that reads one node by id goes through, core's and a family's, so
 * each refuses an id the store does not hold with the same `not_found`.
 */
import { ResolveError, type KbNode, type NodeId } from "@kb/model";
import type { NodeIndex } from "@kb/query";
import type { KbContext } from "./session.ts";

export function requireNode(ctx: KbContext<NodeIndex>, id: NodeId): KbNode {
  const n = ctx.index.getNode(id);
  if (!n) throw new ResolveError("not_found", `node not found: ${id}`, { id });
  return n;
}
