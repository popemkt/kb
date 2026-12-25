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
  graphBoxesOverlap,
  overlapsGraphLabel,
  reserveGraphLabel,
  type GraphLabelBox,
} from "./graph-label-layout.ts";

type LabelData = Parameters<Settings["defaultDrawNodeLabel"]>[1];
type LabelSettings = Parameters<Settings["defaultDrawNodeLabel"]>[2];
type DrawLinkLabel = Settings["defaultDrawEdgeLabel"];

/**
 * One frame's label layout, shared by the canvases that draw it (sigma's
 * label pass, then its hover pass): the drawn nodes' boxes, sampled once on
 * first use by either, the labels the label pass asked for, and the boxes
 * placed so far.
 *
 * Sigma asks for labels cell by cell, not by importance, so the label pass
 * only collects its requests; `placeGraphLabels` (after sigma has drawn)
 * places them in the shared priority order (`byLabelPriority`), each at its
 * node, clear of what the frame reserved first (a cluster's title), of every
 * label placed before it, and of every node at least as well connected
 * (`clearest`).
 * The hover pass draws between the two, so the node in focus takes its place
 * first, and a node has one label whichever pass drew it. The links' names
 * come last, each where it lies clear of every name before it.
 */
interface LabelFrame {
  readonly sample: (out: GraphNodeBox[]) => void;
  drawn: DrawnNodes | null;
  /** The boxes taken so far: reserved titles, then each placed label. */
  readonly placed: GraphLabelBox[];
  /** Where each node named so far has its label, by id. */
  readonly named: Map<string, LabelPlace>;
  readonly requests: LabelRequest[];
  readonly links: LinkLabelRequest[];
}

/** A label sigma asked for, and the canvas to draw it on. */
interface LabelRequest {
  readonly ctx: CanvasRenderingContext2D;
  readonly data: LabelData;
  readonly settings: LabelSettings;
}
const frames = new WeakMap<HTMLCanvasElement, LabelFrame>();

/** A link's name sigma asked for, and how far the link's middle stands off a straight line, per its length. */
interface LinkLabelRequest {
  readonly ctx: CanvasRenderingContext2D;
  readonly link: Parameters<DrawLinkLabel>[1];
  readonly from: Parameters<DrawLinkLabel>[2];
  readonly to: Parameters<DrawLinkLabel>[3];
  readonly settings: LabelSettings;
  readonly bend: number;
}

/** A drawn node's box, whose it is, and how connected the node is. */
export interface GraphNodeBox extends GraphLabelBox {
  readonly id: string;
  readonly degree: number;
}

/** A frame's drawn nodes, and the middle of them, which labels stand away from. */
interface DrawnNodes {
  readonly boxes: readonly GraphNodeBox[];
  readonly middle: { readonly x: number; readonly y: number };
}

function drawnIn(frame: LabelFrame): DrawnNodes {
  if (frame.drawn === null) {
    const boxes: GraphNodeBox[] = [];
    frame.sample(boxes);
    const sum = { x: 0, y: 0 };
    for (const box of boxes) {
      sum.x += box.x + box.width / 2;
      sum.y += box.y + box.height / 2;
    }
    const count = Math.max(1, boxes.length);
    frame.drawn = { boxes, middle: { x: sum.x / count, y: sum.y / count } };
  }
  return frame.drawn;
}

/** Who a label names: a node, by how well connected it counts as. */
interface LabelOwner {
  readonly id: string;
  readonly degree: number;
}

/**
 * How many of `nodes` a name of `owner` set at `box` covers: Infinity when
 * one of them is at least as well connected, for that one it may not cover.
 * It stays off a better connected one by half a line, so it is never read
 * as that one's name.
 */
function coveredBy(box: GraphLabelBox, owner: LabelOwner, nodes: readonly GraphNodeBox[]): number {
  const near = { ...box, y: box.y - box.height / 2, height: box.height * 2 };
  let covered = 0;
  for (const node of nodes) {
    if (!graphBoxesOverlap(node.degree > owner.degree ? near : box, node)) continue;
    if (node.id === owner.id) continue;
    if (node.degree >= owner.degree) return Infinity;
    covered += 1;
  }
  return covered;
}

