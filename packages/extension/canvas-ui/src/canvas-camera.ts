/**
 * The canvas camera: the one model of how canvas space meets the screen, which
 * every canvas projection draws, hit-tests and moves through
 * (DESIGN-UI.md → Canvas → Projections).
 *
 * Canvas space is the document's, in its units. The canvas plane is the
 * floor: x runs to the right and y down the page as the top view shows them,
 * and z points up off the floor. A view looks at a focus point from a
 * turntable orbit — `yaw` turns it about z, and `pitch` tips it from looking
 * straight down (0, the top view) to level with the floor (π/2) — through a
 * field of view, and `zoom` is how many screen pixels one canvas unit covers
 * on the plane through the focus that faces the camera. `fov` 0 is
 * orthographic.
 *
 * The 2D projection is this camera from the top and orthographic, which is
 * exactly a CSS `translate(pan) scale(zoom)`: {@link viewOfPan} and
 * {@link panOfView} are the bridge, and every 2D conversion goes through
 * them. The 3D projection is the same camera free to orbit, in perspective or
 * orthographic. Because `zoom` is measured on the focus plane, widening the
 * field of view at a fixed zoom pulls the eye in to keep that plane the same
 * size on screen — the dolly zoom that turns one projection into the other.
 */
import {
  boxFrame,
  boxTop,
  faceStands,
  frameCorners,
  isGroupNode,
  itemFrame,
  inClip,
  itemClips,
  rayIntoItem,
  type CanvasAxes,
  type CanvasClip,
  type CanvasNode,
  type CanvasPickItem,
  type CanvasPose,
  type CanvasVec,
  CANVAS_VIEW_PRESETS,
  MAX_PITCH,
  MAX_ZOOM,
  MIN_ZOOM,
} from "@kb/canvas";
import {
  CANVAS_VIEW_PRESET_NAMES,
  type CanvasViewPresetName,
  type CanvasViewTarget,
} from "@kb/contracts";

export interface CanvasPoint {
  x: number;
  y: number;
}

export interface CanvasPoint3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface CanvasView {
  /** The focus, in canvas units. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Screen pixels per canvas unit on the focus plane. */
  readonly zoom: number;
  /** Radians. Yaw turns the orbit about z; pitch tips it from the top view (0) to level (π/2). */
  readonly yaw: number;
  readonly pitch: number;
  /** Vertical field of view in degrees; 0 is orthographic. */
  readonly fov: number;
}

export interface ViewSize {
  readonly width: number;
  readonly height: number;
}

/** A canvas point on screen: CSS pixels from the viewport's top left, and its depth. */
export interface CanvasScreenPoint {
  readonly x: number;
  readonly y: number;
  /** Distance in front of the eye along the view direction, canvas units. */
  readonly depth: number;
}

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** The most one wheel event zooms by, as a fraction of the zoom it finds. */
const MAX_WHEEL_STEP = 0.1;
/** CSS pixels a wheel event counts as per line it reports (`deltaMode` 1, Firefox's mouse wheel). */
const WHEEL_LINE = 16;

/**
 * What one zooming wheel event (a pinch, or the wheel with ⌘ or Ctrl)
 * multiplies the zoom by. A trackpad's pinch sends a stream of small deltas
 * and a mouse wheel's notch one large one, so the step follows the delta —
 * one percent a pixel, at most `MAX_WHEEL_STEP` an event — as tldraw's does:
 * a fixed step an event made a gentle pinch fly to the zoom's end.
 */
export function wheelZoomFactor(event: {
  readonly deltaY: number;
  readonly deltaMode?: number;
}): number {
  const pixels = event.deltaMode === 1 ? event.deltaY * WHEEL_LINE : event.deltaY;
  return 1 - Math.max(-MAX_WHEEL_STEP, Math.min(MAX_WHEEL_STEP, pixels / 100));
}

/**
 * What a projection's camera does when a key, a button or a hand asks: zoom
 * by a step, zoom to a level, frame some items, look from a preset, or swap
 * its lens; or move at once under a hand — two fingers, the wheel. The
 * keymap, the view widget and the touch gestures (`canvas-touch.ts`) drive
 * whichever projection is showing through this, never its pan, zoom or
 * orbit directly.
 */
