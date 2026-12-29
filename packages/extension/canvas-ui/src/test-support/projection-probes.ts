/**
 * The probes the canvas projection contracts read every projection with
 * (DESIGN-UI.md → Canvas → Projections): one per registered projection,
 * mounting the real renderer — the DOM stage, and the scene on the GPU
 * stand-ins (`@kb/ui-test-kit`) — and reading back what it drew in the same
 * projection-free terms, so one property holds both to the camera model and
 * to the paint model. The geometry contract and the look contract share them.
 * The look contract also reads the SVG export (`mountSvg`), which has no
 * camera, the same way.
 */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, beforeAll } from "vitest";
import { ClippingGroup, Color, Raycaster, Vector3, type Object3D } from "three/webgpu";
import {
  CANVAS_HEADS,
  CANVAS_PALETTE,
  type CanvasPaint,
  type CanvasAlign,
  type CanvasDoc,
  type CanvasFont,
  type CanvasProjectionKind,
  type CanvasVAlign,
  paletteToken,
  FLEX_PLACES,
  FONT_FACES,
  TEXT_ALIGNS,
  TONE_TOKENS,
  TYPE_STEPS,
  type CanvasTypeStep,
  type Tone,
  type ToneSource,
  canvasSvg,
} from "@kb/canvas";
import { edgeUnbound } from "../canvas-api";
import {
  cameraPose,
  panOfView,
  screenToPlane,
  type CanvasView,
  type ViewSize,
} from "../canvas-camera.ts";
import { CanvasCameraRig } from "../canvas-camera-rig";
import { toneColor, type CardLook } from "../canvas-card-face";
import { INK_PROPERTY } from "../canvas-dom-paint";
import { FIRST_GIZMO } from "../canvas-gizmo";
import type { DrawnEdge } from "../canvas-scene-edges";
import type { CanvasSelection } from "../canvas-selection";
import { TIMING_FALLBACK } from "@kb/ui-sdk";
import { fakeCanvasContexts, paintedOps, type PaintedOp } from "@kb/ui-test-kit";

/** What a probe mounts: the document, the shared selection, the viewport and the face look. */
export interface ProbeScene {
  readonly doc: CanvasDoc;
  readonly selection: CanvasSelection;
  readonly size: ViewSize;
  readonly look: CardLook;
}

/**
 * A look as a projection drew it, read back from what it drew; every colour
 * as `#rrggbb` (`hexOf`), however the projection said it.
 */
export interface DrawnLook {
  /** The outline's dash pattern and width, canvas units, and its colour; null for no outline. */
  readonly outline: {
    readonly pattern: readonly number[];
    readonly width: number;
    readonly color: string;
    /** Whether its ends and corners are round. */
    readonly round: boolean;
  } | null;
  /** The colour its ground is filled with; null for no ground. */
  readonly ground: string | null;
  /** The colour its words are set in; null for no words. */
  readonly ink: string | null;
  readonly opacity: number;
  /** How the item's own words are set; null for an item whose words are not its own. */
  readonly words: {
    readonly font: CanvasFont;
    readonly step: CanvasTypeStep;
    readonly align: CanvasAlign;
    readonly valign: CanvasVAlign;
  } | null;
}

/** What a card with nothing of its own to show says, as drawn: its words, their colour, and whether a line runs through them. */
interface DrawnWords {
  readonly words: string;
  readonly ink: string | null;
  readonly struck: boolean;
}

/** A line item as drawn, in its box's own units: its line, and each mark it wears with its colour. */
export interface DrawnLine {
  readonly line: readonly Point[];
  readonly marks: readonly { readonly points: readonly Point[]; readonly color: string }[];
}

/** What any painter drew, read back in its own terms: what the look contract holds. */
export interface LookProbe {
  /** Item ids drawn, back to front. */
  drawn(): string[];
  edges(): string[];
  /** An item's look as drawn. */
  paintOf(id: string): DrawnLook | null;
  /** An edge as drawn: its line's points and stroke, its opacity, its heads; null when not drawn. */
  edgeOf(id: string): DrawnEdge | null;
  /** A line item as drawn in its own box: the points of its line, and each mark's, in `itemMarks` order. */
  lineOf(id: string): DrawnLine | null;
  /** The words an item's face shows, run together in the order drawn; null when not drawn. */
  textOf(id: string): string | null;
  /** What a card with nothing of its own to show says (`barePaint`); null when not drawn. */
  bareOf(id: string): DrawnWords | null;
  update(next: CanvasDoc): Promise<void>;
  dispose(): void;
}

