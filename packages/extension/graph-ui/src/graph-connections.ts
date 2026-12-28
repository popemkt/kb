/**
 * A node's connections as the store holds them, beside the ones a graph
 * draws: a view that draws fewer relationships, or fewer nodes, says how many
 * there are (DESIGN-UI.md → Graph).
 */
import type { WireNode } from "@kb/contracts";
import {
  collectEdges,
  DEFAULT_EDGE_KINDS,
  visibleNodes,
  type EdgeKind,
  type LensPerspective,
} from "@kb/graph";
import { schemaOf, trashedOf } from "@kb/ui-sdk";

/** What counts as connecting two nodes in a view: every relationship a graph draws by default, and what this one draws beside them. */
export function connectionKinds({
  edgeKinds,
}: Pick<LensPerspective, "edgeKinds">): readonly EdgeKind[] {
  return [...new Set([...DEFAULT_EDGE_KINDS, ...edgeKinds])];
}

/** Of `nodes`, the page's snapshot, those a graph draws where no query says which (`visibleNodes`). */
export function drawable(nodes: readonly WireNode[], includeSystem = false): readonly WireNode[] {
  return visibleNodes(nodes, {
    trashed: trashedOf(schemaOf({ wireNodes: nodes })),
    includeSystem,
  });
}

/** The nodes a read past the drawn ones walks: every node the graph shows, and those `drawn` (scaffolding a view chose to draw). */
export function shownNodes(
  nodes: readonly WireNode[],
  drawn: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set([...drawable(nodes).map((node) => node.id), ...drawn]);
}

/** How many connections `id` has among the nodes the graph shows, drawn or not. */
export function connectionCount(
  nodes: readonly WireNode[],
  drawn: ReadonlySet<string>,
  perspective: Pick<LensPerspective, "edgeKinds">,
  id: string,
): number {
  const near = nodes.filter((node) => node.id === id || namesNode(node, id));
  const edges = collectEdges(near, shownNodes(nodes, drawn), new Set(connectionKinds(perspective)));
  return edges.filter((edge) => edge.source === id || edge.target === id).length;
}

/** Whether `node` could hold an edge to `id`: its id is written somewhere in it. */
function namesNode(node: WireNode, id: string): boolean {
  return (
    node.children.includes(id) ||
    node.text.includes(id) ||
    Object.values(node.props).some((values) =>
      values.some((value) => typeof value.v === "string" && value.v.includes(id)),
    )
  );
}
