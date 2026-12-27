/**
 * A node's neighbourhood as a lens graph: the graph page's extraction
 * (`extractLensGraph`) of the lens whose focus is the root, bounded to N
 * hops. DESIGN.md → Kinds, roles and options → View nodes states what a
 * neighbourhood is.
 */
import type { WireNode } from "@kb/contracts";
import type { EdnRunner } from "@kb/ui-sdk";
import type { EdgeKind } from "@kb/graph";
import { extractLensGraph, type GraphLens, lensConfig } from "./graph-lens";

/** Where a neighbourhood starts, how far it reaches, and along which edges. */
export interface NeighbourhoodSpec {
  readonly root: string;
  readonly hops: number;
  readonly edges: readonly EdgeKind[];
}

/** A neighbourhood's lens names no query, so its extraction asks none. */
const ASKS_NOTHING: EdnRunner = () => [];

/** `root` and the nodes within `hops` of it along `edges`, either way, with the edges among them. */
export function extractNeighbourhood(
  wireNodes: readonly WireNode[],
  { root, hops, edges }: NeighbourhoodSpec,
): GraphLens {
  return extractLensGraph(ASKS_NOTHING, wireNodes, {
    id: root,
    label: "",
    ...lensConfig({}),
    edgeKinds: [...edges],
    focus: root,
    hops,
  });
}