export interface CanvasViewportControls {
  zoomBy(factor: number): void;
  zoomTo(zoom: number): void;
  /** Move the view at once so the canvas follows a hand (dx, dy) CSS px across the screen. */
  panBy(dx: number, dy: number): void;
  /** Zoom by `factor` at once about `at`, a viewport point, which stays where it is ({@link zoomViewAt}). */
  zoomAt(factor: number, at: CanvasPoint): void;
  /** The hand that moved the view let go: the view is at rest (the 3D one saves its pose). */
  settle(): void;
  /** Frame `items` ({@link fitView}); nothing to frame leaves the camera be. */
  frame(items: readonly CanvasHitItem[]): void;
  /**
   * Look at `item` face-on and frame it ({@link faceOnView}): a frame seen
   * as a viewpoint. The top-down 2D view frames one that faces up, and
   * enters 3D for any other.
   */
  faceOn(item: CanvasHitItem): void;
  /** Look from `preset`; the top-down 2D view enters 3D for any other. */
  look(preset: CanvasViewPresetName): void;
  /**
   * Look as `view` looks, flying there: what every other look is. The
   * top-down 2D view frames a top view itself and enters 3D for any other.
   */
  show(view: CanvasView): void;
  /** Swap between perspective and orthographic; from 2D, enter 3D in perspective. */
  toggleLens(): void;
}

/** What the 2D canvas's pan and zoom answer by themselves; a look (`lookFromTop`) is the rest. */
export type FlatViewportControls = Omit<
  CanvasViewportControls,
  "look" | "toggleLens" | "frame" | "faceOn" | "show"
>;

/** Where an orthographic eye stands behind the focus plane, canvas units (any far point will do). */
const ORTHO_STANDOFF = 1e6;

type Vec = readonly [number, number, number];

const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * The camera's axes in canvas space: screen right, screen down, and `back`
 * (from the focus toward the eye). From the top they are exactly x, y and z.
 */
interface Frame {
  readonly right: Vec;
  readonly down: Vec;
  readonly back: Vec;
  /** Focal length in pixels, or null for orthographic. */
  readonly focal: number | null;
  /** The eye, canvas units. */
  readonly eye: Vec;
}

function frameOf(view: CanvasView, size: ViewSize): Frame {
  const cy = Math.cos(view.yaw);
  const sy = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch);
  const sp = Math.sin(view.pitch);
  // Tip toward level by pitch (screen down swings from y to -z), then turn about z by yaw.
  const right: Vec = [cy, sy, 0];
  const down: Vec = [-sy * cp, cy * cp, -sp];
  const back: Vec = [-sy * sp, cy * sp, cp];
  const focal = view.fov > 0 ? size.height / 2 / Math.tan((view.fov * Math.PI) / 360) : null;
  const distance = focal === null ? ORTHO_STANDOFF : focal / view.zoom;
  const eye: Vec = [
    view.x + back[0] * distance,
    view.y + back[1] * distance,
    view.z + back[2] * distance,
  ];
  return { right, down, back, focal, eye };
}

/** Where `point` lands on a viewport of `size`, or null behind the eye. */
export function projectPoint(
  view: CanvasView,
  size: ViewSize,
  point: CanvasPoint3,
): CanvasScreenPoint | null {
  const frame = frameOf(view, size);
  if (frame.focal === null) {
    const v: Vec = [point.x - view.x, point.y - view.y, point.z - view.z];
    return {
      x: size.width / 2 + dot(v, frame.right) * view.zoom,
      y: size.height / 2 + dot(v, frame.down) * view.zoom,
      depth: ORTHO_STANDOFF - dot(v, frame.back),
    };
  }
  const v: Vec = [point.x - frame.eye[0], point.y - frame.eye[1], point.z - frame.eye[2]];
  const depth = -dot(v, frame.back);
  if (!(depth > 1e-6)) return null;
  return {
    x: size.width / 2 + (dot(v, frame.right) * frame.focal) / depth,
    y: size.height / 2 + (dot(v, frame.down) * frame.focal) / depth,
    depth,
  };
}

/** Screen bounds, CSS pixels from the viewport's top left. */
export interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** How near the eye a point may be and still project, canvas units. */
const NEAR_EYE = 1e-3;

