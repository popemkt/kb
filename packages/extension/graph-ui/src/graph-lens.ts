/**
 * The graph's lens: the extract of {nodes, edges} from the page's query
 * answers and wire nodes, driven by a graph view node's lens props. It is the one
 * extraction: the graph page draws it, and it answers the kit's
 * `NodeLinkGraphService` for any other half that reads the graph (the lab).
 */
import type { NodeProps, RefState } from "@kb/model";
import type { WireNode } from "@kb/contracts";
import {
  collectEdges,
  decodePerspective,
  resolvePerspective,
  traceOf,
  visibleNodes,
  type LensEdge,
  DEFAULT_CLUSTER_BY,
  DEFAULT_FIXED_COLOR,
  decodeLensConfig,
  type LensPerspective,
  type LensProps,
  type TraceAnswer,
} from "@kb/graph";
import {
  hashTagColor,
  type BulletAppearance,
  type EdnRunner,
  logWarn,
  type NodeLinkGraph,
  type NodeLinkGraphs,
  type NodeLinkNode,
  queryFamilyViewNodes,
  schemaOf,
  tagColorOf,
  tagPalette,
  type TagBadge,
  type TagPalette,
  trashedOf,
  UNTAGGED_COLOR,
} from "@kb/ui-sdk";
import { chipTagsOf, refName, refStateOf, SYSTEM_IDS } from "@kb/model";
import { drawable } from "./graph-connections";
import { pictureOf } from "./graph-picture";

/** A tag a graph node wears, as its card says it. */
export type LensTag = Pick<TagBadge, "id" | "name" | "state">;

/**
 * A node as the graph draws it: the kit's node-link node (`NodeLinkNode`),
 * with what the lens mapped it to.
 */
export interface LensNode extends NodeLinkNode {
  color: string;
  size: number;
  /** Human presentation of the cluster identity, resolved before renderer projection. */
  clusterLabel?: string;
  /** Of the node its cluster is of; absent for a cluster that is of none, as `colorState` is. */
  clusterState?: RefState;
  tags: LensTag[];
  weight?: number;
  colorKey?: string;
  colorLabel?: string;
  colorState?: RefState;
  /** The bullet the outline draws for this node, where a renderer draws it so (`lib/bullet-mode`). */
  bullet?: BulletAppearance;
}

/**
 * The lens graph as the graph draws it: the kit's node-link graph
 * (`NodeLinkGraph`), with each node the graph's (`LensNode`) and each edge
 * the projection's own (`@kb/graph`'s `LensEdge`), kind included.
 */
export interface GraphLens extends NodeLinkGraph {
  nodes: LensNode[];
  edges: LensEdge[];
  /** Nodes dropped by max-nodes cap. */
  dropped: number;
  /** Query parse/exec error message, if any. */
  queryError: string | null;
}

/** What a node is called in the workspace graph (`refName`). */
function nameOf(id: string, byId: Map<string, WireNode>): string {
  return refName(id, (ref) => byId.get(ref));
}

/**
 * The tag a node is grouped and coloured by: the first its chips show
 * (`chipTagsOf`) that is there, else the first, which is gone and gives it no
 * colour. `byId` is the whole workspace graph, so the default palette is its
 * palette.
 */
export function firstTagOf(
  wire: WireNode,
  byId: Map<string, WireNode>,
  palette: TagPalette = tagPalette(byId),
): { id: string; color: string } | null {
  const tags = chipTagsOf(wire, (ref) => byId.get(ref));
  const id = tags.find((tag) => byId.has(tag)) ?? tags[0];
  if (id === undefined) return null;
  return { id, color: tagColorOf(id, palette) || UNTAGGED_COLOR };
}

/**
 * The graphs: the view nodes whose view is a renderer, by the query that says
 * so (`familyViewNodesQuery`), in label order. None until that query is answered.
 */
export function listPerspectiveNodes<T extends Pick<WireNode, "id" | "text">>(
  run: EdnRunner,
  graph: { readonly get: (id: string) => T | undefined },
): T[] {
  return [...new Set(queryFamilyViewNodes(run, "graph.renderer"))]
    .flatMap((id) => graph.get(id) ?? [])
    .toSorted((a, b) => a.text.localeCompare(b.text) || a.id.localeCompare(b.id));
}

