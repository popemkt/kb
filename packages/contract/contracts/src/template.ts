import { Context } from "effect";
import { mentionReading, replaceMentions, type KbNode, type NodeId } from "@kb/model";

/**
 * Render templates: named functions (query rows → markdown). No
 * template-language dependency — a docs view node (`sys.f.view.template`)
 * references a template by id, and the registry resolves it.
 *
 * Templates are policy, so core ships none: they arrive through the
 * extension contract exactly like actions do, and the registry namespaces
 * them `ext.<file>.<template>` with optional bare-id aliases.
 * Every template must be deterministic — same rows + nodes, same bytes.
 */
export interface TemplateContext {
  /** Every node by its id, those in Trash too: what a row names, and the name of whatever a node names. */
  nodes: Map<NodeId, KbNode>;
  /**
   * The stored nodes that are not in Trash: what a template finds beside its
   * rows, it finds here. A node made of a file, as a saved query's is, is in
   * {@link nodes} alone.
   */
  shown: readonly KbNode[];
  /** Unique-text lookup among sys.field nodes; undefined if absent or ambiguous. */
  fieldIdByName(name: string): NodeId | undefined;
}

export type TemplateFn = (rows: unknown[][], ctx: TemplateContext) => string;

/**
 * Render-backbone text helper. Templates themselves are policy and live in
 * extensions; resolving `[[id|label]]` mentions against the graph is
 * mechanism, so it ships beside {@link TemplateContext} and is offered to
 * template authors. `text` as markdown with each reference read as
 * `mentionReading` says (DESIGN.md → Display text). The rest of the markup stays, since a
 * template writes markdown.
 */
export function renderText(text: string, ctx: TemplateContext): string {
  return replaceMentions(
    text,
    (mention) => mentionReading(mention, (ref) => ctx.nodes.get(ref)).name,
  );
}

/** `text` as one markdown table cell's: on one line, with each `|`, which would end the cell, escaped. */
export function markdownCell(text: string): string {
  return text.replaceAll("|", "\\|").replaceAll(/\s*\n\s*/g, " ");
}

export interface ExtensionTemplate {
  /** Local id; the registry namespaces it as `ext.<file>.<id>`. */
  id: string;
  /** Extra top-level ids this template also answers to (compat shims). */
  aliases?: readonly string[];
  template: TemplateFn;
}

/** Resolved templates for a kb root, keyed by namespaced id and by alias. */
export class TemplateRegistry extends Context.Service<
  TemplateRegistry,
  ReadonlyMap<string, TemplateFn>
>()("kb/TemplateRegistry") {}
