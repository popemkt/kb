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

/** How many hubs a picture over its cap has room for, each with its share of what it joins. */
const HUBS = 10;

/** A node that may be kept next, and what decides when (`sooner`). */
interface Candidate {
  readonly id: string;
  /** Joined to a node already kept; else it would begin a part of its own. */
  readonly joined: boolean;
  /** Its steps from the picture's root; 0 where the picture has none. */
  readonly away: number;
  /** Which of its neighbour's shares it is of: 0 for the first. One that would begin a part waits with the second. */
  readonly turn: number;
  readonly degree: number;
  /** Its place among what its neighbour brings, best connected first. */
  readonly place: number;
}

function sooner(a: Candidate, b: Candidate): number {
  return (
    a.away - b.away ||
    a.turn - b.turn ||
    b.degree - a.degree ||
    a.place - b.place ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/**
 * `max` of `ids`, grown outward so the nodes kept are joined to each other:
 * from the root where the picture has one, nearest first (`away`), so every
 * node kept keeps its way back; else from the best connected, each next node
 * the best connected of those joined to one already kept.
 *
 * A node brings its neighbours a share at a time, a tenth of the picture
 * (`HUBS`). Its second share waits until every first one is drawn, and then
 * takes turns with the parts not begun yet, best connected first: a node with
 * more neighbours than the cap is one hub among the others, not the whole
 * picture. A hub is kept with nodes it joins, never as one of a crowd of hubs
 * with nothing between them, and what nothing joins comes last.
 */
function grown(
  ids: ReadonlySet<string>,
  adjacency: Adjacency,
  max: number,
  away: ReadonlyMap<string, number> | null,
): Set<string> {
  const share = Math.ceil(max / HUBS);
  const candidate = (id: string, joined: boolean): Candidate => {
    const degree = degreeOf(adjacency, id);
    const turn = degree === 0 ? Number.MAX_SAFE_INTEGER : 1;
    return { id, joined, away: away?.get(id) ?? 0, turn, degree, place: 0 };
  };
  const kept = new Set<string>();
  /** The nodes joined to one kept, each with the best place it waits at. */
  const reached = new Map<string, number>();
  const waiting = new Heap(sooner);
  for (const id of ids) waiting.push(candidate(id, false));
  for (let next = waiting.pop(); next !== undefined && kept.size < max; next = waiting.pop()) {
    // Reached since it was set down to begin a part: it comes in its neighbour's turn instead.
    if (kept.has(next.id) || (!next.joined && reached.has(next.id))) continue;
    kept.add(next.id);
    [...(adjacency.get(next.id)?.keys() ?? [])]
      .filter((id) => !kept.has(id))
      .map((id) => candidate(id, true))
      .toSorted(sooner)
      .forEach((at, place) => {
        if (place >= (reached.get(at.id) ?? Infinity)) return;
        reached.set(at.id, place);
        waiting.push({ ...at, place, turn: Math.floor(place / share) });
      });
  }
  return kept;
}
