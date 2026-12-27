/**
 * The nodes the graph draws: every node but the store's scaffolding
 * (`@kb/model`'s `isScaffolding`) and what is in Trash, a tag included as any
 * node is. The renderers' node set and every read over the
 * projection take their nodes from `visibleNodes`, so what a picture leaves
 * out a trace never routes through, and no degree counts it.
 */
import { isScaffolding, type NodeId } from "@kb/model";
import type { LensSource } from "./edges.ts";

/** What a graph leaves out of its nodes beside the scaffolding: `trashed`, what its reader's graph has in Trash. */
interface Elision {
  readonly trashed: Pick<ReadonlySet<NodeId>, "has">;
  readonly includeSystem?: boolean | undefined;
}

/**
 * `nodes` as the graph shows them: without what is in Trash, and without the
 * scaffolding unless `includeSystem`. A read anchored at a node walks from it
 * whatever it is (`read.ts`).
 */
export function visibleNodes<N extends Pick<LensSource, "id" | "props" | "children">>(
  nodes: readonly N[],
  { trashed, includeSystem = false }: Elision,
): N[] {
  return nodes.filter((node) => (includeSystem || !isScaffolding(node)) && !trashed.has(node.id));
}