/**
 * The best of `places` a label may take: clear of every label and title
 * placed before it, and of every other drawn node at least as well connected
 * as its own, covering the fewest of the rest; null when there is none. A
 * hub ringed by its leaves is still named, over a leaf rather than not at
 * all.
 */
function clearest(
  frame: LabelFrame,
  places: readonly LabelPlace[],
  owner: LabelOwner,
): LabelPlace | null {
  let best: LabelPlace | null = null;
  let fewest = Infinity;
  for (const place of places) {
    if (fewest === 0) break;
    if (overlapsGraphLabel(place.box, frame.placed)) continue;
    const covered = coveredBy(place.box, owner, drawnIn(frame).boxes);
    if (covered >= fewest) continue;
    best = place;
    fewest = covered;
  }
  return best;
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
    drawn: null,
    placed: [],
    named: new Map(),
    requests: [],
    links: [],
  };
  for (const canvas of canvases) frames.set(canvas, frame);
}

/** Take `box` for this frame's labels (a cluster's title); false when it is taken. */
export function reserveInGraphLabels(canvas: HTMLCanvasElement, box: GraphLabelBox): boolean {
  const frame = frames.get(canvas);
  return frame === undefined || reserveGraphLabel(box, frame.placed);
}

/** A name set where it may stand: its text, fitted to the room there, where that starts, and the box it covers. */
interface LabelPlace {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly box: GraphLabelBox;
}

/** How long a name may be, CSS pixels: one that finds no place is set half as long before it is left out. */
const LABEL_ROOMS = [GRAPH_LABEL_WIDTH, GRAPH_LABEL_WIDTH / 2];
/** The shortest a name beside the frame's edge is cut to, CSS pixels: less says nothing. */
const LEAST_ROOM = GRAPH_LABEL_WIDTH / 4;
/** The least space between a label's text and the frame's edge. */
const EDGE = GRAPH_LABEL_PAD + 2;

/** The size of the frame a label is drawn in, CSS pixels. */
function frameSize({ canvas }: CanvasRenderingContext2D) {
  const dpr = window.devicePixelRatio || 1;
  return { width: canvas.width / dpr, height: canvas.height / dpr };
}

/** Whether any of a node is in the frame its label is drawn in. */
function inFrame({ ctx, data: { x, y, size } }: LabelRequest): boolean {
  const { width, height } = frameSize(ctx);
  return x + size > 0 && x - size < width && y + size > 0 && y - size < height;
}

/** A node's name in its style, no longer than `room`; leaves the canvas set to its type. */
function nameIn({ ctx, data, settings }: LabelRequest, room: number): string {
  const { style } = labelLook();
  setGraphLabelType(ctx, style, settings.labelSize);
  return fitGraphLabel(
    graphLabelText(data.label ?? "", style),
    (text) => ctx.measureText(text).width,
    Math.max(LEAST_ROOM, Math.min(room, frameSize(ctx).width - 24)),
  );
}

/**
 * The places a node's `name` (`nameIn`) may stand, best first: beside its
 * node on the side away from `middle`, over or under it where the node is
 * nearly straight above or below, then its other sides. Beside the node the
 * name is cut to what is left up to the frame's edge, and has no place
 * where that is too little to read; over and under it, it is moved into the
 * frame, and has no place where that would put it on its own node while
 * another stands clear. A place that shows all of the name comes before one
 * that cuts it.
 */