/**
 * The screen bounds of an item's box, as `view` draws it: the part in front
 * of the eye, cut where it passes beside it; null when none of it is in
 * front.
 */
export function screenBounds(
  view: CanvasView,
  size: ViewSize,
  item: CanvasHitItem,
): ScreenRect | null {
  const frame = frameOf(view, size);
  // Each corner in the camera's own axes: across, down, and how far in front of the eye.
  const local = itemCorners(item, item.z ?? 0, viewAxes(view)).map((p): Vec => {
    const v: Vec = [p[0] - frame.eye[0], p[1] - frame.eye[1], p[2] - frame.eye[2]];
    return [dot(v, frame.right), dot(v, frame.down), -dot(v, frame.back)];
  });
  const focal = frame.focal;
  // Orthographic: every corner projects, wherever the eye stands.
  const kept = focal === null ? local : clipInFront(local);
  if (kept.length === 0) return null;
  const xs = kept.map(
    ([h, , d]) => size.width / 2 + (focal === null ? h * view.zoom : (h * focal) / d),
  );
  const ys = kept.map(
    ([, v, d]) => size.height / 2 + (focal === null ? v * view.zoom : (v * focal) / d),
  );
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
  };
}

/**
 * An item's corners as a camera looking along `axes` draws it (`itemFrame`
 * in `@kb/canvas`, which stands a flat billboard square to it): its base,
 * then its top (the same four again when it is flat). {@link BOX_EDGES}
 * joins them.
 */
function itemCorners(item: CanvasHitItem, z: number, axes: CanvasAxes): Vec[] {
  return frameCorners(itemFrame(item, axes, z)).map((p): Vec => [p.x, p.y, p.z]);
}

/** Which way `view` looks, in canvas space: its screen's right and down, and back toward the eye. */
export function viewAxes(view: CanvasView): CanvasAxes {
  const { right, down, back } = frameOf(view, AXES_ONLY);
  return { right: vecOf(right), down: vecOf(down), back: vecOf(back) };
}

const vecOf = ([x, y, z]: Vec): CanvasVec => ({ x, y, z });

/** A viewport for a question about directions alone, which no viewport's size changes. */
const AXES_ONLY: ViewSize = { width: 1, height: 1 };

/** The twelve edges of {@link itemCorners}: the base ring, the top ring, and the four uprights. */
const BOX_EDGES: readonly (readonly [number, number])[] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

/**
 * A box's corners in camera axes, cut to what lies at least {@link NEAR_EYE}
 * in front of the eye: the corners in front, and where each edge crosses
 * into view. Their bounds are the bounds of what is drawn.
 */
function clipInFront(corners: readonly Vec[]): Vec[] {
  const out = corners.filter((p) => p[2] >= NEAR_EYE);
  for (const [i, j] of BOX_EDGES) {
    const a = corners[i];
    const b = corners[j];
    if (a === undefined || b === undefined || a[2] >= NEAR_EYE === b[2] >= NEAR_EYE) continue;
    const t = (NEAR_EYE - a[2]) / (b[2] - a[2]);
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, NEAR_EYE]);
  }
  return out;
}

/**
 * The eye's ray through a screen point: where it starts and which way it
 * runs (unit length). What every pick is asked of — the camera model's own
 * `hitTest`, and the 3D gizmo's handles.
 */
export function screenRay(
  view: CanvasView,
  size: ViewSize,
  screen: CanvasPoint,
): { origin: CanvasPoint3; dir: CanvasPoint3 } {
  const frame = frameOf(view, size);
  const u = screen.x - size.width / 2;
  const v = screen.y - size.height / 2;
  const { right, down, back } = frame;
  if (frame.focal === null) {
    const across = (i: 0 | 1 | 2) =>
      (i === 0 ? view.x : i === 1 ? view.y : view.z) +
      (right[i] * u + down[i] * v) / view.zoom +
      back[i] * ORTHO_STANDOFF;
    return {
      origin: { x: across(0), y: across(1), z: across(2) },
      dir: { x: -back[0], y: -back[1], z: -back[2] },
    };
  }
  const f = frame.focal;
  const raw: Vec = [
    (right[0] * u + down[0] * v) / f - back[0],
    (right[1] * u + down[1] * v) / f - back[1],
    (right[2] * u + down[2] * v) / f - back[2],
  ];
  const length = Math.hypot(raw[0], raw[1], raw[2]);
  return {
    origin: { x: frame.eye[0], y: frame.eye[1], z: frame.eye[2] },
    dir: { x: raw[0] / length, y: raw[1] / length, z: raw[2] / length },
  };
}

