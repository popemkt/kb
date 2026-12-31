import {
  cn,
  nameIn,
  currentContributions,
  NodeSectionPoint,
  type OutlineNode,
  type SchemaIndex,
} from "@kb/ui-sdk";

/** A crumb's look: Home's, a node's, the current node's and "…" alike. */
export const CRUMB = cn(
  "rounded-sm px-1.5 py-0.5",
  "text-muted-foreground hover:text-foreground hover:bg-foreground/5",
  "transition-colors duration-100",
);

/** One crumb: the node it opens and its name. */
export interface Crumb {
  readonly id: string;
  readonly text: string;
}

/**
 * The path from `home` down to `root`, `home` left out: an outline's crumbs,
 * each named by its row's name (`nameIn`, DESIGN.md → Display text), Untitled
 * when it has none.
 */
export function crumbsTo(
  root: string,
  home: string,
  nodes: ReadonlyMap<string, OutlineNode>,
  schema: SchemaIndex,
): Crumb[] {
  const chain: Crumb[] = [];
  const sections = currentContributions(NodeSectionPoint);
  const seen = new Set<string>();
  let id: string | null = root;
  while (id !== null && id !== home && !seen.has(id)) {
    seen.add(id);
    const node = nodes.get(id);
    if (node === undefined) break;
    for (const { value } of sections) {
      const owner = value.pageOwner?.(id, node.parentId);
      if (owner !== undefined && schema.has(owner)) {
        chain.unshift({ id, text: value.title });
        if (owner !== home) chain.unshift({ id: owner, text: nameIn(schema, owner) || "Untitled" });
        return chain;
      }
    }
    chain.unshift({ id, text: nameIn(schema, id) || "Untitled" });
    id = node.parentId;
  }
  return chain;
}