/** What a camera projection drew, read back: its look, and where it laid each item out on screen. */
interface Probe extends LookProbe {
  selected(): string[];
  /** An item's face corners as drawn, on screen. */
  cornersOf(id: string): { x: number; y: number }[] | null;
  /** The item drawn on top at a screen point. */
  topAt(point: { x: number; y: number }): string | null;
}

type Mount = (view: CanvasView, scene: ProbeScene) => Promise<Probe>;

type Point = { x: number; y: number };

/** The key of `table` whose value is `value`. */
function keyOf<K extends string, V>(table: Readonly<Record<K, V>>, value: V): K | undefined {
  return Object.keys(table)
    .filter((key): key is K => key in table)
    .find((key) => table[key] === value);
}

/** The design token a CSS `var()` names, or undefined. */
const tokenOf = (css: string) => /var\((--[\w-]+)\)/.exec(css)?.[1];

/** A colour as `#rrggbb`, in sRGB as it was given: how both projections' colours are compared. */
export const hexOf = (css: string) => `#${new Color(css).getHexString()}`;

/** A CSS colour the DOM painted a tone's source in, read back as that source: a token, or a paint. */
function sourceOfCss(css: string): ToneSource {
  const token = tokenOf(css);
  const own = token === undefined ? undefined : keyOf(TONE_TOKENS, token);
  if (own !== undefined) return own;
  const entry = CANVAS_PALETTE.find(({ id }) => token === paletteToken(id));
  const paint: CanvasPaint =
    entry === undefined ? { kind: "literal", css } : { kind: "palette", id: entry.id };
  return paint;
}

/** `css` split at its commas outside any brackets. */
function topLevelParts(css: string): string[] {
  const parts = [""];
  let depth = 0;
  for (const ch of css) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) parts.push("");
    else parts[parts.length - 1] += ch;
  }
  return parts.map((part) => part.trim());
}

/** A tone the DOM said as CSS (`toneCss`: a source, or `color-mix(in srgb, …)` of one over a tone), read back. */
function toneOfCss(css: string): Tone {
  const mixed = /^color-mix\(in srgb,(.*)\)$/.exec(css.trim())?.[1];
  if (mixed === undefined) return { of: sourceOfCss(css.trim()), amount: 1 };
  const [share = "", over = ""] = topLevelParts(mixed);
  const [, of = "", percent = "100"] = /^(.*)\s([\d.]+)%$/.exec(share) ?? [];
  return { of: sourceOfCss(of), amount: Number(percent) / 100, over: toneOfCss(over) };
}

/** A colour the DOM painted, resolved through `look` as the face texture resolves it; null for none. */
function domColor(css: string | null | undefined, look: CardLook): string | null {
  if (css === null || css === undefined || css === "" || css === "none") return null;
  return hexOf(toneColor(look, toneOfCss(css)));
}

/** How words aligned along a line read back from CSS or a canvas's `textAlign`. */
const alignOf = (css: string): CanvasAlign | undefined => keyOf(TEXT_ALIGNS, css);

/** How many steps a cubic of SVG path data is flattened in: fine enough for a long, tight curve. */
const CURVE_STEPS = 64;

/** SVG path data (M, L, C, Z) as a polygon, curves flattened. */
function pathPolygon(d: string): Point[] {
  const tokens = d.match(/[MLCZ]|-?[\d.]+(?:e-?\d+)?/g) ?? [];
  const points: Point[] = [];
  let i = 0;
  const num = () => Number(tokens[i++]);
  while (i < tokens.length) {
    const op = tokens[i++];
    if (op === "M" || op === "L") points.push({ x: num(), y: num() });
    else if (op === "C") {
      const from = points.at(-1) ?? { x: 0, y: 0 };
      const [x1, y1, x2, y2, x, y] = [num(), num(), num(), num(), num(), num()];
      for (let s = 1; s <= CURVE_STEPS; s++) {
        const t = s / CURVE_STEPS;
        const u = 1 - t;
        points.push({
          x: u * u * u * from.x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x,
          y: u * u * u * from.y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y,
        });
      }
    }
  }
  return points;
}

/** Whether `p` is inside `polygon` (even-odd). */
function inPolygon(p: Point, polygon: readonly Point[]) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i];
    const b = polygon[j];
    if (a === undefined || b === undefined) continue;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