/**
 * Where the ray through `screen` meets the plane at height `z`, and how
 * far along the ray that is; null when the plane is edge-on or behind the eye.
 */
function rayToPlane(
  view: CanvasView,
  size: ViewSize,
  screen: CanvasPoint,
  z: number,
): { point: CanvasPoint3; t: number } | null {
  const { origin, dir } = screenRay(view, size, screen);
  if (Math.abs(dir.z) < 1e-9) return null;
  const t = (z - origin.z) / dir.z;
  if (!(t > 0)) return null;
  return { point: { x: origin.x + dir.x * t, y: origin.y + dir.y * t, z }, t };
}

/**
 * The canvas point under `screen` on the plane at height `z`: where a click
 * places something, and where a card dragged on its own plane goes.
 */
export function screenToPlane(
  view: CanvasView,
  size: ViewSize,
  screen: CanvasPoint,
  z = 0,
): CanvasPoint3 | null {
  return rayToPlane(view, size, screen, z)?.point ?? null;
}

/**
 * An item as the camera sees it: a box standing on its footprint — the
 * rectangle `x, y, width, height` at the height of its base `z` — and rising
 * `depth` from there, filled by its shape (`CANVAS_SHAPES`). Absent, `z` is
 * the floor, `depth` 0 (flat: the shape's footprint on its plane) and the
 * shape a rectangle.
 */
export interface CanvasHitItem extends CanvasPickItem {
  readonly id: string;
}

/** The height of an item's top surface: what paint order and its tie-break go by. */
const topOf = (item: CanvasHitItem) => boxTop(item);

/** How far apart items with one top stand in paint order, canvas units: a hair, but never a tie. */
const TIER_STEP = 0.08;

/**
 * Each item with the base it is drawn and hit at: its own, raised a hair for
 * every earlier item whose top is at the same height, so items with one top
 * are ordered by paint order from above and never share a surface. `items`
 * are in paint order, back to front. Every projection draws and hit-tests
 * at these heights, so what is under a point is what is drawn there, from
 * any side.
 */
export function paintPlanes<T extends CanvasHitItem>(
  items: readonly T[],
): { readonly item: T; readonly z: number }[] {
  let tier = 0;
  return items.map((item, index) => {
    const previous = items[index - 1];
    tier = previous !== undefined && topOf(previous) === topOf(item) ? tier + 1 : 0;
    return { item, z: (item.z ?? 0) + tier * TIER_STEP };
  });
}

// GAP [[01M53H6YF9J97SFD9Y44V3NETE]] a canvas path is picked by its box, not its stroke
/** Each item list's clips (`itemClips`), worked out once for as long as the list is the one hit. */
const CLIPS = new WeakMap<readonly CanvasNode[], ReadonlyMap<string, CanvasClip>>();

function clipsOf(items: readonly CanvasNode[]): ReadonlyMap<string, CanvasClip> {
  const known = CLIPS.get(items) ?? itemClips(items);
  CLIPS.set(items, known);
  return known;
}

/**
 * The item under a screen point: of every item whose box the eye's ray
 * enters (`paintPlanes`) where its frames let it be drawn (`itemClips`),
 * the nearest. `items` are in paint order, back to front.
 */
export function hitTest(
  items: readonly CanvasNode[],
  view: CanvasView,
  size: ViewSize,
  screen: CanvasPoint,
): string | null {
  const ray = screenRay(view, size, screen);
  const axes = viewAxes(view);
  const clips = clipsOf(items);
  let best: { id: string; t: number } | null = null;
  for (const { item, z } of paintPlanes(items)) {
    const t = rayIntoItem(ray, item, z, axes);
    if (t === null || (best !== null && t >= best.t)) continue;
    const clip = clips.get(item.id);
    const [x, y] = [ray.origin.x + ray.dir.x * t, ray.origin.y + ray.dir.y * t];
    if (clip === undefined || inClip(clip, x, y)) best = { id: item.id, t };
  }
  return best?.id ?? null;
}

