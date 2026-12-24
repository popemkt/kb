/**
 * A lens's picture of its node set: which of the nodes it draws, decided
 * along the edges it draws. A focus with a hop bound (`lens.focus`,
 * `lens.hops`) keeps the nodes within that many steps of it, so a
 * neighbourhood never holds a node whose way to its root is not drawn; and a
 * set over the node cap (`lens.max-nodes`) is cut so that what is left still
 * shows how it is connected.
 */
import {
  adjacencyOf,
  degreeOf,
  Heap,
  type Adjacency,
  type LensEdge,
  type LensPerspective,
} from "@kb/graph";

/** What a lens draws of its node set, and how many nodes its cap left out. */
export interface Picture {
  readonly nodes: ReadonlySet<string>;
  readonly edges: readonly LensEdge[];
  readonly dropped: number;
}

/**
 * The picture of the nodes `ids`, joined by `edges` (every one of them
 * between two of `ids`), under the lens's focus, hop bound and node cap.
 */
export function pictureOf(
  ids: ReadonlySet<string>,
  edges: readonly LensEdge[],
  { focus, hops, maxNodes }: Pick<LensPerspective, "focus" | "hops" | "maxNodes">,
): Picture {
  const away = focus === null || hops === null ? null : hopsFrom(ids, edges, focus, hops);
  const reached = away === null ? ids : new Set(away.keys());
  const drawn = away === null ? edges : among(edges, reached);
  if (reached.size <= maxNodes) return { nodes: reached, edges: drawn, dropped: 0 };
  const nodes = grown(reached, adjacencyOf(drawn), maxNodes, away);
  return { nodes, edges: among(drawn, nodes), dropped: reached.size - nodes.size };
}

/** The edges both of whose ends are of `nodes`. */
function among(edges: readonly LensEdge[], nodes: ReadonlySet<string>): readonly LensEdge[] {
  return edges.filter((edge) => nodes.has(edge.source) && nodes.has(edge.target));
}

/**
 * The nodes within `hops` steps of `root` along the edges, either way, each
 * with its distance; none when `root` is not of `ids`. Each step reads the
 * edge list once, so a neighbourhood of a large graph indexes none of it.
 */
function hopsFrom(
  ids: ReadonlySet<string>,
  edges: readonly LensEdge[],
  root: string,
  hops: number,
): Map<string, number> {
  const away = new Map<string, number>();
  if (!ids.has(root)) return away;
  away.set(root, 0);
  for (let step = 1; step <= hops; step++) {
    const before = away.size;
    for (const { source, target } of edges) {
      const [from, to] = [away.get(source), away.get(target)];
      if (from === step - 1 && to === undefined) away.set(target, step);
      else if (to === step - 1 && from === undefined) away.set(source, step);
    }
    if (away.size === before) break;
  }
  return away;
}

/**
 * `max` of `ids`, grown outward so the nodes kept are joined to each other:
 * from the root where the picture has one, nearest first (`away`), so every
 * node kept keeps its way back; else from the best connected, each next node
 * the best connected of those joined to one already kept. Where nothing more
 * is joined, the next part starts at its own best connected. A hub is kept
 * with nodes it joins, never as one of a crowd of hubs with nothing between
 * them.
 */
function grown(
  ids: ReadonlySet<string>,
  adjacency: Adjacency,
  max: number,
  away: ReadonlyMap<string, number> | null,
): Set<string> {
  const order = (a: string, b: string) =>
    (away?.get(a) ?? 0) - (away?.get(b) ?? 0) ||
    degreeOf(adjacency, b) - degreeOf(adjacency, a) ||
    (a < b ? -1 : a > b ? 1 : 0);
  const kept = new Set<string>();
  const joined = new Heap(order);
  for (const start of [...ids].toSorted(order)) {
    if (kept.has(start)) continue;
    joined.push(start);
    for (let id = joined.pop(); id !== undefined; id = joined.pop()) {
      if (kept.size >= max) return kept;
      if (kept.has(id)) continue;
      kept.add(id);
      for (const next of adjacency.get(id)?.keys() ?? []) if (!kept.has(next)) joined.push(next);
    }
  }
  return kept;
}