/**
 * Decode a graph view node (`@kb/graph`'s `decodePerspective`), with what it
 * had to ignore reported through the ui log seam, naming the node.
 */
export function parsePerspective(node: Pick<WireNode, "id" | "text" | "props">): LensPerspective {
  return decodePerspective(node, lensReport(node.id));
}

/**
 * The lens a node's props declare (`@kb/views`' `decodeLensConfig`), with
 * what it had to ignore reported through the ui log seam. `subject` names the
 * node in what the log reports.
 */
export function lensConfig(props: NodeProps, subject = ""): LensProps {
  return decodeLensConfig(props, lensReport(subject));
}

/** Where a lens prop the UI had to ignore goes: the log, naming `subject`. */
export function lensReport(subject = ""): (warning: string) => void {
  return (warning) => logWarn(`[graph-lens] ${subject === "" ? "" : `${subject}: `}${warning}`);
}

/** parentOf map from children[] within an optional id set. */
export function buildParentMap(
  wireNodes: readonly WireNode[],
  nodeSet?: ReadonlySet<string>,
): Map<string, string> {
  const parentOf = new Map<string, string>();
  for (const n of wireNodes) {
    if (nodeSet && !nodeSet.has(n.id)) continue;
    for (const child of n.children) {
      if (nodeSet && !nodeSet.has(child)) continue;
      if (!parentOf.has(child)) parentOf.set(child, n.id);
    }
  }
  return parentOf;
}

/**
 * Resolve cluster key for a node.
 * Modes: `tag:<id>` | `prop:<id>` | `parent` | `none` (default).
 */
interface LensCluster {
  key: string;
  label: string;
  /** The node it is of; absent for one that is of none. */
  of?: string;
}

function resolveCluster(
  wire: WireNode,
  byId: Map<string, WireNode>,
  parentOf: Map<string, string>,
  clusterBy: string,
): LensCluster {
  const none = { key: "none", label: "All nodes" };
  const untagged = { key: "untagged", label: "Untagged" };
  const node = (id: string): LensCluster => ({ key: id, label: nameOf(id, byId), of: id });
  const mode = (clusterBy || DEFAULT_CLUSTER_BY).trim();
  if (mode === "tag") {
    const tag = firstTagOf(wire, byId);
    return tag ? node(tag.id) : untagged;
  }
  if (mode === "parent") {
    const parent = parentOf.get(wire.id);
    return parent !== undefined ? node(parent) : { key: "root", label: "Top level" };
  }
  if (mode.startsWith("tag:")) {
    const id = mode.slice(4).trim();
    return id && (wire.props[SYSTEM_IDS.typeField] ?? []).some((v) => v.t === "ref" && v.v === id)
      ? node(id)
      : untagged;
  }
  if (mode.startsWith("prop:")) {
    const values = wire.props[mode.slice(5).trim()] ?? [];
    const ref = values.find((v) => v.t === "ref");
    if (ref) return node(ref.v);
    const value = values[0];
    return value
      ? { key: `${value.t}:${String(value.v)}`, label: String(value.v) || "Untitled" }
      : none;
  }
  return none;
}

/** Identity lookup remains available to callers that do not render a label. */
export function resolveClusterKey(
  wire: WireNode,
  byId: Map<string, WireNode>,
  parentOf: Map<string, string>,
  clusterBy: string,
): string {
  return resolveCluster(wire, byId, parentOf, clusterBy).key;
}

/** Collect node ids from a datalog result set (first string column per row). */
export function idsFromQueryRows(rows: unknown[][], known: Set<string>): Set<string> {
  const out = new Set<string>();
  for (const row of rows) {
    const id = row.find((v): v is string => typeof v === "string" && known.has(v));
    if (id !== undefined) out.add(id);
  }
  return out;
}

export interface ExtractLensOptions {
  /** When true, keep the scaffolding (`@kb/graph`'s `visibleNodes`). Default false. */
  includeSystemNodes?: boolean;
  /**
   * Ontology scope: intersect the lens node set with these ids, so the graph
   * shows member nodes and their internal connections only. No new renderer —
   * an ontology is just another way of producing the node set (r5 §1.6).
   */
  restrictTo?: Set<string>;
}

