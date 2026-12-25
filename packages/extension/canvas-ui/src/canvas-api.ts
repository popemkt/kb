/**
 * Client helpers for canvas doc IO.
 *
 * Logseq model: edges are drawings. Native bind is a one-shot prop write via
 * ext.canvas.tx.apply; afterward the edge does not track/own the prop.
 * Bound vs unbound is computed at render time only (no reconciler writes).
 */
import { nodeName } from "@kb/model";
import {
  browserHost,
  logError,
  type BrowserHost,
  type GraphRead,
  type OutlineNode,
  type PropValue,
  type SchemaIndex,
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

export function readCanvasDoc(node: OutlineNode | undefined): CanvasDoc {
  if (!node) return { nodes: [], edges: [] };
  const raw = node.props[CANVAS_IDS.canvasField]?.[0];
  if (!raw || raw.t !== "str" || typeof raw.v !== "string") {
    return { nodes: [], edges: [] };
  }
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

/**
 * Live-sync canvas JSON from the store on rev bumps: `adopt` takes in what
 * the store holds (an edit made elsewhere is one undo step: `adoptStored`).
 * When busy (drag/dirty), skip — never clobber in-progress local edits.
 * No orphan pruning / no persist-back.
 */
export function syncDocOnRev(
  canvasId: string,
  nodes: ReadonlyMap<string, OutlineNode>,
  opts: {
    adopt: (doc: CanvasDoc) => void;
    isBusy: () => boolean;
  },
): void {
  if (opts.isBusy()) return;
  opts.adopt(readCanvasDoc(nodes.get(canvasId)));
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

/** One-shot native bind: setProps only if the triple is not already present. */
export function planNativeBind(
  nodes: ReadonlyMap<string, OutlineNode>,
  sourceId: string,
  fieldId: string,
  targetId: string,
): { setProps?: { field: string; value: PropValue }[]; skip: boolean } {
  if (hasPropRef(nodes, sourceId, fieldId, targetId)) {
    return { skip: true };
  }
  return {
    skip: false,
    setProps: [{ field: fieldId, value: { t: "ref", v: targetId } }],
  };
}

/**
 * Persist canvas JSON (+ optional one-shot prop ops) atomically on the server.
 * A single node.update cannot reproduce this action: it replaces the canvas
 * document while optionally updating a second node in the same transaction.
 * The WebSocket echo is therefore the only local graph write.
 */
export async function persistCanvasDoc(
  canvasId: string,
  doc: CanvasDoc,
  opts?: {
    propTargetId?: string;
    setProps?: { field: string; value: PropValue }[];
    unsetProps?: { field: string; value?: unknown }[];
  },
): Promise<boolean> {
  const receipt = await browserHost().invoke("ext.canvas.tx.apply", {
    canvasId,
    doc: stringifyCanvasDoc(doc),
    propTargetId: opts?.propTargetId,
    setProps: opts?.setProps,
    unsetProps: opts?.unsetProps,
  });
  if (receipt.status === "failed") {
    logError("[kb/canvas] tx.apply failed:", receipt.message);
    return false;
  }
  return true;
}

/**
 * A new empty canvas, under `parent` when given (a page of its board), made
 * through `host` (the page's, unless a caller holds its own); its id, or
 * null when refused.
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
    logError("[kb/canvas] create failed:", receipt.message);
    return null;
  }
  return id;
}