/** The 2D view of a CSS `translate(pan) scale(zoom)` on a viewport of `size`. */
export function viewOfPan(pan: CanvasPoint, zoom: number, size: ViewSize): CanvasView {
  return {
    x: (size.width / 2 - pan.x) / zoom,
    y: (size.height / 2 - pan.y) / zoom,
    z: 0,
    zoom,
    yaw: 0,
    pitch: 0,
    fov: 0,
  };
}

/** The CSS pan and zoom that draw `view` from the top (its orbit and field of view set aside). */
export function panOfView(view: CanvasView, size: ViewSize): { pan: CanvasPoint; zoom: number } {
  return {
    pan: { x: size.width / 2 - view.x * view.zoom, y: size.height / 2 - view.y * view.zoom },
    zoom: view.zoom,
  };
}

/**
 * Client coordinates always enter through the untransformed viewport; this is
 * the 2D view's {@link screenToPlane} at the canvas plane.
 */
export function clientToCanvas(
  point: CanvasPoint,
  viewport: { left: number; top: number; width: number; height: number },
  pan: CanvasPoint,
  zoom: number,
): CanvasPoint {
  const size = { width: viewport.width, height: viewport.height };
  const local = { x: point.x - viewport.left, y: point.y - viewport.top };
  const at = screenToPlane(viewOfPan(pan, zoom, size), size, local, 0);
  return at === null ? local : { x: at.x, y: at.y };
}

/** A viewport, and what stands over it: what a frame is fitted to. */
export interface ViewStage extends ViewSize {
  /** The boxes of what stands over it (the tools, the dock, a bar), in its own pixels; a picture has none. */
  readonly covered?: () => readonly ScreenRect[];
}

/** Padding a frame keeps from the stage's edges, screen pixels. */
const FIT_PAD = 40;
/** What a frame keeps between the items and what stands over the stage, screen pixels. */
const COVER_GAP = 16;
/** An extent no larger than this, canvas units, is none. */
const FLAT = 1e-6;
/** A room clear of what stands over the stage is taken while it is worth at least this much of the whole stage. */
const LEAST_SHARE = 0.5;

/** `stage` inside its padding, whole. */
const wholeRoom = ({ width, height }: ViewSize): ScreenRect => ({
  left: FIT_PAD,
  top: FIT_PAD,
  right: width - FIT_PAD,
  bottom: height - FIT_PAD,
});

const areaOf = (room: ScreenRect) => (room.right - room.left) * (room.bottom - room.top);

/** The rooms of `stage` clear of what stands over it, each as large as it can be: to the left of a box, its right, above it or under it. */
function clearRooms(stage: ViewStage): readonly ScreenRect[] {
  let rooms: readonly ScreenRect[] = [wholeRoom(stage)];
  for (const box of stage.covered?.() ?? []) {
    const left = box.left - COVER_GAP;
    const top = box.top - COVER_GAP;
    const right = box.right + COVER_GAP;
    const bottom = box.bottom + COVER_GAP;
    rooms = rooms.flatMap((room) => {
      const apart =
        room.right <= left || room.left >= right || room.bottom <= top || room.top >= bottom;
      if (apart) return [room];
      return [
        { ...room, right: left },
        { ...room, left: right },
        { ...room, bottom: top },
        { ...room, top: bottom },
      ].filter((part) => part.right > part.left && part.bottom > part.top);
    });
  }
  return rooms;
}

/**
 * Where a canvas's own corner stands as it opens on `stage`: the corner of
 * the stage inside its padding, or as little off it as clears what stands
 * over the stage. A sliver of the stage is no room to open in.
 */
export function openingCorner(stage: ViewStage): CanvasPoint {
  const whole = wholeRoom(stage);
  const off = (room: ScreenRect) => room.left - whole.left + (room.top - whole.top);
  const [nearest = whole] = clearRooms(stage)
    .filter((room) => areaOf(room) >= areaOf(whole) * LEAST_SHARE)
    .toSorted((a, b) => off(a) - off(b));
  return { x: nearest.left, y: nearest.top };
}

/** Where something `extent` long stands from `start` to `end`: as near `middle` as fits, in the middle of what it does not fit. */
function restAt(start: number, end: number, extent: number, middle: number): number {
  if (extent >= end - start) return (start + end) / 2;
  return Math.max(start + extent / 2, Math.min(middle, end - extent / 2));
}