function placesOf(
  { ctx, data, settings }: LabelRequest,
  name: string,
  middle: DrawnNodes["middle"],
): readonly LabelPlace[] {
  const { width, height } = frameSize(ctx);
  const measure = (text: string) => ctx.measureText(text).width;
  const long = measure(name);
  // The box a label covers: its text and padding, as tall as its halo draws.
  const half = (settings.labelSize + 7) / 2;
  const place = (text: string, length: number, x: number, y: number): LabelPlace => {
    const at = Math.max(half + 2, Math.min(y, height - half - 2));
    const wide = length + GRAPH_LABEL_PAD * 2;
    return {
      text,
      x,
      y: at,
      box: { x: x - GRAPH_LABEL_PAD, y: at - half, width: wide, height: half * 2 },
    };
  };
  // A pixel off the node, so rounding never puts the box on it.
  const gap = data.size + GRAPH_LABEL_PAD + 1;
  /** Beside the node, `space` wide: the name starts or ends where `from` says, for its own length. */
  const beside = (space: number, from: (length: number) => number) => {
    if (long <= space) return [place(name, long, from(long), data.y)];
    if (space < LEAST_ROOM) return [];
    const text = fitGraphLabel(name, measure, space);
    const length = measure(text);
    return [place(text, length, from(length), data.y)];
  };
  const [start, end] = [Math.max(EDGE, data.x + gap), Math.min(width - EDGE, data.x - gap)];
  const centred = Math.max(EDGE, Math.min(data.x - long / 2, width - long - EDGE));
  // A name is wide and low, so it stands over or under its node only where that is well up or down; the
  // node in the middle (a hub, within its own size of it) is named over itself, clear of what rings it.
  const [right, up] = [data.x - middle.x, (middle.y - data.y) / 2];
  const places = [
    { outward: up + data.size, at: [place(name, long, centred, data.y - data.size - half - 2)] },
    { outward: right, at: beside(width - EDGE - start, () => start) },
    { outward: -right, at: beside(end - EDGE, (length) => end - length) },
    { outward: -up, at: [place(name, long, centred, data.y + data.size + half + 2)] },
  ]
    .toSorted((a, b) => b.outward - a.outward)
    .flatMap(({ at }) => at)
    .toSorted((a, b) => Number(a.text !== name) - Number(b.text !== name));
  const own = {
    x: data.x - data.size,
    y: data.y - data.size,
    width: data.size * 2,
    height: data.size * 2,
  };
  const clear = places.filter((at) => !graphBoxesOverlap(at.box, own));
  return clear.length > 0 ? clear : places;
}

/** Where a node's name stands: at the clearest of its places (`clearest`), or of those it has set half as long; null for none. */
function placeOf(frame: LabelFrame, request: LabelRequest, owner: LabelOwner): LabelPlace | null {
  let tried = "";
  for (const room of LABEL_ROOMS) {
    const name = nameIn(request, room);
    // Set as long in both rooms, it has the same places: none.
    if (name === tried) break;
    tried = name;
    const at = clearest(frame, placesOf(request, name, drawnIn(frame).middle), owner);
    if (at !== null) return at;
  }
  return null;
}

/** Name a node at `at`: draw its label there and take the room for this frame. */
function setLabel(frame: LabelFrame, { ctx, data }: LabelRequest, at: LabelPlace): void {
  frame.placed.push(at.box);
  frame.named.set(data.key, at);
  const { ink, style } = labelLook();
  paintGraphLabel(ctx, at.text, { x: at.x, y: at.y, width: at.box.width }, style, ink);
}

