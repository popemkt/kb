import { refName, tagIdsNamed, typeRefsOf, type KbNode, type NodeId } from "@kb/model";
import { markdownCell, renderText, type TemplateContext } from "@kb/contracts";

/**
 * What every docs template reads of the graph, said once: which nodes a tag
 * types, a field's value as text, and a node's fields as a list.
 */

/** Every node shown that a tag named `name` types; the tag may be in Trash, where it still does. */
export function nodesTagged(ctx: TemplateContext, name: string): KbNode[] {
  const tagIds = tagIdsNamed(ctx.nodes.values(), name);
  return ctx.shown.filter((node) => typeRefsOf(node).some((ref) => tagIds.has(ref)));
}

/** The rows' first column as distinct node ids, in the rows' order. */
export function rowIds(rows: unknown[][]): string[] {
  return [...new Set(rows.map((r) => r[0]).filter((v): v is string => typeof v === "string"))];
}

/** A value as text: a ref as its target's text, mentions resolved. */
function valueText(ctx: TemplateContext, value: KbNode["props"][string][number]): string {
  if (value.t === "ref") return refName(value.v, (id) => ctx.nodes.get(id));
  return renderText(String(value.v), ctx);
}

/** First value of the field named `field` on `node`, as text. */
export function propText(ctx: TemplateContext, node: KbNode, field: string): string | undefined {
  const fieldId = ctx.fieldIdByName(field);
  const value = fieldId === undefined ? undefined : node.props[fieldId]?.[0];
  return value === undefined ? undefined : valueText(ctx, value);
}

/** A field's text as a table cell, a dash where the node holds none. */
export function cell(value: string | undefined): string {
  return value === undefined || value === "" ? "—" : markdownCell(value);
}

/**
 * `node`'s values of `fields` (field node ids, in order) as a list, one
 * `- **field** — value` line each, its first value as `propText` reads it;
 * a field it holds no value of is left out.
 */
export function fieldLines(
  ctx: TemplateContext,
  node: KbNode,
  fields: readonly NodeId[],
): string[] {
  const lines: string[] = [];
  for (const fieldId of fields) {
    const first = node.props[fieldId]?.[0];
    const shown = first === undefined ? "" : valueText(ctx, first);
    if (shown === "") continue;
    const name = refName(fieldId, (id) => ctx.nodes.get(id));
    lines.push(`- **${name}** — ${shown.replaceAll(/\s*\n\s*/g, " ")}`);
  }
  return lines;
}