/**
 * How large on `stage` something of `extent` (at 1:1) is shown, and where
 * its middle stands: in the room clear of what stands over the stage that
 * shows it largest, as near the stage's middle as that room allows; in the
 * whole stage, under what stands there, where no room is worth it
 * ({@link LEAST_SHARE}). Never enlarged past 1:1.
 */
function placeOn(stage: ViewStage, extent: ViewSize): { zoom: number; at: CanvasPoint } {
  const ratio = (room: number, length: number) => (length > FLAT ? room / length : Infinity);
  const middle = { x: stage.width / 2, y: stage.height / 2 };
  const placed = (room: ScreenRect) => {
    const zoom = Math.min(
      1,
      ratio(room.right - room.left, extent.width),
      ratio(room.bottom - room.top, extent.height),
    );
    const shown = clampZoom(zoom);
    const at = {
      x: restAt(room.left, room.right, extent.width * shown, middle.x),
      y: restAt(room.top, room.bottom, extent.height * shown, middle.y),
    };
    return { zoom, at, off: Math.hypot(at.x - middle.x, at.y - middle.y) };
  };
  const whole = placed(wholeRoom(stage));
  const [best = whole] = clearRooms(stage)
    .map(placed)
    .filter(({ zoom }) => zoom >= whole.zoom * LEAST_SHARE)
    .toSorted((a, b) => b.zoom - a.zoom || a.off - b.off);
  return { zoom: clampZoom(best.zoom), at: best.at };
}

/**
 * `from` refocused and rezoomed to frame `items` in `stage`, clear of what
 * stands over it ({@link placeOn}); null when there is nothing to frame. Its
 * orbit and field of view are kept, so a frame in 3D stays in 3D, and the
 * items' extent is measured across the screen as that orbit sees it: from the
 * top their footprint, from the front their width and height above the floor.
 */
export function fitView(
  items: readonly CanvasHitItem[],
  stage: ViewStage,
  from: CanvasView,
): CanvasView | null {
  if (items.length === 0) return null;
  const { right, down } = frameOf(from, stage);
  const axes = viewAxes(from);
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  const across = { min: Infinity, max: -Infinity };
  const upDown = { min: Infinity, max: -Infinity };
  for (const item of items) {
    for (const corner of itemCorners(item, item.z ?? 0, axes)) {
      corner.forEach((v, i) => {
        low[i] = Math.min(low[i] ?? v, v);
        high[i] = Math.max(high[i] ?? v, v);
      });
      const h = dot(corner, right);
      const v = dot(corner, down);
      across.min = Math.min(across.min, h);
      across.max = Math.max(across.max, h);
      upDown.min = Math.min(upDown.min, v);
      upDown.max = Math.max(upDown.max, v);
    }
  }
  const extent = { width: across.max - across.min, height: upDown.max - upDown.min };
  if (extent.width <= FLAT && extent.height <= FLAT) return null;
  const { zoom, at } = placeOn(stage, extent);
  const mid = (i: 0 | 1 | 2) => ((low[i] ?? 0) + (high[i] ?? 0)) / 2;
  const middled = { ...from, x: mid(0), y: mid(1), z: mid(2), zoom };
  return panView(middled, at.x - stage.width / 2, at.y - stage.height / 2);
}

/** Under this much pitch, radians, a view is from the top, and its yaw only turns the screen. */
const FROM_TOP = 1e-3;

/**
 * `from` turned to look at `item` face-on and refocused to frame it (its
 * lens kept): the eye stands on the side its face points to — its box's
 * own Z, turned (from above, for a face turned down: there is no view from
 * under the floor) — and a face seen from the top is squared to the screen
 * along its own X. A frame on the floor is looked at from the top; one
 * stood up as a wall, level from in front of it. A face that stands
 * (`faceStands`: a billboard's, a sphere's) faces every view, so the orbit
 * is kept and the item only framed. Null when there is nothing to frame.
 */
