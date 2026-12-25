/**
 * Trace, suggest and the edges among a set as a host answers them: over the
 * nodes a host holds, walking only those it shows (`within`, the visible
 * ones) and the nodes a trace or suggestion is anchored at (a trace's ends,
 * a suggestion's subject), whatever they are, so a read that names a
 * scaffolding node starts there on every host. Every hop is
 * worded and every node named from all it holds — a relation's field is
 * scaffolding the walk never crosses, yet it names the hop. The server's
 * actions (`graph.trace`, `graph.suggest`) and the page's local read run
 * these same functions, so both hosts give one answer.
 */
import { isScaffolding, nodeName, relationInverseOf } from "@kb/model";
import { collectEdges, type LensEdge, type LensSource } from "./edges.ts";
import { explainHop, hopLabel, relationName, relationOfEdge, type HopLabels } from "./explain.ts";
import { ALL_EDGE_KINDS, drawsEdgeKind, type EdgeKind } from "./edge-kinds.ts";
import { projectionOf } from "./projection.ts";
import { suggest, type SuggestOptions, type SuggestReasons } from "./suggest.ts";
import { trace, TRACE_DEFAULTS, type TraceOptions, type TraceReasonCode } from "./trace.ts";

/** A hop as a reader reads it: which way its edge points, what it is called, and the sentence it makes. */
export interface TracedHop {
  readonly from: string;
  readonly to: string;
  readonly kind: EdgeKind;
  readonly forward: boolean;
  readonly label: string;
  readonly sentence: string;
}

export interface TracedPath {
  readonly nodes: readonly string[];
  readonly hops: readonly TracedHop[];
  readonly hubCost: number;
}

/** Why a trace found no path, in a sentence that names its ends and what the walk was held to. */
interface TraceReason {
  readonly code: TraceReasonCode;
  readonly message: string;
}

export interface TraceAnswer {
  readonly paths: readonly TracedPath[];
  readonly reason: TraceReason | null;
  readonly warnings: readonly string[];
}

/** The nodes a read may walk besides its anchors, by id; absent, every node it is given. */
interface WithinRequest {
  readonly within?: ReadonlySet<string>;
}

export interface TraceRequest extends TraceOptions, WithinRequest {
  readonly from: string;
  readonly to: string;
  readonly kinds?: readonly EdgeKind[];
}

/** The nodes among `nodes` a read walks: those `within` names and its `anchors`, or all of them. */
function walked(
  nodes: readonly LensSource[],
  within: ReadonlySet<string> | undefined,
  anchors: readonly string[],
) {
  if (within === undefined) return nodes;
  const kept = new Set([...within, ...anchors]);
  return nodes.filter((node) => kept.has(node.id));
}

export function traceOf(nodes: readonly LensSource[], request: TraceRequest): TraceAnswer {
  const { from, to, kinds = ALL_EDGE_KINDS, within, ...options } = request;
  const labels = hopLabelsOf(nodes);
  const over = walked(nodes, within, [from, to]);
  const result = trace(projectionOf(over, new Set(kinds)), from, to, options);
  return {
    paths: result.paths.map((path) => ({
      nodes: path.nodes,
      hubCost: path.hubCost,
      hops: path.hops.map((hop) => ({
        from: hop.from,
        to: hop.to,
        kind: hop.edge.kind,
        forward: hop.edge.source === hop.from,
        label: hopLabel(hop, labels),
        sentence: explainHop(hop, labels),
      })),
    })),
    reason:
      result.reason === null
        ? null
        : reasonOf(result.reason, request, labels, leftOut(nodes, over)),
    warnings: result.warnings,
  };
}

/** A count of something, as a sentence says it: "1 connection", "3 connections". */
export const counted = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;

/** Whether a read that walked `over` left out any of the store's scaffolding. */
function leftOut(nodes: readonly LensSource[], over: readonly LensSource[]): boolean {
  const kept = new Set(over);
  return nodes.some((node) => isScaffolding(node) && !kept.has(node));
}

