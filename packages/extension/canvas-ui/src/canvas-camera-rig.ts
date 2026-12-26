/**
 * The canvas camera in motion: the one view a projection draws with, moved
 * by gestures and eased by flights (DESIGN-UI.md → Canvas → Projections).
 *
 * Gestures (orbit, pan, zoom about a point) move the view at once, because a
 * hand on the canvas wants no lag. A flight eases from the view it starts at
 * to a goal over `--motion-duration-arrive` on `--motion-settle`: switching
 * projection is a flight, and so are framing items, a view preset and a
 * change of lens. Under reduced motion a flight lands at once (M7). The rig
 * knows no renderer: whoever draws steps it once a frame and is woken when
 * the view changes between frames, and anyone may subscribe to the view (the
 * axis widget does).
 */
import {
  clampZoom,
  faceOnView,
  fitView,
  lensOf,
  lerpView,
  orbitView,
  poseOfView,
  panView,
  presetView,
  withLens,
  zoomViewAt,
  type CanvasPoint,
  type CanvasView,
  type CanvasViewportControls,
  type ViewSize,
  type ViewStage,
} from "./canvas-camera.ts";
import { posesAgree } from "@kb/canvas";
import { easeAt, type Timing } from "@kb/ui-sdk";

interface Flight {
  readonly from: CanvasView;
  readonly to: CanvasView;
  elapsed: number;
  readonly arrive: (() => void) | undefined;
}

const middle = (size: ViewSize) => ({ x: size.width / 2, y: size.height / 2 });

export class CanvasCameraRig {
  private current: CanvasView;
  private flight: Flight | null = null;
  private reduced: boolean;
  private readonly timing: Timing;
  private readonly listeners = new Set<() => void>();
  /** Draw a frame: set by the renderer that steps this rig. */
  wake: () => void = () => {};

  constructor(view: CanvasView, timing: Timing, reducedMotion: boolean) {
    this.current = view;
    this.timing = timing;
    this.reduced = reducedMotion;
  }

  get view(): CanvasView {
    return this.current;
  }

  /** Be told whenever the view moves; the view itself is {@link view} (an external store). */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** A flight is under way. */
  get flying(): boolean {
    return this.flight !== null;
  }

  /** Where the camera comes to rest: a flight's goal, or the view itself. */
  get destination(): CanvasView {
    return this.flight?.to ?? this.current;
  }

  setReducedMotion(reduced: boolean): void {
    this.reduced = reduced;
    if (reduced && this.flight !== null) this.land(this.flight);
  }

  /** Stand at `view` now, dropping any flight (its arrival never comes). */
  jump(view: CanvasView): void {
    this.flight = null;
    this.moveTo(view);
    this.wake();
  }

  /**
   * Ease to `goal` after `delay` seconds held still; `arrive` runs once it is
   * reached, or at once under reduced motion.
   */
  flyTo(goal: CanvasView, arrive?: () => void, delay = 0): void {
    const flight: Flight = { from: this.current, to: goal, elapsed: -delay, arrive };
    if (this.reduced || this.timing.arrive <= 0) {
      this.land(flight);
      return;
    }
    this.flight = flight;
    this.wake();
  }

  /**
   * Fly to `goal` for a while — to look at a face being edited — and answer
   * how to come back: back to where the camera was coming to rest, unless it
   * has been taken elsewhere since; `settled` runs once it is back.
   */
  visit(goal: CanvasView, settled: () => void): () => void {
    const back = this.destination;
    this.flyTo(goal);
    return () => {
      if (posesAgree(poseOfView(this.destination), poseOfView(goal))) this.flyTo(back, settled);
    };
  }

  orbitBy(dx: number, dy: number): void {
    this.jump(orbitView(this.current, dx, dy));
  }

  panBy(dx: number, dy: number): void {
    this.jump(panView(this.current, dx, dy));
  }

  zoomAt(factor: number, screen: CanvasPoint, size: ViewSize): void {
    this.jump(zoomViewAt(this.current, size, factor, screen));
  }

  /** Advance a flight by `dt` seconds; whether the view is still moving. */
  step(dt: number): boolean {
    const flight = this.flight;
    if (flight === null) return false;
    flight.elapsed += dt;
    const t = Math.min(1, Math.max(0, flight.elapsed) / this.timing.arrive);
    if (t >= 1) {
      this.land(flight);
      return false;
    }
    this.moveTo(lerpView(flight.from, flight.to, easeAt(this.timing.settle, t)));
    return true;
  }

  /**
   * What the keymap, the view widget and a hand ask of this camera: move at
   * once under the hand, zoom about the middle of the viewport, or fly to
   * frame some items, to a preset, or through the other lens.
   */
  controls(size: () => ViewStage, settled: () => void): CanvasViewportControls {
    return {
      panBy: (dx, dy) => this.panBy(dx, dy),
      zoomAt: (factor, at) => this.zoomAt(factor, at, size()),
      settle: settled,
      zoomBy: (factor) => {
        const s = size();
        this.zoomAt(factor, middle(s), s);
        settled();
      },
      zoomTo: (zoom) => {
        const s = size();
        this.zoomAt(clampZoom(zoom) / this.current.zoom, middle(s), s);
        settled();
      },
      frame: (items) => {
        const framed = fitView(items, size(), this.current);
        if (framed !== null) this.flyTo(framed, settled);
      },
      faceOn: (item) => {
        const facing = faceOnView(item, size(), this.current);
        if (facing !== null) this.flyTo(facing, settled);
      },
      look: (preset) => this.flyTo(presetView(this.current, preset), settled),
      show: (view) => this.flyTo(view, settled),
      toggleLens: () => {
        const other = lensOf(this.current) === "perspective" ? "orthographic" : "perspective";
        this.flyTo(withLens(this.current, other), settled);
      },
    };
  }

  private moveTo(view: CanvasView): void {
    this.current = view;
    for (const listener of this.listeners) listener();
  }

  private land(flight: Flight): void {
    this.flight = null;
    this.moveTo(flight.to);
    this.wake();
    flight.arrive?.();
  }
}