/** The clip path a card's footprint layer is drawn and hit through, as a polygon in the card's box. */
function footprintOf(el: HTMLElement): Point[] | null {
  const layer = el.querySelector<HTMLElement>("[data-footprint]");
  const clip = layer?.style.clipPath ?? "";
  const d = /path\("(.*)"\)/.exec(clip)?.[1];
  return d === undefined ? null : pathPolygon(d);
}

/**
 * A solid's body as drawn: the subpaths of the path it is filled from (the
 * first of its paths, nonzero, so a point is in it when it is in any), as
 * polygons in canvas units.
 */
function bodyOf(el: HTMLElement): Point[][] {
  const d = el.querySelector("[data-body] path")?.getAttribute("d") ?? "";
  return d
    .split(/(?=M)/)
    .filter((part) => part.trim() !== "")
    .map(pathPolygon);
}

/**
 * What a browser does with a face's CSS `transform` and no perspective: the
 * `matrix3d` (column by column) about the box's centre, flattened onto the
 * screen — the 2 × 2 that x and y go through, and the shift. No transform
 * leaves the box where it is laid out.
 */
function flattened(el: HTMLElement) {
  const values = /matrix3d\(([^)]*)\)/.exec(el.style.transform)?.[1]?.split(",").map(Number);
  if (values === undefined) return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  const at = (i: number) => values[i] ?? Number.NaN;
  return { a: at(0), b: at(1), c: at(4), d: at(5), e: at(12), f: at(13) };
}

/** A face as the DOM lays it out: its box in canvas units, and its flattened transform. */
interface LaidFace {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly m: ReturnType<typeof flattened>;
}

/** A point of the face's own box (from its top left), where the browser draws it, canvas units. */
function drawnAt(f: LaidFace, q: Point) {
  const u = q.x - f.w / 2;
  const v = q.y - f.h / 2;
  return {
    x: f.x + f.w / 2 + f.m.a * u + f.m.c * v + f.m.e,
    y: f.y + f.h / 2 + f.m.b * u + f.m.d * v + f.m.f,
  };
}

/** A canvas point in the face's own box, or null where the face is seen edge-on. */
function onFace(f: LaidFace, p: Point) {
  const det = f.m.a * f.m.d - f.m.b * f.m.c;
  if (Math.abs(det) < 1e-6) return null;
  const dx = p.x - (f.x + f.w / 2) - f.m.e;
  const dy = p.y - (f.y + f.h / 2) - f.m.f;
  return {
    x: (f.m.d * dx - f.m.c * dy) / det + f.w / 2,
    y: (f.m.a * dy - f.m.b * dx) / det + f.h / 2,
  };
}

const noop = () => {};
const px = (v: string) => Number.parseFloat(v);

/** The face's laid-out box in canvas units, and its transform as the browser flattens it. */
function laidFace(el: HTMLElement): LaidFace | null {
  const laid = el.style.left === "" ? el.querySelector<HTMLElement>("[style*='left']") : el;
  if (laid === null) return null;
  const [x = 0, y = 0, w = 0, h = 0] = [
    laid.style.left,
    laid.style.top,
    laid.style.width,
    laid.style.height,
  ].map(px);
  return { x, y, w, h, m: flattened(laid) };
}

/** How a painter says an element's fill or stroke: as an attribute (the DOM), or in its style (the SVG export). */
type PaintRead = (el: Element | null | undefined, property: "fill" | "stroke") => string | null;

const attributePaint: PaintRead = (el, property) => el?.getAttribute(property) ?? null;

/** An element's own style declarations, by property. */
function declared(el: Element | null | undefined): Map<string, string> {
  const declarations = (el?.getAttribute("style") ?? "").split(";").flatMap((d) => {
    const at = d.indexOf(":");
    return at < 0 ? [] : [[d.slice(0, at).trim(), d.slice(at + 1).trim()] as const];
  });
  return new Map(declarations);
}

const stylePaint: PaintRead = (el, property) => declared(el).get(property) ?? null;

/** The outline an item's chrome strokes, or null for none. */
function outline2d(el: Element, look: CardLook, read: PaintRead): DrawnLook["outline"] {
  const path = el.querySelector("[data-outline-path]");
  const color = domColor(read(path, "stroke"), look);
  if (path === null || color === null) return null;
  const dashes = path.getAttribute("stroke-dasharray") ?? "";
  return {
    pattern: dashes === "" ? [] : dashes.split(" ").map(Number),
    width: Number(path.getAttribute("stroke-width")),
    color,
    round:
      path.getAttribute("stroke-linecap") === "round" &&
      path.getAttribute("stroke-linejoin") === "round",
  };
}

