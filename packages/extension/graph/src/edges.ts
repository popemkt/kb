/**
 * The graph's edge projection: the edges of a node set, by kind. One
 * function every surface reads, so a renderer, the page's lens and a read on
 * the server draw the same edges from the same nodes.
 */
import type { KbNode } from "@kb/model";
import { nodeMentions } from "@kb/query";
import { drawsEdgeKind, type EdgeKind } from "./edge-kinds.ts";

/** What the projection reads of a node: a stored node and a wire node both are one. */
export type LensSource = Pick<KbNode, "id" | "text" | "props" | "children">;

/** One edge of the projection; parallel edges of one kind are one edge with their count as its weight. */
export interface LensEdge {
  source: string;
  target: string;
  kind: EdgeKind;
  weight: number;
}

/** An edge's identity: its kind and its ends, the one key `collectEdges` keeps unique. */
export function edgeKey(edge: Pick<LensEdge, "kind" | "source" | "target">): string {
  return `${edge.kind}:${edge.source}->${edge.target}`;
}

/**
 * The edges among `nodeSet` of the kinds in `kinds`, read from `nodes`,
 * mentions first, then children, then typed relations: an edge whose ends
 * are not both in the set, or that loops onto its source, is not drawn.
 *
 * The three edge kinds are provenance lenses over one relation, so each is
 * read from its own carrier: text tokens (the node's text and its text
 * values, `nodeMentions`), the children array, and ref prop values.
 * `:node/mentions` is deliberately NOT used: it is carrier-independent, so
 * querying it would double every ref-prop edge as a mention as well.
 *
 * The one place two carriers meet is a mention the source has also typed (it
 * holds the target in a ref field): one connection, not two, so the mention
 * folds into the first typed relation to that target, raising its weight. A
 * lens that draws mentions but not that field keeps the mention as it is,
 * because nothing here says what it means.
 */
export function collectEdges(
  nodes: readonly LensSource[],
  nodeSet: ReadonlySet<string>,
  kinds: ReadonlySet<EdgeKind>,
): LensEdge[] {
  const mentions: LensEdge[] = [];
  const children: LensEdge[] = [];
  const relations: LensEdge[] = [];
  const typed = [...kinds].some((kind) => kind === "ref-prop" || kind.startsWith("prop:"));
  for (const node of nodes) {
    if (!nodeSet.has(node.id)) continue;
    const own: LensEdge[] = [];
    if (typed)
      for (const [field, values] of Object.entries(node.props)) {
        const kind: EdgeKind = `prop:${field}`;
        if (drawsEdgeKind(kinds, kind))
          own.push(...edgesTo(node.id, refTargets(values), kind, nodeSet));
      }
    for (const edge of own) relations.push(edge);
    if (kinds.has("child"))
      for (const edge of edgesTo(node.id, node.children, "child", nodeSet)) children.push(edge);
    if (!kinds.has("mention")) continue;
    for (const mention of edgesTo(node.id, [...new Set(nodeMentions(node))], "mention", nodeSet)) {
      const relation = own.find((edge) => edge.target === mention.target);
      if (relation === undefined) mentions.push(mention);
      else relation.weight += mention.weight;
    }
  }
  return [...mentions, ...children, ...relations];
}

/** One edge from `source` to each of `targets` in the set but itself, its weight how often it is named. */
function edgesTo(
  source: string,
  targets: readonly string[],
  kind: EdgeKind,
  nodeSet: ReadonlySet<string>,
): Iterable<LensEdge> {
  const drawn = targets.filter((target) => target !== source && nodeSet.has(target));
  if (drawn.length <= 1) return drawn.map((target) => ({ source, target, kind, weight: 1 }));
  const edges = new Map<string, LensEdge>();
  for (const target of drawn) {
    const edge = edges.get(target);
    if (edge === undefined) edges.set(target, { source, target, kind, weight: 1 });
    else edge.weight += 1;
  }
  return edges.values();
}

/** The nodes a field's values refer to, in order, with repeats. */
function refTargets(values: LensSource["props"][string]): string[] {
  return values.flatMap((value) => (value.t === "ref" ? [value.v] : []));
}
