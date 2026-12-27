/**
 * The nodes the graph draws: every node but the store's scaffolding
 * (`@kb/model`'s `isScaffolding`) and what is in Trash (`trashedIn`), a tag
 * included as any node is. The renderers' node set and every read over the
 * projection take their nodes from `visibleNodes`, so what a picture leaves
 * out a trace never routes through, and no degree counts it.
 */
import { isScaffolding, trashedIn } from "@kb/model";
import type { LensSource } from "./edges.ts";

/**
 * `nodes`, a whole graph's, as the graph shows them: without what is in
 * Trash, and without the scaffolding unless `includeSystem`. A read anchored
 * at a node walks from it whatever it is (`read.ts`).
 */
export function visibleNodes<N extends Pick<LensSource, "id" | "props" | "children">>(
  nodes: readonly N[],
  { includeSystem = false }: { includeSystem?: boolean } = {},
): N[] {
  const trashed = trashedIn(new Map(nodes.map((node) => [node.id, node])));
  return nodes.filter((node) => (includeSystem || !isScaffolding(node)) && !trashed.has(node.id));
}
