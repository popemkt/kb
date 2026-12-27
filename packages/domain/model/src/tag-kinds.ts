/**
 * Which tags a node is, and which fields its tags template: the one reader
 * of each (DESIGN.md → Data model → Tags).
 *
 * A node's *chips* are its direct tags, the `sys.f.type` refs it carries
 * (`typeRefsOf`). Its *kinds* are what it is: those tags and every tag they
 * extend (`sys.f.extends`), so a `#meeting` that extends `#event` is an
 * event. Every question of membership ("is this an event?", "which nodes
 * may this field point at?", "which fields does this row show?") is asked
 * of its kinds, through {@link kindsOf} and {@link isA} (or, for a scan
 * that asks of every node, one {@link tagChains}), and never of the
 * chips. The two are kept apart for the same reason the badge list is kept
 * apart from the kind slot.
 *
 * A tag's chain ({@link tagAncestors}) is its `sys.f.extends` chain
 * (`refChain`): breadth first in declared order, each tag once, ending
 * where a cycle closes. What is nearer wins wherever a chain is read in order:
 * a tag's own fields, then each ancestor's; its own views, then theirs.
 */
import type { NodeId } from "./model.ts";
import { SYSTEM_IDS } from "./model.ts";
import { refValuesOf, typeRefsOf, type NodeLike } from "./node-like.ts";
import { refChain, type NodeLookup } from "./ref-chain.ts";
import { trashedIn } from "./trash.ts";

/**
 * The kinds of one graph, as one read of it asks them: each tag's chain is
 * walked once and kept, so a scan that asks of every node (a ref field's
 * targets, an ontology's tag members) pays for each tag's chain once rather
 * than once per node. Hold it for one read and drop it: it does not see the
 * graph change.
 */
export interface TagChains {
  /** `tag`, then every tag it extends, breadth first in declared order, each once. */
  readonly ancestors: (tag: NodeId) => readonly NodeId[];
  /** Every tag `node` is, each once: each tag it carries, in order, followed by its chain. */
  readonly kindsOf: (node: Pick<NodeLike, "props"> | undefined) => readonly NodeId[];
  /** Whether `node` is a `tag`. */
  readonly isA: (node: Pick<NodeLike, "props"> | undefined, tag: NodeId) => boolean;
}

export function tagChains(nodeOf: NodeLookup): TagChains {
  const chains = new Map<NodeId, readonly NodeId[]>();
  const ancestors = (tag: NodeId): readonly NodeId[] => {
    const kept = chains.get(tag);
    if (kept !== undefined) return kept;
    const walked = refChain(nodeOf, SYSTEM_IDS.extendsField, tag);
    chains.set(tag, walked);
    return walked;
  };
  return {
    ancestors,
    kindsOf: (node) => {
      const [only, ...more] = typeRefsOf(node);
      if (only === undefined) return [];
      if (more.length === 0) return ancestors(only);
      return [...new Set([only, ...more].flatMap(ancestors))];
    },
    isA: (node, tag) => typeRefsOf(node).some((carried) => ancestors(carried).includes(tag)),
  };
}

/** `tag`, then every tag it extends, breadth first in declared order, each once. */
export function tagAncestors(tag: NodeId, nodeOf: NodeLookup): readonly NodeId[] {
  return tagChains(nodeOf).ancestors(tag);
}

/** Every tag `node` is, each once: each tag it carries, in order, followed by its chain. */
export function kindsOf(
  node: Pick<NodeLike, "props"> | undefined,
  nodeOf: NodeLookup,
): readonly NodeId[] {
  return tagChains(nodeOf).kindsOf(node);
}

/** Whether `node` is a `tag`. */
export function isA(
  node: Pick<NodeLike, "props"> | undefined,
  tag: NodeId,
  nodeOf: NodeLookup,
): boolean {
  return tagChains(nodeOf).isA(node, tag);
}

/**
 * The nodes of `nodes` that are a `tag`, but for those in Trash, in the
 * map's order: every node of the tag and of each tag that extends it, as one
 * scan that walks each chain once. The map is the graph the chains are read
 * in, a tag in Trash among them.
 */
export function nodesOfKind<N extends Pick<NodeLike, "id" | "props" | "children">>(
  nodes: ReadonlyMap<NodeId, N>,
  tag: NodeId,
): N[] {
  const { isA: is } = tagChains((id) => nodes.get(id));
  const trashed = trashedIn(nodes);
  return [...nodes.values()].filter((node) => is(node, tag) && !trashed.has(node.id));
}

/**
 * The fields the templates of `tags` and of their chains name
 * (`sys.f.fields`), each once: the first tag's own in its order, then its
 * ancestors', then each next tag's that are not there yet. What a node of
 * those tags shows as its fields, whatever it holds. A tag cannot drop a
 * field it inherits, so every node of a tag has its ancestors' fields.
 */
export function templateFieldsOf(tags: readonly NodeId[], nodeOf: NodeLookup): NodeId[] {
  return [...templateSourcesOf(tags, nodeOf).keys()];
}

/**
 * The same fields as {@link templateFieldsOf}, in its order, each with the
 * tag of `tags` that brings it: the first tag whose chain templates it, the
 * tag itself when the field is an ancestor's. It is the tag a person sees on
 * the node, the chip, so a surface can say which chip a field came with.
 */
export function templateSourcesOf(
  tags: readonly NodeId[],
  nodeOf: NodeLookup,
): ReadonlyMap<NodeId, NodeId> {
  const { ancestors } = tagChains(nodeOf);
  const sources = new Map<NodeId, NodeId>();
  for (const tag of tags)
    for (const kind of ancestors(tag))
      for (const field of refValuesOf(nodeOf(kind), SYSTEM_IDS.fieldsField))
        if (!sources.has(field)) sources.set(field, tag);
  return sources;
}
