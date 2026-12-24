import type { Settings } from "sigma/settings";
import { readTokenColor } from "@kb/ui-sdk";
import {
  GRAPH_LABEL_PAD,
  graphLabelText,
  paintGraphLabel,
  setGraphLabelType,
  type GraphLabelInk,
  type GraphLabelStyle,
} from "./graph-label-paint.ts";
import { DEFAULT_GRAPH_THEME } from "./graph-themes";
import {
  byLabelPriority,
  fitGraphLabel,
  GRAPH_LABEL_WIDTH,
  overlapsGraphLabel,
  reserveGraphLabel,
  type GraphLabelBox,
} from "./graph-label-layout.ts";

type LabelData = Parameters<Settings["defaultDrawNodeLabel"]>[1];
type LabelSettings = Parameters<Settings["defaultDrawNodeLabel"]>[2];

/**
 * One frame's label layout, shared by the canvases that draw it (sigma's
 * label pass, then its hover pass): the drawn nodes' boxes, sampled once on
 * first use by either, the labels the label pass asked for, and the boxes
 * placed so far.
 *
 * Sigma asks for labels cell by cell, not by importance, so the label pass
 * only collects its requests; `placeGraphLabels` (after sigma has drawn)
 * places them in the shared priority order (`byLabelPriority`), each beside
 * its node, clear of what the frame reserved first (a cluster's title), of
 * every label placed before it, and of every node at least as well connected.
 * The hover pass draws between the two, so the node in focus takes its place
 * first, and a node has one label whichever pass drew it.
 */
interface LabelFrame {
  readonly sample: (out: GraphNodeBox[]) => void;
  nodes: GraphNodeBox[] | null;
  /** The boxes taken so far: reserved titles, then each placed label. */
  readonly placed: GraphLabelBox[];
  /** Where each node named so far has its label, by id. */
  readonly named: Map<string, LabelPlace>;
  readonly requests: { ctx: CanvasRenderingContext2D; data: LabelData; settings: LabelSettings }[];
}
const frames = new WeakMap<HTMLCanvasElement, LabelFrame>();

/** A drawn node's box, and how connected the node is. */
export interface GraphNodeBox extends GraphLabelBox {
  readonly degree: number;
}

function nodesOf(frame: LabelFrame): GraphNodeBox[] {
  if (frame.nodes === null) {
    const nodes: GraphNodeBox[] = [];
    frame.sample(nodes);
    frame.nodes = nodes;
  }
  return frame.nodes;
}

/**
 * Whether a label of a node with `degree` may take `box`: clear of every
 * label and title placed before it, and of every drawn node at least as well
 * connected. A label may cover a lesser node: a hub ringed by its leaves is
 * still named, over a leaf rather than not at all.
 */
function reserveFor(frame: LabelFrame, box: GraphLabelBox, degree: number): boolean {
  const blocking = nodesOf(frame).filter((node) => node.degree >= degree);
  return !overlapsGraphLabel(box, blocking) && reserveGraphLabel(box, frame.placed);
}

/**
 * How labels are painted: the theme's label style, and the ink and ground
 * read from the tokens once per appearance (`setGraphLabelPaint`) rather
 * than once per label per frame — each token read is a style recalculation.
 */
let look: { ink: GraphLabelInk; style: GraphLabelStyle } | null = null;
export function setGraphLabelPaint(ink: GraphLabelInk, style: GraphLabelStyle): void {
  look = { ink, style };
}
function labelLook(): { ink: GraphLabelInk; style: GraphLabelStyle } {
  look ??= {
    ink: { text: readTokenColor("--foreground"), ground: readTokenColor("--background") },
    style: DEFAULT_GRAPH_THEME.labels,
  };
  return look;
}
/**
 * Start a frame's label layout. `sampleNodes` writes the drawn nodes' boxes:
 * a label is placed beside its node, never over another, so a label in a
 * dense cluster moves to its node's other side or is left out (collision
 * avoidance thins labels where nodes crowd).
 *
 * The sampler runs when the frame's first label is placed, not now. Sigma
 * announces a frame (`beforeRender`) before it re-processes node positions
 * and rebuilds its camera matrix; by the time it draws labels both are
 * current, so the boxes are this frame's, through a pan, a zoom or a layout
 * tick alike.
 */
export function resetGraphLabels(
  canvases: Iterable<HTMLCanvasElement>,
  sampleNodes: (out: GraphNodeBox[]) => void,
): void {
  const frame: LabelFrame = {
    sample: sampleNodes,
    nodes: null,
    placed: [],
    named: new Map(),
    requests: [],
  };
  for (const canvas of canvases) frames.set(canvas, frame);
}

/** Take `box` for this frame's labels (a cluster's title); false when it is taken. */
export function reserveInGraphLabels(canvas: HTMLCanvasElement, box: GraphLabelBox): boolean {
  const frame = frames.get(canvas);
  return frame === undefined || reserveFor(frame, box, Infinity);
}

/** Where a label may stand: its text's start and middle, and the box it covers. */
interface LabelPlace {
  readonly x: number;
  readonly y: number;
  readonly box: GraphLabelBox;
}