/** The colour an item's words are set in: the nearest colour set on them, or on what holds them. */
function ink2d(el: HTMLElement, look: CardLook): string | null {
  const words = el.querySelector<HTMLElement>("[data-words]");
  if (words === null) return null;
  const within = [words, ...words.querySelectorAll<HTMLElement>("*")];
  const holders: HTMLElement[] = [];
  for (let at = words.parentElement; at !== null && el.contains(at); at = at.parentElement) {
    holders.push(at);
  }
  const inked = [...within, ...holders].find((w) => w.style.color !== "");
  const color = inked?.style.color;
  return domColor(
    color === `var(${INK_PROPERTY})` ? inked?.style.getPropertyValue(INK_PROPERTY) : color,
    look,
  );
}

/** The region an item is cut to as drawn (its `[data-item-clip]`'s CSS polygon), canvas units; null when uncut. */
function clipOf2d(el: HTMLElement): Point[] | null {
  const holder = el.closest<HTMLElement>("[data-item-clip]");
  const css = holder?.style.clipPath ?? "";
  if (css === "") return null;
  return [...css.matchAll(/(-?[\d.e+-]+)px (-?[\d.e+-]+)px/g)].map(([, x = "0", y = "0"]) => ({
    x: Number(x),
    y: Number(y),
  }));
}

/** Whether every clipping group above `object` keeps `point` as drawn: on the kept side of each plane. */
function keptBy(object: Object3D, point: Vector3): boolean {
  for (let at: Object3D | null = object; at !== null; at = at.parent) {
    if (!(at instanceof ClippingGroup) || !at.enabled) continue;
    if (at.clippingPlanes.some((plane) => plane.distanceToPoint(point) < -1e-6)) return false;
  }
  return true;
}

/** An edge as drawn: its path, its stroke, its group's opacity, and its heads' paths. */
function edge2d(el: Element, look: CardLook, read: PaintRead): DrawnEdge | null {
  const path = el.querySelector("[data-edge-path]");
  const d = path?.getAttribute("d");
  if (path === null || d === null || d === undefined) return null;
  const dashes = path.getAttribute("stroke-dasharray") ?? "";
  const opacity = el.getAttribute("opacity");
  const heads = [...el.querySelectorAll("[data-edge-head]")].flatMap((head) => {
    const end = head.getAttribute("data-edge-head") === "from" ? "from" : "to";
    const kind = CANVAS_HEADS.find((k) => k === head.getAttribute("data-head-kind"));
    const outline = head.getAttribute("d");
    if (kind === undefined || outline === null) return [];
    const filled = (read(head, "fill") ?? "none") !== "none";
    const color = domColor(read(head, "stroke"), look) ?? "";
    return [{ end, kind, filled, points: pathPolygon(outline), color } as const];
  });
  const color = domColor(read(path, "stroke"), look);
  return {
    points: pathPolygon(d),
    line:
      color === null
        ? null
        : {
            pattern: dashes === "" ? [] : dashes.split(" ").map(Number),
            width: Number(path.getAttribute("stroke-width")),
            color,
          },
    opacity: opacity === null ? 1 : Number(opacity),
    heads,
  };
}

/** How an item's words are set in the DOM: by the tokens their style names, and where they sit. */
function words2d(el: HTMLElement): DrawnLook["words"] {
  const words = el.querySelector<HTMLElement>("[data-words]");
  if (words === null) return null;
  const placed = words.style.justifyContent === "" ? words.parentElement : words;
  const font = keyOf(FONT_FACES, tokenOf(words.style.fontFamily));
  const size = keyOf(TYPE_STEPS, tokenOf(words.style.fontSize));
  const align = alignOf(words.style.textAlign);
  const valign = (["top", "middle", "bottom"] as const).find(
    (v) => FLEX_PLACES[v] === placed?.style.justifyContent,
  );
  if (font === undefined || size === undefined || align === undefined || valign === undefined) {
    return null;
  }
  return { font, step: TYPE_STEPS[size], align, valign };
}