function resolveNodeSet(
  run: EdnRunner,
  wireNodes: readonly WireNode[],
  perspective: LensPerspective,
  opts: ExtractLensOptions = {},
): { nodeSet: Set<string>; queryError: string | null } {
  const { includeSystemNodes: includeSystem = false, restrictTo } = opts;
  const edn = perspective.query.trim();
  // A query's rows are without what is in Trash already, unless it asks about it.
  const candidates = edn
    ? visibleNodes(wireNodes, { trashed: new Set(), includeSystem })
    : drawable(wireNodes, includeSystem);
  const all = new Set(
    candidates.flatMap(({ id }) => (!restrictTo || restrictTo.has(id) ? [id] : [])),
  );
  const drawn = (ids: Set<string>) =>
    rootedSet(wireNodes, tracedSet(wireNodes, ids, perspective), perspective);
  if (!edn) return { nodeSet: drawn(all), queryError: null };
  try {
    return { nodeSet: drawn(idsFromQueryRows(run(edn), all)), queryError: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logWarn("[graph-lens] lens.query failed:", msg);
    return { nodeSet: new Set(), queryError: msg };
  }
}

/**
 * The page's one trace read: the paths between `from` and `to` over the
 * perspective's edge kinds and path count (`@kb/graph`'s `traceOf`, the read
 * the server's `graph.trace` runs), walking only `drawn`, the nodes the
 * graph's elision (`visibleNodes`) chose, and its two ends, as the server's
 * read does, and naming hops from every node the page holds.
 */
export function tracePerspective(
  nodes: readonly WireNode[],
  drawn: ReadonlySet<string>,
  perspective: LensPerspective,
  from: string,
  to: string,
): TraceAnswer {
  return traceOf(nodes, {
    from,
    to,
    kinds: perspective.edgeKinds,
    within: drawn,
    ...(perspective.tracePaths === null ? {} : { k: perspective.tracePaths }),
  });
}

/**
 * A saved trace's node set: the paths between its ends within `nodeSet`,
 * named from all of `nodes`, as the live trace's are. A perspective that
 * names no trace keeps the set it has.
 */
function tracedSet(
  nodes: readonly WireNode[],
  nodeSet: Set<string>,
  perspective: LensPerspective,
): Set<string> {
  const { traceFrom: from, traceTo: to } = perspective;
  if (from === null || to === null) return nodeSet;
  const { paths } = tracePerspective(nodes, nodeSet, perspective, from, to);
  return new Set(paths.flatMap((path) => path.nodes));
}

/** The lens a picture is drawn under: a saved trace is drawn whole, so no hop bound cuts its paths. */
function drawnLens(perspective: LensPerspective): LensPerspective {
  const { traceFrom, traceTo } = perspective;
  return traceFrom === null || traceTo === null ? perspective : { ...perspective, hops: null };
}

/**
 * A bounded walk starts at its focus whatever node that is, as a trace keeps
 * its ends: one the graph elides, or the query does not name.
 */
function rootedSet(
  nodes: readonly WireNode[],
  nodeSet: Set<string>,
  { focus, hops }: LensPerspective,
): Set<string> {
  if (focus === null || hops === null || !nodes.some((node) => node.id === focus)) return nodeSet;
  return nodeSet.add(focus);
}

function degreeMap(nodeIds: Iterable<string>, edges: readonly LensEdge[]): Map<string, number> {
  const deg = new Map<string, number>();
  for (const id of nodeIds) deg.set(id, 0);
  for (const e of edges) {
    deg.set(e.source, (deg.get(e.source) ?? 0) + 1);
    deg.set(e.target, (deg.get(e.target) ?? 0) + 1);
  }
  return deg;
}

export function resolveColor(
  wire: WireNode,
  byId: Map<string, WireNode>,
  colorBy: string,
  parentOf = buildParentMap([...byId.values()]),
  palette: TagPalette = tagPalette(byId),
): string {
  if (colorBy.startsWith("fixed:")) {
    return colorBy.slice("fixed:".length).trim() || DEFAULT_FIXED_COLOR;
  }
  if (colorBy.startsWith("prop:") || colorBy === "parent" || colorBy === "none") {
    return hashTagColor(resolveCluster(wire, byId, parentOf, colorBy).key);
  }
  // default: tag
  return firstTagOf(wire, byId, palette)?.color ?? UNTAGGED_COLOR;
}

export function resolveSize(sizeBy: string, degree: number, childCount: number): number {
  if (sizeBy === "fixed") return 5;
  if (sizeBy === "children") {
    return Math.max(3, Math.min(20, 3 + Math.sqrt(childCount) * 2.5));
  }
  // degree (default)
  return Math.max(3, Math.min(20, 3 + Math.sqrt(degree) * 2.5));
}

function resolveMeasure(wire: WireNode, sizeBy: string, degree: number): number {
  if (sizeBy.startsWith("prop:"))
    return Math.max(
      0,
      (wire.props[sizeBy.slice(5)] ?? []).reduce(
        (sum, value) => sum + (value.t === "num" && Number.isFinite(value.v) ? value.v : 0),
        0,
      ),
    );
  if (sizeBy === "fixed") return 1;
  return sizeBy === "children" ? wire.children.length : degree;
}

export function extractLensGraph(
  run: EdnRunner,
  wireNodes: readonly WireNode[],
  perspective: LensPerspective,
  opts: ExtractLensOptions = {},
): GraphLens {
  const byId = new Map(wireNodes.map((n) => [n.id, n]));
  const lens = drawnLens(perspective);
  const { nodeSet, queryError } = resolveNodeSet(run, wireNodes, lens, opts);
  const {
    nodes: keep,
    edges,
    dropped,
  } = pictureOf(nodeSet, collectEdges(wireNodes, nodeSet, new Set(perspective.edgeKinds)), lens);
  if (dropped > 0)
    logWarn(`[graph-lens] max-nodes=${perspective.maxNodes}: left out ${dropped} nodes`);
  const degrees = degreeMap(keep, edges);

  const parentOf = buildParentMap(wireNodes, keep);
  const palette = tagPalette(wireNodes);
  const trashed = trashedOf(schemaOf({ wireNodes }));
  const stateOf = (id: string): RefState => refStateOf(id, (ref) => byId.get(ref), trashed);
  const nodes: LensNode[] = [];
  for (const id of keep) {
    const wire = byId.get(id);
    if (!wire) continue;
    const color = resolveColor(wire, byId, perspective.colorBy, parentOf, palette);
    const cluster = resolveCluster(wire, byId, parentOf, perspective.clusterBy);
    const weight = resolveMeasure(wire, perspective.sizeBy, degrees.get(id) ?? 0);
    const size = perspective.sizeBy.startsWith("prop:")
      ? Math.max(3, Math.min(20, 3 + Math.sqrt(weight) * 2.5))
      : resolveSize(perspective.sizeBy, degrees.get(id) ?? 0, wire.children.length);
    const category = resolveCluster(
      wire,
      byId,
      parentOf,
      perspective.colorBy.startsWith("fixed:") ? "none" : perspective.colorBy,
    );
    const labelValues =
      perspective.labelBy?.startsWith("prop:") === true
        ? (wire.props[perspective.labelBy.slice(5)] ?? [])
        : [];
    const label = labelValues
      .map((value) => (value.t === "ref" ? nameOf(value.v, byId) : String(value.v)))
      .filter(Boolean)
      .join(", ");
    const tags = chipTagsOf(wire, (ref) => byId.get(ref)).map(
      (tag): LensTag => ({
        id: tag,
        name: nameOf(tag, byId),
        state: stateOf(tag),
      }),
    );
    nodes.push({
      id,
      label: label || nameOf(id, byId),
      color,
      size,
      weight,
      colorKey: category.key,
      colorLabel: category.label,
      ...(category.of !== undefined && { colorState: stateOf(category.of) }),
      clusterKey: cluster.key,
      clusterLabel: cluster.label,
      ...(cluster.of !== undefined && { clusterState: stateOf(cluster.of) }),
      tags,
      degree: degrees.get(id) ?? 0,
    });
  }
  return {
    nodes: nodes.toSorted((a, b) => a.id.localeCompare(b.id)),
    edges: [...edges],
    dropped,
    queryError,
  };
}

/**
 * The node-link graphs the graph answers for the page
 * (`NodeLinkGraphService`): a graph view node's lens graph, else the default
 * perspective's the graph page opens on, by the same extraction the page draws.
 */
export const lensGraphs: NodeLinkGraphs = {
  ofView: (run, wireNodes, viewId) => {
    const perspective = resolvePerspective(
      listPerspectiveNodes(run, new Map(wireNodes.map((n) => [n.id, n]))).map(parsePerspective),
      viewId,
    );
    return perspective === null ? null : extractLensGraph(run, wireNodes, perspective);
  },
};