/** The kinds a read was held to, as a sentence names them; nothing when it took every one. */
function byKinds(kinds: readonly EdgeKind[], labels: HopLabels): string {
  const asked = new Set(kinds);
  if (ALL_EDGE_KINDS.every((kind) => drawsEdgeKind(asked, kind))) return "";
  if (asked.size === 0) return " by any kind, as none was asked for,";
  const anyOf = new Intl.ListFormat("en-GB", { type: "disjunction" });
  return ` by ${anyOf.format([...asked].map((kind) => relationName(kind, labels)))}`;
}

/** The reason, true as it stands: a sentence with no limit in it would be read as a fact about the store. */
function reasonOf(
  code: TraceReasonCode,
  { from, to, kinds = ALL_EDGE_KINDS, visitCap, maxHops }: TraceRequest,
  labels: HopLabels,
  systemLeftOut: boolean,
): TraceReason {
  const { textOf } = labels;
  const joined = `${textOf(from)} and ${textOf(to)}${byKinds(kinds, labels)}`;
  const counting = systemLeftOut ? ", not counting system nodes" : "";
  const messages: Record<TraceReasonCode, string> = {
    "same-node": `${textOf(from)} is both ends of the trace.`,
    unreached: `Nothing connects ${joined} within ${counted(maxHops ?? TRACE_DEFAULTS.maxHops, "step")}${counting}.`,
    capped: `Stopped after visiting ${counted(visitCap ?? TRACE_DEFAULTS.visitCap, "node")}, before anything was found to connect ${joined}${counting}.`,
  };
  return { code, message: messages[code] };
}

/** A suggestion as a reader reads it: the candidate named, its score and its reasons. */
export interface SuggestedNode {
  readonly id: string;
  readonly text: string;
  readonly score: number;
  readonly reasons: SuggestReasons;
}

export interface SuggestRequest extends SuggestOptions, WithinRequest {
  readonly id: string;
  readonly kinds?: readonly EdgeKind[];
}

export function suggestOf(
  nodes: readonly LensSource[],
  request: SuggestRequest,
): readonly SuggestedNode[] {
  const { id, kinds = ALL_EDGE_KINDS, within, ...options } = request;
  const labels = hopLabelsOf(nodes);
  return suggest(projectionOf(walked(nodes, within, [id]), new Set(kinds)), id, options).map(
    (s) => ({
      ...s,
      text: labels.textOf(s.id),
    }),
  );
}

export interface EdgesRequest extends WithinRequest {
  readonly ids: readonly string[];
  readonly kinds?: readonly EdgeKind[];
}

/** An edge as a reader reads it: the projection's, named by its relation (`relationOfEdge`). */
export interface NamedEdge extends LensEdge {
  readonly label: string;
}

/** The ids a set keeps, and the edges among them. */
export interface EdgesAnswer {
  readonly nodes: readonly string[];
  readonly edges: readonly NamedEdge[];
}

/**
 * The edges among `ids`, as the projection draws them (`collectEdges`), each
 * named by its relation: of `ids`, only those `within` names are kept, once
 * each, in the order named, so what the graph elides draws no edge.
 */
export function edgesAmong(nodes: readonly LensSource[], request: EdgesRequest): EdgesAnswer {
  const { ids, kinds = ALL_EDGE_KINDS, within } = request;
  const kept = [...new Set(ids)].filter((id) => within === undefined || within.has(id));
  const labels = hopLabelsOf(nodes);
  const edges = collectEdges(nodes, new Set(kept), new Set(kinds));
  return {
    nodes: kept,
    edges: edges.map((edge) => ({ ...edge, label: relationOfEdge(edge, labels).label })),
  };
}

/**
 * The labels a node set gives a hop: a node by its name (`nodeName`), and a
 * relation by its field node's text, read back by the field's inverse label
 * when it has one. One with no name says so; an id is never a word.
 */
export function hopLabelsOf(nodes: readonly LensSource[]): HopLabels {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const nameOf = (id: string): string => nodeName(id, (ref) => byId.get(ref));
  return {
    textOf: (id) => nameOf(id) || "Untitled",
    relationOf: (fieldId) => ({
      label: nameOf(fieldId) || "Unnamed field",
      inverse: relationInverseOf(byId.get(fieldId)),
    }),
  };
}