/** Sigma's default hover plate is white; own label paint for both 2D views. */
export const drawGraphLabel: Settings["defaultDrawNodeLabel"] = (ctx, data, settings) => {
  if (data.label === null || data.label.length === 0) return;
  const frame = frames.get(ctx.canvas);
  const request = { ctx, data, settings };
  // A node panned out of the frame has no name: at the edge it would read as another's.
  if (frame === undefined || !inFrame(request)) return;
  if (ctx.canvas.classList.contains("sigma-labels")) {
    // The label pass: placed later, in priority order.
    frame.requests.push(request);
    return;
  }
  // The hover pass: always drawn, where the frame already named the node, else
  // wherever covers the fewest other nodes.
  const at =
    frame.named.get(data.key) ??
    placeOf(frame, request, { id: data.key, degree: Infinity }) ??
    placesOf(request, nameIn(request, GRAPH_LABEL_WIDTH), drawnIn(frame).middle)[0];
  if (at !== undefined) setLabel(frame, request, at);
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
 * Place and draw the labels this frame asked for, once sigma has drawn:
 * the nodes' in priority order, then the links'. `canvas` is any of the
 * frame's.
 */
export function placeGraphLabels(canvas: HTMLCanvasElement): void {
  const frame = frames.get(canvas);
  if (frame === undefined) return;
  placeNodeLabels(frame);
  for (const request of frame.links.splice(0)) placeLinkLabel(frame, request);
}

/** Each node's label in its place (`placeOf`), or left out where it has none. */
function placeNodeLabels(frame: LabelFrame): void {
  const requests = frame.requests
    .splice(0)
    .toSorted((a, b) => byLabelPriority(rankOf(a.data), rankOf(b.data)));
  for (const request of requests) {
    const { id, degree, matched } = rankOf(request.data);
    if (frame.named.has(id)) continue;
    // What a search names is asked for by name: it may stand over any node, never over another label.
    const at = placeOf(frame, request, { id, degree: matched ? Infinity : degree });
    if (at !== null) setLabel(frame, request, at);
  }
}

/**
 * How sigma draws the names of links whose middle stands `bend` of their
 * length off a straight line: each is asked for here, and placed after the
 * nodes' (`placeGraphLabels`).
 */
export function graphLinkLabels(bend: number): DrawLinkLabel {
  return (ctx, link, from, to, settings) => {
    if (typeof link.label !== "string" || link.label.length === 0) return;
    frames.get(ctx.canvas)?.links.push({ ctx, link, from, to, settings, bend });
  };
}

/** The shortest a link's name is cut to: a letter or two of a verb says nothing. */
const LEAST_LINK_NAME = 4;

/**
 * Draw a link's name along its middle, under the line and never upside down,
 * cut to the room between its two discs: when it lies clear of every name
 * placed before it, a node's or a link's, else not at all. A slanted name
 * takes the squares it runs through, not the box round them.
 */
function placeLinkLabel(frame: LabelFrame, request: LinkLabelRequest): void {
  const { ctx, link, from, to, settings, bend } = request;
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const length = Math.hypot(dx, dy);
  const room = length - from.size - to.size;
  if (room <= 0) return;
  const size = settings.edgeLabelSize;
  ctx.font = `${settings.edgeLabelWeight} ${size}px ${settings.edgeLabelFont}`;
  const name = link.label ?? "";
  const text = fitGraphLabel(name, (value) => ctx.measureText(value).width, room);
  if (text !== name && text.length < LEAST_LINK_NAME) return;
  const width = ctx.measureText(text).width;
  const middle = (from.size + room / 2) / length;
  const at = { x: from.x + dx * middle + dy * bend, y: from.y + dy * middle - dx * bend };
  // The way the name reads, and the way down from it, which is where it hangs.
  const turn = dx < 0 ? -1 : 1;
  const along = { x: (dx / length) * turn, y: (dy / length) * turn };
  const drop = link.size / 2 + size;
  const squares = Array.from({ length: Math.ceil(width / size) + 1 }, (_, i, half = width / 2) => {
    const s = Math.min(i * size, width) - half;
    const down = drop - size / 2;
    const [x, y] = [at.x + along.x * s - along.y * down, at.y + along.y * s + along.x * down];
    return { x: x - size / 2, y: y - size / 2, width: size, height: size };
  });
  if (squares.some((square) => overlapsGraphLabel(square, frame.placed))) return;
  frame.placed.push(...squares);
  ctx.save();
  ctx.fillStyle = settings.edgeLabelColor.color ?? labelLook().ink.text;
  ctx.translate(at.x, at.y);
  ctx.rotate(Math.atan2(along.y, along.x));
  ctx.fillText(text, -width / 2, drop);
  ctx.restore();
}

export const drawGraphHover: Settings["defaultDrawNodeHover"] = (ctx, data, settings) => {
  ctx.beginPath();
  ctx.arc(data.x, data.y, data.size + 3, 0, Math.PI * 2);
  ctx.strokeStyle = labelLook().ink.text;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  drawGraphLabel(ctx, data, settings);
};
