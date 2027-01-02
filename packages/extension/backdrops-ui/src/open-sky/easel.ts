/**
 * What a world under the open sky is drawn on, by each hand (`hand.ts`), and
 * how its paint comes to the page. A painter and a cel artist draw on the
 * stage itself; a pixel artist draws the world apart, in few dots and fewer
 * colours (`pixels.ts`), and lays it over the frame.
 */
import { PerspectiveCamera, Scene, type Mesh } from "three/webgpu";
import { Fn, float, max, mix, sqrt, step, vec3, vec4 } from "three/tsl";
import { linearFromSrgb, type SceneStage, type TslNode } from "@kb/scene-gpu";
import { groundsOf, type Grounds } from "../gpu/gpu-scene";
import type { Medium } from "./hand";
import type { XYZ } from "./ink";
import { paletteOf, pixelPicture } from "./pixels";

type F = TslNode<"float">;
type V3 = TslNode<"vec3">;

/** How the frame looks at the world. */
export interface View {
  /** The tangent of half the frame's height, at its zoom. */
  readonly half: number;
  readonly width: number;
  readonly height: number;
  /** Where straight ahead is, in CSS pixels from the frame's left and top. */
  readonly ahead: { readonly x: number; readonly y: number };
  readonly eye: { readonly x: number; readonly y: number; readonly z: number };
}

/** How much of the world is drawn, in CSS pixels: the frame, or as many whole dots as cover it. */
export interface Pane {
  readonly width: number;
  readonly height: number;
}

/** What becomes of a colour once it is mixed: how a part's picture comes to the page. What ends in the page says how much of it is `gone` into it. */
export type Show = (shown: V3, gone?: F) => TslNode<"vec4">;

/** What the world is drawn on, and how that comes to the stage. */
export interface Easel {
  readonly world: Scene;
  readonly eye: PerspectiveCamera;
  readonly show: Show;
  /** What the stage has of it, when it is not the world itself. */
  readonly fill: Mesh | null;
  /** How long a drawing of it stands, in seconds. */
  readonly beat: number;
  /** Lay it over a frame: how many of its points there are to a CSS pixel, and how much of the world it covers. */
  readonly size: (view: View, ratio: number) => { readonly fine: number; readonly pane: Pane };
  readonly render: () => void;
  readonly dispose: () => void;
}

/** What paint needs to know of the page: whether it is dark (1) or light (0). */
interface Page {
  readonly dark: F;
}

/**
 * What a scene painted in display values puts on the stage: light over a
 * dark page, a picture on paper over a light one, and `gone` of it the page
 * itself.
 */
const exposed = ({ dark }: Page, { ground, paint }: Grounds, shown: V3, gone: F): V3 =>
  Fn(() => {
    const light = linearFromSrgb(shown.clamp(0, 1.6)).toVar();
    const paper = paint(light.min(1)).add(max(light.sub(1), vec3(0, 0, 0)));
    // Mixed by eye, not by light: halfway to a page looks halfway.
    const seen = mix(sqrt(mix(paper, light, dark)), sqrt(ground), gone).toVar();
    return seen.mul(seen);
  })();

export interface EaselOptions {
  readonly page: Page;
  /** What the day's own colours lack, for a hand that draws in few. */
  readonly kept: readonly XYZ[];
}

/** The stage itself. */
const straight = (stage: SceneStage, { page }: EaselOptions): Easel => ({
  world: stage.scene,
  eye: stage.camera,
  show: (shown, gone = float(0)) => vec4(exposed(page, groundsOf(stage), shown, gone), 1),
  fill: null,
  beat: 0,
  size: (view, ratio) => ({ fine: ratio, pane: view }),
  render: () => {},
  dispose: () => {},
});

/** How often pixel art moves: on fours, as it was always animated. */
const BEAT = 1 / 15;

/** A few dots and fewer colours. */
function inDots(stage: SceneStage, { page, kept }: EaselOptions): Easel {
  const [world, eye, grounds] = [
    new Scene(),
    new PerspectiveCamera(40, 1, 0.3, 7000),
    groundsOf(stage),
  ];
  // Dots go over to the page whole: nearly all of a ripple at once, its rim one after another.
  const dots = pixelPicture(stage.renderer, world, paletteOf(56, kept), (shown, gone, turn) =>
    exposed(page, grounds, shown, step(turn.mul(0.3).add(0.35), gone)),
  );
  return {
    world,
    eye,
    show: (shown, gone = float(0)) => vec4(shown, gone.oneMinus()),
    fill: dots.fill,
    beat: BEAT,
    size: ({ width, height }, ratio) => {
      const { columns, rows, dot } = dots.setSize(width, height, ratio);
      // Past the frame's edge by what the last dots stick out.
      return { fine: 1 / dot, pane: { width: columns * dot, height: rows * dot } };
    },
    render: () => dots.render(eye),
    dispose: dots.dispose,
  };
}

/** What each hand draws on. */
export const easelOf = (medium: Medium, stage: SceneStage, options: EaselOptions): Easel =>
  ({ painted: straight, cel: straight, pixel: inDots })[medium](stage, options);

/** Where a point of the frame lies in the view, as how far over and up from straight ahead it is for each unit of depth. */
export const seenAt = (
  { half, height, ahead }: View,
  { x, y }: { readonly x: number; readonly y: number },
): { readonly x: number; readonly y: number } => {
  const perPixel = (2 * half) / height;
  return { x: (x - ahead.x) * perPixel, y: (ahead.y - y) * perPixel };
};

/** Point an eye at the world as the frame looks at it. */
export function aim(
  eye: PerspectiveCamera,
  { width, height, half, ahead, eye: from }: View,
  pane: Pane,
): void {
  eye.fov = (Math.atan(half) * 360) / Math.PI;
  eye.position.set(from.x, from.y, from.z);
  eye.setViewOffset(
    width,
    height,
    width / 2 - ahead.x,
    height / 2 - ahead.y,
    pane.width,
    pane.height,
  );
  eye.updateMatrixWorld();
}
