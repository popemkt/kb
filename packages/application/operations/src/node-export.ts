import { Effect } from "effect";
import { z } from "zod";
import { type ActionDefinition, KbCtx, requireNode } from "@kb/contracts";
import { syncDomain, type DomainError, type KbNode, type NodeId } from "@kb/model";
import type { TextFormats } from "@kb/outline-paste";

export const nodeExportDef = (formats: TextFormats) => {
  const defaults = formats.defaults;
  const format = z.enum(formats.ids);
  return {
    id: "node.export",
    title: "Export nodes",
    description:
      "Write nodes, and what is under them, as text in an outline format (DESIGN.md → Outline " +
      `formats): ${formats.choices("write", "described")}. A collapsed node's children are written; a node ` +
      "under another id given goes with it. refs says how a reference is written: label (its " +
      "words, the default), link ([[words]]) or id (its token as stored, everything by id, which " +
      "node.addTree reads back to the same nodes). Writing the text to a file is the caller's.",
    mode: { kind: "read" } as const,
    inputSchema: z.object({
      ids: z.array(z.string()).min(1),
      format: format.default(defaults.format),
      children: z.boolean().default(defaults.children),
      fieldsAndTags: z.boolean().default(defaults.fieldsAndTags),
      refs: z.enum(["label", "link", "id"]).default(defaults.refs),
      indent: z.enum(["spaces", "tabs"]).default(defaults.indent),
    }),
    outputSchema: z.object({
      format,
      mediaType: z.string(),
      text: z.string(),
    }),
  } satisfies ActionDefinition;
};
type ExportDef = ReturnType<typeof nodeExportDef>;

/**
 * `node.export`: the nodes `ids` names, projected and written by the
 * format's codec (`TextFormats.export`, the function the page's copy calls). An
 * id the store does not hold is refused.
 */
export const nodeExportEffect = Effect.fn("node.export")(function* (
  formats: TextFormats,
  input: z.infer<ExportDef["inputSchema"]>,
): Effect.fn.Return<z.infer<ExportDef["outputSchema"]>, DomainError, KbCtx> {
  const ctx = yield* KbCtx;
  for (const id of input.ids) yield* syncDomain(() => requireNode(ctx, id));
  let parents: Map<NodeId, NodeId> | null = null;
  const parentOf = (id: NodeId): NodeId | undefined => {
    parents ??= new Map(
      ctx.nodes.flatMap((node: KbNode) => node.children.map((child) => [child, node.id] as const)),
    );
    return parents.get(id);
  };
  return formats.export(
    input.ids,
    { nodeOf: (id) => ctx.index.getNode(id), parentOf, ownFields: ctx.rules.ownFields },
    input,
  );
});