export function faceOnView(
  item: CanvasHitItem,
  stage: ViewStage,
  from: CanvasView,
): CanvasView | null {
  if (faceStands(item)) return fitView([item], stage, from);
  const m = boxFrame(item).matrix;
  const up = m[8] < 0 ? -1 : 1;
  const normal = { x: m[2] * up, y: m[5] * up, z: m[8] * up };
  const pitch = Math.acos(Math.min(1, normal.z));
  const yaw = pitch < FROM_TOP ? Math.atan2(m[3], m[0]) : Math.atan2(-normal.x, normal.y);
  return fitView([item], stage, { ...from, yaw, pitch: clampPitch(pitch) });
}

/**
 * The view a camera target names, from `from` (the showing camera) on
 * `stage` (`CanvasViewTarget` in `@kb/contracts`): a pose
 * exactly; else turned to the preset, if one is named, and framing the
 * items, if any are — a frame alone, with no preset, looked at face-on, as
 * "go to frame" does. Null when an item it names is not in `items`, or
 * there is nothing to frame.
 */
export function viewOfTarget(
  target: CanvasViewTarget,
  items: readonly CanvasNode[],
  stage: ViewStage,
  from: CanvasView,
): CanvasView | null {
  if (target.pose !== undefined) return target.pose;
  const turned = target.preset === undefined ? from : presetView(from, target.preset);
  if (target.items === undefined) return turned;
  const named = target.items.map((id) => items.find((item) => item.id === id));
  const found = named.filter((item) => item !== undefined);
  if (found.length < named.length) return null;
  const [only] = found;
  if (
    found.length === 1 &&
    only !== undefined &&
    isGroupNode(only) &&
    target.preset === undefined
  ) {
    return faceOnView(only, stage, from);
  }
  return fitView(found, stage, turned);
}

/** Whether `view` looks straight down with the screen along x and y: what the 2D view can show. */
export function isTopView(view: CanvasView): boolean {
  return view.pitch < FROM_TOP && Math.abs(turn(view.yaw, 0)) < FROM_TOP;
}

/** Radians of orbit per pixel of drag. */
const ORBIT_PER_PIXEL = 0.004;

const clampPitch = (pitch: number) => Math.max(0, Math.min(MAX_PITCH, pitch));

/**
 * Where a renderer puts its camera for `view`: the eye, the point it looks
 * at, and which way is up on screen, all in canvas space.
 */
export function cameraPose(
  view: CanvasView,
  size: ViewSize,
): { eye: CanvasPoint3; target: CanvasPoint3; up: CanvasPoint3 } {
  const { eye, down } = frameOf(view, size);
  return {
    eye: { x: eye[0], y: eye[1], z: eye[2] },
    target: { x: view.x, y: view.y, z: view.z },
    up: { x: -down[0], y: -down[1], z: -down[2] },
  };
}

/**
 * `view` orbited by a drag of (`dx`, `dy`) pixels, as a turntable: across
 * turns the floor about z with the hand (its near edge follows the drag), and
 * down tips the view toward the top, up toward level with the floor.
 */
export function orbitView(view: CanvasView, dx: number, dy: number): CanvasView {
  const pitch = clampPitch(view.pitch - dy * ORBIT_PER_PIXEL);
  return { ...view, yaw: view.yaw + dx * ORBIT_PER_PIXEL, pitch };
}

/** The view the orbit holds once it is let go: pitch within the floor's range. */
export function heldOrbit(view: CanvasView): CanvasView {
  return { ...view, pitch: clampPitch(view.pitch) };
}

/** `view` panned so the canvas follows a drag of (`dx`, `dy`) pixels on the focus plane. */
export function panView(view: CanvasView, dx: number, dy: number): CanvasView {
  const { right, down } = frameOf(view, { width: 1, height: 1 });
  const along = (i: 0 | 1 | 2) => (right[i] * dx + down[i] * dy) / view.zoom;
  return { ...view, x: view.x - along(0), y: view.y - along(1), z: view.z - along(2) };
}

/**
 * `view` zoomed by `factor` about a screen point: the canvas point under it on
 * the focus plane stays under it, as it does under a cursor.
 */