/** The stage's props for `current`, at `pan` and `zoom`, with no gesture under way. */
function stageProps(current: CanvasDoc, scene: ProbeScene, pan: Point, zoom: number) {
  return {
    doc: current,
    nodes: new Map(),
    byId: new Map(current.nodes.map((n) => [n.id, n])),
    selection: scene.selection,
    pan,
    zoom,
    panning: false,
    onModalPress: () => false,
    toolState: { tool: "select" as const },
    editingEdgeLabel: null,
    edgeDrag: null,
    carrying: false,
    snapGuides: [],
    marqueeRect: null,
    onEditingEdgeLabelChange: noop,
    onEdgeLabelCommit: noop,
    onCardSelect: noop,
    onCardChange: noop,
    onResizeStart: noop,
    onRotateStart: noop,
    onPortDown: noop,
    onWheel: noop,
    onPointerDownStage: noop,
    onPointerMove: noop,
    onPointerCancel: noop,
    onPointerUp: noop,
    onDoubleClickStage: noop,
    handleCardPointerDown: noop,
    handleEdgeClick: noop,
    editing: null,
    onEdit: noop,
  };
}

/** The DOM stage, and the box each card is laid out in under its CSS transform. */
const mount2d: Mount = async (view, scene) => {
  const { CanvasStage } = await import("../canvas-stage");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const { pan, zoom } = panOfView(view, scene.size);
  const render = (current: CanvasDoc) =>
    act(() => root.render(createElement(CanvasStage, stageProps(current, scene, pan, zoom))));
  render(scene.doc);
  const cards = () => [...container.querySelectorAll<HTMLElement>("[data-card-id]")];
  const card = (id: string) => cards().find((c) => c.dataset.cardId === id);
  const toScreen = (p: Point) => ({ x: p.x * zoom + pan.x, y: p.y * zoom + pan.y });
  /** Whether `el`'s body, or its face within its footprint, covers canvas point `at`, inside its clip. */
  const covers = (el: HTMLElement, at: Point) => {
    const clip = clipOf2d(el);
    if (clip !== null && !inPolygon(at, clip)) return false;
    if (bodyOf(el).some((piece) => inPolygon(at, piece))) return true;
    const f = laidFace(el);
    const q = f === null ? null : onFace(f, at);
    if (f === null || q === null || q.x < 0 || q.x > f.w || q.y < 0 || q.y > f.h) return false;
    const footprint = footprintOf(el);
    return footprint === null || inPolygon(q, footprint);
  };
  return {
    drawn: () => cards().map((el) => el.dataset.cardId ?? ""),
    edges: () =>
      [...container.querySelectorAll<SVGElement>("[data-edge-id]")].map(
        (el) => el.dataset.edgeId ?? "",
      ),
    selected: () =>
      [...container.querySelectorAll<HTMLElement>("[data-selected]")].map(
        (el) => el.dataset.cardId ?? el.dataset.edgeId ?? "",
      ),
    cornersOf: (id) => {
      const el = card(id);
      const f = el === undefined ? null : laidFace(el);
      if (f === null) return null;
      return [
        { x: 0, y: 0 },
        { x: f.w, y: 0 },
        { x: f.w, y: f.h },
        { x: 0, y: f.h },
      ].map((q) => toScreen(drawnAt(f, q)));
    },
    // Positioned siblings in one stacking context: the last one whose body or face covers the point.
    topAt: (p) =>
      cards().findLast((el) => covers(el, { x: (p.x - pan.x) / zoom, y: (p.y - pan.y) / zoom }))
        ?.dataset.cardId ?? null,
    edgeOf: (id) => {
      const el = container.querySelector(`[data-edge-id="${id}"]`);
      return el === null ? null : edge2d(el, scene.look, attributePaint);
    },
    lineOf: (id) => {
      const d = card(id)?.querySelector("[data-outline-path]")?.getAttribute("d");
      if (d === null || d === undefined) return null;
      const marks = [...(card(id)?.querySelectorAll("[data-item-mark]") ?? [])].map((mark) => ({
        points: pathPolygon(mark.getAttribute("d") ?? ""),
        color: domColor(mark.getAttribute("stroke"), scene.look) ?? "",
      }));
      return { line: pathPolygon(d), marks };
    },
    textOf: (id) => card(id)?.textContent ?? null,
    bareOf: (id) => {
      const el = card(id);
      const words = [...(el?.querySelectorAll<HTMLElement>("*") ?? [])].find(
        (w) => w.style.color !== "" && w.textContent !== "",
      );
      if (words === undefined) return null;
      return {
        words: words.textContent,
        ink: domColor(words.style.getPropertyValue(INK_PROPERTY), scene.look),
        // The page's CSS strikes it by this mark (`tokens.css`), which a render test sees done.
        struck: words.dataset.refState === "gone",
      };
    },
    paintOf: (id) => {
      const el = card(id);
      if (el === undefined) return null;
      const opacity = el.style.opacity === "" ? 1 : Number(el.style.opacity);
      const fill = el.querySelector("[data-outline-path]")?.getAttribute("fill");
      return {
        outline: outline2d(el, scene.look, attributePaint),
        ground: domColor(fill, scene.look),
        ink: ink2d(el, scene.look),
        opacity,
        words: words2d(el),
      };
    },
    update: async (next) => {
      render(next);
      await Promise.resolve();
    },
    dispose: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
};

/**
 * The eye's ray through a screen point, in three's world (canvas y
 * flipped): from the eye in perspective, from far back square to the screen
 * through the orthographic lens. Built from the camera model alone.
 */
function rayThrough(view: CanvasView, size: ViewSize, p: Point) {
  const floor = screenToPlane(view, size, p, -400);
  const from = view.fov > 0 ? cameraPose(view, size).eye : screenToPlane(view, size, p, 4000);
  if (floor === null || from === null) return null;
  const origin = new Vector3(from.x, -from.y, from.z);
  const dir = new Vector3(floor.x, -floor.y, floor.z).sub(origin).normalize();
  return { origin, dir };
}

/**
 * How a face texture's words were painted, from its recorded draw ops: the
 * face and step of its font (read back through the look), its alignment, and
 * where the block of lines stands about the box's middle, which tells its
 * place up and down it.
 */
function words3d(ops: readonly PaintedOp[], look: CardLook, height: number): DrawnLook["words"] {
  const lines = ops.filter((o) => o.op === "text");
  const [first] = lines;
  const set = first === undefined ? null : /([\d.]+)px (.*)$/.exec(first.font);
  if (first === undefined || set === null) return null;
  const font = keyOf(look.faces, set[2]);
  const step = keyOf(look.steps, Number(set[1]));
  const align = alignOf(first.align);
  if (font === undefined || step === undefined || align === undefined) return null;
  const block = (first.y + (lines.at(-1)?.y ?? first.y)) / 2 - height / 2;
  const valign = block < -0.5 ? "top" : block > 0.5 ? "bottom" : "middle";
  return { font, step, align, valign };
}

/** The scene on the GPU stand-ins, read back through its inspection. */
const mount3d: Mount = async (view, probed) => {
  const { mountCanvasScene } = await import("../canvas-scene");
  const host = document.createElement("div");
  document.body.appendChild(host);
  const rig = new CanvasCameraRig(view, TIMING_FALLBACK, true);
  let current = probed.doc;
  const scene = await mountCanvasScene(host, {
    rig,
    content: { doc: current, nodes: new Map(), selection: probed.selection },
    look: probed.look,
    palette: {
      ground: "rgb(255, 255, 255)",
      edge: "rgb(255, 255, 255)",
      hue: "rgb(120, 120, 120)",
      ink: "rgb(20, 20, 20)",
      accent: "rgb(190, 120, 20)",
    },
    dark: false,
    timing: TIMING_FALLBACK,
    reducedMotion: true,
    gizmo: FIRST_GIZMO,
  });
  scene.setRunning(true);
  scene.resize(probed.size.width, probed.size.height);
  const inspect = () => scene.inspect();
  return {
    drawn: () => [...inspect().items],
    edges: () => [...inspect().edges],
    selected: () => [...inspect().selected],
    cornersOf: (id) => inspect().drawnOf(id)?.corners ?? null,
    // The depth buffer's answer: the first drawn surface the ray through the point meets.
    topAt: (p) => {
      const bodies = new Map<Object3D, string>();
      for (const id of inspect().items) {
        for (const body of inspect().bodiesOf(id)) bodies.set(body, id);
      }
      const ray = rayThrough(view, probed.size, p);
      if (ray === null) return null;
      const raycaster = new Raycaster(ray.origin, ray.dir);
      // A ray meets a body whatever cuts it; a hit counts where its clipping group keeps it.
      const first = raycaster
        .intersectObjects([...bodies.keys()], false)
        .find((hit) => keptBy(hit.object, hit.point));
      return first === undefined ? null : (bodies.get(first.object) ?? null);
    },
    edgeOf: (id) => inspect().edgeOf(id),
    // The face's line is its first stroke; what is painted after it, the marks.
    lineOf: (id) => {
      const canvas = inspect().faceOf(id)?.canvas;
      if (canvas === undefined) return null;
      const ops = paintedOps(canvas);
      const first = ops.findIndex((o) => o.op === "stroke");
      const line = ops[first];
      if (line === undefined || line.op !== "stroke") return null;
      const marks = ops
        .slice(first + 1)
        .flatMap((o) => (o.op === "text" ? [] : [{ points: o.points, color: hexOf(o.color) }]));
      return { line: line.points, marks };
    },
    textOf: (id) => {
      const canvas = inspect().faceOf(id)?.canvas;
      if (canvas === undefined) return null;
      return paintedOps(canvas)
        .map((o) => (o.op === "text" ? o.text : ""))
        .join("");
    },
    bareOf: (id) => {
      const canvas = inspect().faceOf(id)?.canvas;
      const ops = canvas === undefined ? [] : paintedOps(canvas);
      const at = ops.findIndex((o) => o.op === "text");
      const words = ops[at];
      if (words === undefined || words.op !== "text") return null;
      const after = ops[at + 1];
      return {
        words: words.text,
        ink: hexOf(words.color),
        struck: after?.op === "stroke" && after.points.every((p) => Math.abs(p.y - words.y) < 1),
      };
    },
    paintOf: (id) => {
      const face = inspect().faceOf(id);
      const item = current.nodes.find((n) => n.id === id);
      if (face === null || face.canvas === undefined || item === undefined) return null;
      const ops = paintedOps(face.canvas);
      const stroke = ops.find((o) => o.op === "stroke");
      // A chrome is painted first: its ground, then its outline, then the words over them.
      const [first] = ops;
      const ground = first?.op === "fill" ? first : undefined;
      const words = ops.find((o) => o.op === "text");
      return {
        outline:
          stroke === undefined
            ? null
            : {
                pattern: stroke.pattern,
                width: stroke.width,
                color: hexOf(stroke.color),
                round: stroke.round,
              },
        ground: ground === undefined ? null : hexOf(ground.color),
        ink: words === undefined ? null : hexOf(words.color),
        opacity: face.opacity,
        words: words3d(ops, probed.look, item.height),
      };
    },
    update: async (next) => {
      current = next;
      scene.setContent({ doc: next, nodes: new Map(), selection: probed.selection });
      await Promise.resolve();
    },
    dispose: () => {
      scene.dispose();
      host.remove();
    },
  };
};

/** Which baseline anchors a block of words, per place up and down, as the SVG export says it. */
const SVG_BASELINES = { top: "hanging", middle: "central", bottom: "text-after-edge" } as const;

/** How the SVG export sets an item's words: by the tokens its style names, and where they sit. */
function wordsSvg(el: Element): DrawnLook["words"] {
  const words = el.querySelector("[data-words]");
  if (words === null) return null;
  const style = declared(words);
  const font = keyOf(FONT_FACES, tokenOf(style.get("font-family") ?? ""));
  const size = keyOf(TYPE_STEPS, tokenOf(style.get("font-size") ?? ""));
  const align = (["start", "middle", "end"] as const).find(
    (a) => a === words.getAttribute("text-anchor"),
  );
  const valign = keyOf(SVG_BASELINES, words.getAttribute("dominant-baseline") ?? "");
  if (font === undefined || size === undefined || align === undefined || valign === undefined) {
    return null;
  }
  return { font, step: TYPE_STEPS[size], align, valign };
}

/** `doc` exported as SVG, and parsed back into a document to read. */
function parsedSvg(doc: CanvasDoc): Document {
  const svg = canvasSvg(doc, {
    nameOf: () => undefined,
    stateOf: () => "gone",
    bound: (edge) => !edgeUnbound(edge, new Map()),
  });
  return new window.DOMParser().parseFromString(svg, "image/svg+xml");
}

/**
 * The SVG export (`canvasSvg`, `@kb/canvas`): the document painted as one
 * SVG, parsed, and read back from its elements as the DOM stage's are. It
 * has no camera, so it is read by what the look contract reads only.
 */
export function mountSvg(scene: ProbeScene): Promise<LookProbe> {
  let holder = parsedSvg(scene.doc);
  const item = (id: string) => holder.querySelector(`[data-card-id="${id}"]`);
  const ids = (selector: string, attribute: string) =>
    [...holder.querySelectorAll(selector)].map((el) => el.getAttribute(attribute) ?? "");
  return Promise.resolve({
    drawn: () => ids("[data-card-id]", "data-card-id"),
    edges: () => ids("[data-edge-id]", "data-edge-id"),
    edgeOf: (id) => {
      const el = holder.querySelector(`[data-edge-id="${id}"]`);
      return el === null ? null : edge2d(el, scene.look, stylePaint);
    },
    lineOf: (id) => {
      const d = item(id)?.querySelector("[data-outline-path]")?.getAttribute("d");
      if (d === null || d === undefined) return null;
      const marks = [...(item(id)?.querySelectorAll("[data-item-mark]") ?? [])].map((mark) => ({
        points: pathPolygon(mark.getAttribute("d") ?? ""),
        color: domColor(stylePaint(mark, "stroke"), scene.look) ?? "",
      }));
      return { line: pathPolygon(d), marks };
    },
    textOf: (id) => item(id)?.textContent ?? null,
    bareOf: (id) => {
      const words = item(id)?.querySelector("[data-words]");
      if (words === null || words === undefined) return null;
      return {
        words: words.textContent,
        ink: domColor(stylePaint(words, "fill"), scene.look),
        struck: declared(words).get("text-decoration") === "line-through",
      };
    },
    paintOf: (id) => {
      const el = item(id);
      if (el === null) return null;
      const opacity = el.getAttribute("opacity");
      return {
        outline: outline2d(el, scene.look, stylePaint),
        ground: domColor(stylePaint(el.querySelector("[data-outline-path]"), "fill"), scene.look),
        ink: domColor(stylePaint(el.querySelector("[data-words]"), "fill"), scene.look),
        opacity: opacity === null ? 1 : Number(opacity),
        words: wordsSvg(el),
      };
    },
    update: async (next) => {
      holder = parsedSvg(next);
      await Promise.resolve();
    },
    dispose: noop,
  });
}

/** One probe per registered projection: a contract proves the table lists exactly the registry. */
export const PROBES: Record<CanvasProjectionKind, Mount> = { "2d": mount2d, "3d": mount3d };

/** The look faces are painted with in a contract: fixed colours, faces and steps. */
export const PROBE_LOOK: CardLook = {
  face: "rgb(255, 255, 255)",
  ink: "rgb(20, 20, 20)",
  muted: "rgb(80, 80, 80)",
  faint: "rgb(105, 105, 105)",
  primary: "rgb(190, 120, 20)",
  axes: { x: "rgb(220, 40, 40)", y: "rgb(20, 160, 70)", z: "rgb(10, 140, 180)" },
  palette: { "1": "rgb(200, 40, 40)" },
  faces: { sans: "sans-serif", serif: "serif", mono: "monospace" },
  body: 14.5,
  steps: { "--type-label": 11, "--type-ui": 13, "--type-heading": 18, "--type-title": 20 },
  radius: 18,
  shapeRadius: 8,
};

/**
 * Stand the probes' page up for a suite, and take it down after: a
 * happy-dom window as the globals, every canvas given the stand-in 2D
 * context (which records what it paints), and both renderers loaded before the
 * clock starts (three alone takes seconds to import cold).
 */
export function useProbePage(): void {
  const g = globalThis as Record<string, unknown>;
  const saved = new Map<string, unknown>();
  beforeAll(async () => {
    const dom = new Window({ url: "https://kb.test/" });
    const globals: Record<string, unknown> = {
      window: dom,
      document: dom.document,
      HTMLElement: dom.HTMLElement,
      HTMLCanvasElement: dom.HTMLCanvasElement,
      SVGElement: dom.SVGElement,
      Node: dom.Node,
      getComputedStyle: dom.getComputedStyle.bind(dom),
      requestAnimationFrame: (run: (now: number) => void) => {
        run(0);
        return 0;
      },
      cancelAnimationFrame: noop,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
      saved.set(key, g[key]);
      g[key] = value;
    }
    fakeCanvasContexts(dom.HTMLCanvasElement.prototype);
    await Promise.all([import("../canvas-stage"), import("../canvas-scene")]);
  });
  afterAll(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete g[key];
      else g[key] = value;
    }
  });
}
