/** A canvas as an SVG file, for `export.ts`: the family's painter (`canvasSvg`, `@kb/canvas`) over the graph's own words and relations. */
import type { KbNode } from "@kb/model";
import { canvasSvg, canvasWorld, isNativeEdgeBound, type CanvasDoc } from "@kb/canvas";

/** `doc`'s top view as one standalone SVG: its cards say what `readable`'s nodes do, and its edges what relates them. */
export function svgFile(doc: CanvasDoc, readable: readonly KbNode[]): string {
  const byId = new Map(readable.map((node) => [node.id, node]));
  return canvasSvg(doc, {
    nameOf: canvasWorld(readable).nameOf,
    bound: (edge) => isNativeEdgeBound(edge, (nodeId, fieldId) => byId.get(nodeId)?.props[fieldId]),
  });
}
