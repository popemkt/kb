/**
 * Pixel art, drawn live: a world drawn small, one sample to a dot, each dot
 * then given the nearest of the few colours there are. Where a wash falls
 * between two of them the dots take turns, in the order a pixel artist lays
 * them (Bayer's square), so a sky of a dozen colours still goes from noon to
 * night. The dots are squares of whole device pixels, so none is ever
 * blurred or wider than its neighbour.
 */
import {
  HalfFloatType,
  type Mesh,
  RenderTarget,
  Vector2,
  Vector3,
  type PerspectiveCamera,
  type Scene,
  type WebGPURenderer,
} from "three/webgpu";
import {
  Fn,
  If,
  Loop,
  clamp,
  dot,
  float,
  floor,
  length,
  max,
  mod,
  screenCoordinate,
  select,
  texture,
  uniform,
  uniformArray,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { linearFromSrgb, offscreenPass, screenFill, type TslNode } from "@kb/scene-gpu";
import { inkAt, INKS } from "./day";
import { seen, type XYZ } from "./ink";

type V2 = TslNode<"vec2">;
type V3 = TslNode<"vec3">;

/** `seen` (`ink.ts`), as the shader works it out. */
const seenHere = (shown: V3): V3 => {
  const c = linearFromSrgb(shown).toVar();
  const lms = vec3(
    dot(c, vec3(0.4122214708, 0.5363325363, 0.0514459929)),
    dot(c, vec3(0.2119034982, 0.6806995451, 0.1073969566)),
    dot(c, vec3(0.0883024619, 0.2817188376, 0.6299787005)),
  )
    .max(0)
    .pow(1 / 3)
    .toVar();
  return vec3(
    dot(lms, vec3(0.2104542553, 0.793617785, -0.0040720468)),
    dot(lms, vec3(1.9779984951, -2.428592205, 0.4505937099)),
    dot(lms, vec3(0.0259040371, 0.7827717662, -0.808675766)),
  );
};

const apart = (a: XYZ, b: XYZ) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * So many colours out of the day's own, with the ones a picture `keeps`
 * whatever the day has: each the farthest from those already chosen, so the
 * few there are reach everywhere the day goes.
 */
export function paletteOf(count: number, keeps: readonly XYZ[]): readonly XYZ[] {
  const day: XYZ[] = [];
  for (let hour = 0; hour < 24; hour += 0.5) for (const ink of INKS) day.push(inkAt(ink, hour));
  const offered = day.map((ink) => ({ ink, at: seen(ink), nearest: Infinity }));
  const chosen: XYZ[] = [];
  const take = (ink: XYZ) => {
    chosen.push(ink);
    const at = seen(ink);
    for (const offer of offered) offer.nearest = Math.min(offer.nearest, apart(offer.at, at));
  };
  for (const ink of keeps) take(ink);
  while (chosen.length < count) {
    take(offered.reduce((a, b) => (b.nearest > a.nearest ? b : a)).ink);
  }
  return chosen;
}

/** Where a dot stands in the order a wash is broken up in, 0–1. */
function order(cell: V2): TslNode<"float"> {
  // Bayer's square of eight, each level folded out of the last.
  let sum: TslNode<"float"> = float(0);
  for (const [scale, weight] of [
    [1, 1 / 4],
    [2, 1 / 16],
    [4, 1 / 64],
  ] as const) {
    const bit = mod(floor(cell.div(scale)), 2).toVar();
    sum = sum.add(mod(bit.x.mul(2).add(bit.y.mul(3)), 4).mul(weight));
  }
  return sum.add(1 / 128);
}

/** Each dot's colour: of the palette's, the nearest to what was drawn there, or where it lies in a wash (`smooth`), in its turn the next. */
function inDots(
  drawn: V3,
  { cell, smooth }: { readonly cell: V2; readonly smooth: TslNode<"float"> },
  palette: readonly XYZ[],
): V3 {
  const inks = uniformArray<"vec3">(
    palette.map((ink) => new Vector3(...ink)),
    "vec3",
  );
  const seenAs = uniformArray<"vec3">(
    palette.map((ink) => new Vector3(...seen(ink))),
    "vec3",
  );
  return Fn(() => {
    const at = seenHere(drawn).toVar();
    const first = vec4(0, 0, 0, 1e9).toVar();
    const second = vec4(0, 0, 0, 1e9).toVar();
    Loop({ start: 0, end: palette.length, type: "int", condition: "<" }, ({ i }) => {
      const way = seenAs.element(i).sub(at).toVar();
      const off = dot(way, way).toVar();
      If(off.lessThan(first.w), () => {
        second.assign(first);
        first.assign(vec4(float(i), 0, 0, off));
      }).ElseIf(off.lessThan(second.w), () => {
        second.assign(vec4(float(i), 0, 0, off));
      });
    });
    const one = seenAs.element(first.x.toInt()).toVar();
    const other = seenAs.element(second.x.toInt()).toVar();
    const between = other.sub(one).toVar();
    const along = clamp(at.sub(one).dot(between).div(between.dot(between).max(1e-6)), 0, 0.5);
    // Two colours far apart are an edge, not a wash: no dots between them.
    const wash = between.dot(between).lessThan(0.0028).and(smooth.lessThan(0.035));
    // Flat on either side, broken only where the two are nearly even.
    const turn = wash.and(along.greaterThan(order(cell).mul(0.2).add(0.3)));
    return select(turn, inks.element(second.x.toInt()), inks.element(first.x.toInt()));
  })();
}

/** How many CSS pixels a dot is across, before it is rounded to whole device pixels. */
const DOT = 2.5;

/** A `world`'s picture in dots. */
export function pixelPicture(
  renderer: WebGPURenderer,
  world: Scene,
  palette: readonly XYZ[],
  /** What the page is shown of a dot: its colour, how much of it the world left to the page (its alpha), and its place in the order a wash is broken in. */
  show: (shown: V3, gone: TslNode<"float">, turn: TslNode<"float">) => V3,
) {
  const target = new RenderTarget(1, 1, { samples: 4, type: HalfFloatType });
  target.texture.name = "world";
  const drawn = texture(target.texture);
  const size = uniform(new Vector2(1, 1));
  const across = uniform(2);
  const dots = offscreenPass(
    renderer,
    () => {
      const at = uv();
      const whole = drawn.sample(at).clamp(0, 1).toVar();
      const here = whole.rgb;
      // How unlike its neighbours a dot is: a wash hardly is, and the edge of a thing is, which is never dotted.
      const unlike = (x: number, y: number) =>
        length(
          drawn
            .sample(at.add(vec2(x, y).div(size)))
            .rgb.clamp(0, 1)
            .sub(here),
        );
      const smooth = max(max(unlike(1, 0), unlike(-1, 0)), max(unlike(0, 1), unlike(0, -1)));
      return vec4(inDots(here, { cell: floor(at.mul(size)), smooth }, palette), whole.a);
    },
    { history: false },
  );
  const cell = floor(screenCoordinate.xy.div(across)).toVar();
  const middle = cell.add(0.5).div(size).toVar();
  const fill: Mesh = screenFill(
    Fn(() => {
      const drawnDot = dots.picture(middle).toVar();
      return show(drawnDot.rgb, drawnDot.a.oneMinus(), order(cell));
    })(),
  );
  return {
    /** What the stage draws. */
    fill,
    /** Lay the dots over a frame (CSS pixels): how many there are each way, and how many CSS pixels one is. */
    setSize: (width: number, height: number, ratio: number) => {
      const device = Math.max(2, Math.round(DOT * ratio));
      const columns = Math.ceil((width * ratio) / device);
      const rows = Math.ceil((height * ratio) / device);
      target.setSize(columns, rows);
      dots.setSize(columns, rows);
      size.value.set(columns, rows);
      across.value = device;
      return { columns, rows, dot: device / ratio };
    },
    render: (eye: PerspectiveCamera) => {
      const before = renderer.getRenderTarget();
      renderer.setRenderTarget(target);
      renderer.render(world, eye);
      renderer.setRenderTarget(before);
      dots.render();
    },
    dispose: () => {
      target.dispose();
      dots.dispose();
      fill.geometry.dispose();
      for (const material of [fill.material].flat()) material.dispose();
    },
  };
}