export function zoomViewAt(
  view: CanvasView,
  size: ViewSize,
  factor: number,
  screen: CanvasPoint,
): CanvasView {
  const zoom = clampZoom(view.zoom * factor);
  const keep = view.zoom / zoom;
  const { right, down } = frameOf(view, size);
  const u = (screen.x - size.width / 2) / view.zoom;
  const v = (screen.y - size.height / 2) / view.zoom;
  // The point under the cursor stays put; the focus is pulled toward it.
  const toward = (i: 0 | 1 | 2, focus: number) => {
    const under = focus + right[i] * u + down[i] * v;
    return under + (focus - under) * keep;
  };
  return { ...view, x: toward(0, view.x), y: toward(1, view.y), z: toward(2, view.z), zoom };
}

/** The shortest signed turn from angle `a` to angle `b`. */
function turn(a: number, b: number): number {
  const d = (b - a) % (Math.PI * 2);
  return d > Math.PI ? d - Math.PI * 2 : d < -Math.PI ? d + Math.PI * 2 : d;
}

/**
 * `t` of the way from `a` to `b`: the focus and the field of view linearly,
 * the zoom in proportion (so a dolly feels even), the orbit the short way.
 */
export function lerpView(a: CanvasView, b: CanvasView, t: number): CanvasView {
  const mix = (p: number, q: number) => p + (q - p) * t;
  return {
    x: mix(a.x, b.x),
    y: mix(a.y, b.y),
    z: mix(a.z, b.z),
    zoom: a.zoom * (b.zoom / a.zoom) ** t,
    yaw: a.yaw + turn(a.yaw, b.yaw) * t,
    pitch: mix(a.pitch, b.pitch),
    fov: mix(a.fov, b.fov),
  };
}

/** The part of a view a canvas saves and reports: all of it, in the document's pose shape. */
export function poseOfView(view: CanvasView): CanvasPose {
  const { x, y, z, zoom, yaw, pitch, fov } = view;
  return { x, y, z, zoom, yaw, pitch, fov };
}

/** The view a saved pose stands for; a pose saved before poses had a lens is seen through `fov`. */
export function viewOfPose(pose: CanvasPose, fov: number): CanvasView {
  return { ...pose, fov: pose.fov ?? fov };
}

// ── lenses ───────────────────────────────────────────────────────────────

/** How the camera draws depth: converging (perspective) or not at all (orthographic). */
export type CanvasLens = "perspective" | "orthographic";

/** The perspective lens's vertical field of view, degrees: long, so cards stay square-on readable. */
export const PERSPECTIVE_FOV = 34;

export function lensOf(view: CanvasView): CanvasLens {
  return view.fov > 0 ? "perspective" : "orthographic";
}

/** `view` through `lens`, at the same zoom on its focus plane (a dolly zoom when flown). */
export function withLens(view: CanvasView, lens: CanvasLens): CanvasView {
  return { ...view, fov: lens === "perspective" ? PERSPECTIVE_FOV : 0 };
}

// ── view presets ─────────────────────────────────────────────────────────

/** `from` turned to look from `preset`, its focus, zoom and lens kept. */
export function presetView(from: CanvasView, preset: CanvasViewPresetName): CanvasView {
  const { yaw, pitch } = CANVAS_VIEW_PRESETS[preset];
  return { ...from, yaw, pitch };
}

/** The preset `view` looks from, if it is one (to a hair); null for any other orbit. */
export function presetOf(view: CanvasView): CanvasViewPresetName | null {
  const near = (preset: CanvasViewPresetName) => {
    const spec = CANVAS_VIEW_PRESETS[preset];
    return Math.abs(turn(view.yaw, spec.yaw)) < 1e-3 && Math.abs(view.pitch - spec.pitch) < 1e-3;
  };
  return CANVAS_VIEW_PRESET_NAMES.find(near) ?? null;
}

/** One canvas axis as the camera sees it: its screen direction, and how far it points at the eye. */
export interface ScreenAxis {
  readonly x: number;
  readonly y: number;
  /** -1 (straight away from the eye) to 1 (straight at it). */
  readonly toward: number;
}

/** The three canvas axes as `view` sees them: what an axis widget draws. */
export function screenAxes(view: CanvasView): { readonly [A in "x" | "y" | "z"]: ScreenAxis } {
  const { right, down, back } = frameOf(view, { width: 1, height: 1 });
  const axis = (i: 0 | 1 | 2): ScreenAxis => ({ x: right[i], y: down[i], toward: back[i] });
  return { x: axis(0), y: axis(1), z: axis(2) };
}