/**
 * A label's text, fitted and set in its style, and the places it may stand,
 * best first: right of its node, left of it, then centred above and below
 * it — a hub ringed by its neighbours on both sides is still labelled over
 * or under itself. Every place is clamped into the frame, and one the clamp
 * pushed back over the node itself is left out while another stands clear.
 */
function measured(ctx: CanvasRenderingContext2D, data: LabelData, settings: LabelSettings) {
  const { style } = labelLook();
  setGraphLabelType(ctx, style, settings.labelSize);
  const dpr = window.devicePixelRatio || 1;
  const viewportWidth = ctx.canvas.width / dpr;
  const viewportHeight = ctx.canvas.height / dpr;
  const text = fitGraphLabel(
    graphLabelText(data.label ?? "", style),
    (value) => ctx.measureText(value).width,
    Math.max(60, Math.min(GRAPH_LABEL_WIDTH, viewportWidth - 24)),
  );
  const width = ctx.measureText(text).width;
  // The box a label covers: its text and padding, as tall as its halo draws.
  const boxWidth = width + GRAPH_LABEL_PAD * 2;
  const half = (settings.labelSize + 7) / 2;
  const clampX = (at: number) =>
    Math.max(GRAPH_LABEL_PAD + 2, Math.min(at, viewportWidth - width - GRAPH_LABEL_PAD - 2));
  const clampY = (at: number) => Math.max(half + 2, Math.min(at, viewportHeight - half - 2));
  const place = (x: number, y: number): LabelPlace => ({
    x,
    y,
    box: { x: x - GRAPH_LABEL_PAD, y: y - half, width: boxWidth, height: half * 2 },
  });
  const gap = data.size + GRAPH_LABEL_PAD;
  const places: LabelPlace[] = [
    place(clampX(data.x + gap), clampY(data.y)),
    place(clampX(data.x - gap - width), clampY(data.y)),
    place(clampX(data.x - width / 2), clampY(data.y - data.size - half - 2)),
    place(clampX(data.x - width / 2), clampY(data.y + data.size + half + 2)),
  ];
  const own = {
    x: data.x - data.size,
    y: data.y - data.size,
    width: data.size * 2,
    height: data.size * 2,
  };
  const beside = places.filter((at) => !overlapsGraphLabel(at.box, [own]));
  return { text, width: boxWidth, places: beside.length > 0 ? beside : places };
}

function paint(ctx: CanvasRenderingContext2D, text: string, at: LabelPlace, width: number): void {
  const { ink, style } = labelLook();
  paintGraphLabel(ctx, text, { x: at.x, y: at.y, width }, style, ink);
}

/** Sigma's default hover plate is white; own label paint for both 2D views. */
export const drawGraphLabel: Settings["defaultDrawNodeLabel"] = (ctx, data, settings) => {
  if (data.label === null || data.label.length === 0) return;
  const frame = frames.get(ctx.canvas);
  if (frame !== undefined && ctx.canvas.classList.contains("sigma-labels")) {
    // The label pass: placed later, in priority order.
    frame.requests.push({ ctx, data, settings });
    return;
  }
  const { text, width, places } = measured(ctx, data, settings);
  const first = places[0];
  if (first === undefined) return;
  // The hover pass: always drawn, where the frame already named the node, else
  // wherever is clear of other nodes, else beside it.
  const nodes = frame === undefined ? [] : nodesOf(frame);
  const at =
    frame?.named.get(data.key) ?? places.find((p) => !overlapsGraphLabel(p.box, nodes)) ?? first;
  frame?.placed.push(at.box);
  frame?.named.set(data.key, at);
  paint(ctx, text, at, width);
};

/** A label's rank: sigma hands the node's own attributes through, `degree` and `matched` among them. */
function rankOf(data: LabelData) {
  return {
    id: data.key,
    degree: "degree" in data && typeof data.degree === "number" ? data.degree : 0,
    focus: data.highlighted === true ? 1 : 0,
    matched: "matched" in data && data.matched === true,
  };
}

/**
 * Place and draw this frame's requested labels on `canvas`, in priority
 * order: beside the node, clear of nodes and of what is placed already, or
 * not at all.
 */
export function placeGraphLabels(canvas: HTMLCanvasElement): void {
  const frame = frames.get(canvas);
  if (frame === undefined || frame.requests.length === 0) return;
  const requests = frame.requests
    .splice(0)
    .toSorted((a, b) => byLabelPriority(rankOf(a.data), rankOf(b.data)));
  for (const { ctx, data, settings } of requests) {
    if (frame.named.has(data.key)) continue;
    const { text, width, places } = measured(ctx, data, settings);
    const { degree, matched } = rankOf(data);
    // What a search names is asked for by name: it may stand over any node, never over another label.
    const over = matched ? Infinity : degree;
    const free = places.find((p) => reserveFor(frame, p.box, over));
    if (free === undefined) continue;
    frame.named.set(data.key, free);
    paint(ctx, text, free, width);
  }
}

export const drawGraphHover: Settings["defaultDrawNodeHover"] = (ctx, data, settings) => {
  ctx.beginPath();
  ctx.arc(data.x, data.y, data.size + 3, 0, Math.PI * 2);
  ctx.strokeStyle = labelLook().ink.text;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  drawGraphLabel(ctx, data, settings);
};
