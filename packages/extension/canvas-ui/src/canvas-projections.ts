/**
 * The canvas projections: the ways one canvas document is drawn, each the
 * one camera model (`canvas-camera`) held a particular way
 * (DESIGN-UI.md → Canvas → Projections).
 *
 * - **2D** is the camera from the top and orthographic, drawn as DOM cards
 *   over SVG edges (`canvas-stage`).
 * - **3D** is the camera on its turntable about the floor's z, through a
 *   perspective or an orthographic lens, drawn on the scene kit
 *   (`canvas-scene`).
 *
 * Every projection draws every item and every edge, hit-tests through
 * `hitTest`, moves cards on their own plane and marks the shared selection;
 * `canvas-projection.contract.test.tsx` proves that over each entry here. A
 * projection declares only what differs: how it holds the camera, and the
 * view it opens at when it takes over from another.
 */
import type { CanvasPose, CanvasProjectionKind } from "@kb/canvas";
import { keyHint } from "@kb/ui-sdk";
import { chromeReach, labelReach } from "./canvas-chrome";
import {
  PERSPECTIVE_FOV,
  heldOrbit,
  lensOf,
  presetView,
  viewOfPose,
  withLens,
  type CanvasView,
} from "./canvas-camera.ts";

export interface CanvasProjection {
  readonly kind: CanvasProjectionKind;
  /** The toolbar's name for it. */
  readonly label: string;
  readonly title: string;
  /** The one camera as this projection holds it. */
  readonly settle: (view: CanvasView) => CanvasView;
  /**
   * The view it opens at, taking over from `from`: its saved pose when the
   * canvas has one, otherwise the same focus and zoom held its own way.
   */
  readonly arrive: (from: CanvasView, saved: CanvasPose | undefined) => CanvasView;
  /** What it draws round items and edges that a press reaches past them. */
  readonly chrome: PressChrome;
}

/**
 * The chrome a projection draws round what it shows, which a press reaches
 * past an item's face and an edge's line (`pressRegions`).
 */
export interface PressChrome {
  /** How far an item's chrome reaches past its face, canvas units: its ports, and when selected its handles. */
  readonly item: (selected: boolean) => number;
  /** How far an edge's label reaches about its route's middle, canvas units; null where none is drawn. */
  readonly label: (
    label: string,
  ) => { readonly halfWidth: number; readonly halfHeight: number } | null;
}

const flat = (view: CanvasView): CanvasView => ({ ...view, yaw: 0, pitch: 0, fov: 0 });

/** The turntable within its range, through whichever of the two lenses it is nearer. */
const turntable = (view: CanvasView): CanvasView => withLens(heldOrbit(view), lensOf(view));

const BY_KIND: { readonly [K in CanvasProjectionKind]: CanvasProjection & { readonly kind: K } } = {
  "2d": {
    kind: "2d",
    label: "2D",
    title: "Flat: the top view, cards edited in place",
    settle: flat,
    arrive: (from) => flat(from),
    // The DOM stage's ports, handles and label chips (`canvas-chrome`).
    chrome: { item: chromeReach, label: labelReach },
  },
  "3d": {
    kind: "3d",
    label: "3D",
    title: `Depth: drag to orbit the floor, ${keyHint({ alt: true }, "drag")} a card to lift it`,
    settle: turntable,
    // A first visit opens oblique and in perspective, a little further back.
    arrive: (from, saved) =>
      turntable(
        saved === undefined
          ? { ...presetView(from, "oblique"), zoom: from.zoom * 0.92, fov: PERSPECTIVE_FOV }
          : viewOfPose(saved, PERSPECTIVE_FOV),
      ),
    // The scene draws no chrome on items or edges; its gizmo's reach is the scene's own.
    chrome: { item: () => 0, label: () => null },
  },
};

/** Every projection, in the toolbar's order. */
export const CANVAS_PROJECTIONS: readonly CanvasProjection[] = [BY_KIND["2d"], BY_KIND["3d"]];

export function canvasProjection(kind: CanvasProjectionKind): CanvasProjection {
  return BY_KIND[kind];
}
