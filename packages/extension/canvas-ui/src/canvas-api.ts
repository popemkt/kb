/**
 * Client helpers for canvas doc IO.
 *
 * Logseq model: edges are drawings. Native bind is a one-shot prop write in
 * the document's own write; afterward the edge does not track/own the prop.
 * Bound vs unbound is computed at render time only (no reconciler writes).
 */
import { nodeName } from "@kb/model";
import {
  browserHost,
  type BrowserHost,
  type DocumentWrite,
  failureText,
  type GraphRead,
  type OutlineNode,
  type PropValue,
  type SchemaIndex,
  toast,
} from "@kb/ui-sdk";
import { ulid } from "ulid";
import {
  CANVAS_IDS,
  EMPTY_CANVAS_DOC,
  isCanvasNode,
  isNativeEdgeBound,
  parseCanvasDoc,
  stringifyCanvasDoc,
  type CanvasDoc,
  type CanvasEdge,
} from "@kb/canvas";

/** What the canvases are listed from: the rows the page shows, and the graph they are tagged in. */
type CanvasSource = Pick<GraphRead, "schema" | "outline">;

/** What a canvas's node holds in its document's field, as stored. */
export type StoredCanvas = readonly PropValue[];

export function storedCanvas(node: OutlineNode | undefined): StoredCanvas {
  return node?.props[CANVAS_IDS.canvasField] ?? [];
}

export function readCanvasDoc(node: OutlineNode | undefined): CanvasDoc {
  return canvasDocOf(storedCanvas(node));
}

/** The document `stored` holds; an empty canvas when it is none kb can read. */
export function canvasDocOf([raw]: StoredCanvas): CanvasDoc {
  if (raw?.t !== "str") return { nodes: [], edges: [] };
  try {
    return parseCanvasDoc(raw.v);
  } catch {
    return { nodes: [], edges: [] };
  }
}

/** The canvases the page shows (`outline`), by text. */
export function listCanvasNodes({ schema, outline }: CanvasSource): OutlineNode[] {
  return schema
    .naming(CANVAS_IDS.canvasTag)
    .flatMap((canvas) => outline.get(canvas.id) ?? [])
    .filter(isCanvasNode)
    .toSorted((a, b) => a.text.localeCompare(b.text));
}

function propLookupFromStore(
  nodes: ReadonlyMap<string, OutlineNode>,
): (nodeId: string, fieldId: string) => ReadonlyArray<{ t: string; v: unknown }> | undefined {
  return (nodeId, fieldId) => {
    const n = nodes.get(nodeId);
    return n?.props[fieldId];
  };
}

/** The canvases of the whole graph, as the Canvases sidebar section lists them. */
export function listCanvasNavItems(
  schema: SchemaIndex,
): Array<{ readonly id: string; readonly label: string }> {
  return listCanvasNodes({ schema, outline: schema }).map((n) => ({
    id: n.id,
    label: nodeName(n.id, (id) => schema.get(id)) || "Untitled canvas",
  }));
}

/** Render-time: a native edge whose field is no longer on its node, which both projections draw faint. */
export function edgeUnbound(edge: CanvasEdge, nodes: ReadonlyMap<string, OutlineNode>): boolean {
  return (
    edge.kbLink?.mode === "native" &&
    !!edge.kbLink.fieldId &&
    !isNativeEdgeBound(edge, propLookupFromStore(nodes))
  );
}

export function hasPropRef(
  nodes: ReadonlyMap<string, OutlineNode>,
  sourceId: string,
  fieldId: string,
  targetId: string,
): boolean {
  const props = nodes.get(sourceId)?.props[fieldId] ?? [];
  return props.some((p) => p.t === "ref" && p.v === targetId);
}

/** One-shot native bind: the ref the source gains, unless it holds it already. */
export function planNativeBind(
  nodes: ReadonlyMap<string, OutlineNode>,
  sourceId: string,
  fieldId: string,
  targetId: string,
): DocumentWrite["also"] {
  if (hasPropRef(nodes, sourceId, fieldId, targetId)) return undefined;
  return { nodeId: sourceId, set: [{ field: fieldId, value: { t: "ref", v: targetId } }] };
}

/**
 * A new empty canvas, under `parent` when given (a page of its board), made
 * through `host` (the page's, unless a caller holds its own); its id, or
 * null when refused, which a toast says.
 */
export async function createCanvasNode(
  text = "Untitled canvas",
  parent?: string,
  host: Pick<BrowserHost, "invoke"> = browserHost(),
): Promise<string | null> {
  const id = ulid();
  const docStr = stringifyCanvasDoc(EMPTY_CANVAS_DOC);
  const receipt = await host.invoke("node.add", {
    text,
    id,
    tags: [CANVAS_IDS.canvasTag],
    parent: parent ?? null,
    props: [{ field: CANVAS_IDS.canvasField, value: { t: "str", v: docStr } }],
  });
  if (receipt.status === "failed") {
    toast(failureText(receipt));
    return null;
  }
  return id;
}
