/**
 * What every part of Down Is the Line is drawn with: the numbers the scene
 * turns, the light that falls on a point of it, and the air between.
 */
import { Matrix4, Vector3 } from "three/webgpu";
import {
  Loop,
  cameraPosition,
  dot as along,
  exp,
  float,
  length,
  max,
  mix,
  positionWorld,
  smoothstep,
  uniform,
  uniformArray,
  vec3,
} from "three/tsl";
import type { TslNode } from "@kb/scene-gpu";
import type { OpenSky } from "../open-sky/open-sky";
import { aired as airedBy, painted, type Light, type Surface } from "../open-sky/painter";
import type { Shade } from "./shade";

export type F = TslNode<"float">;
export type V2 = TslNode<"vec2">;
export type V3 = TslNode<"vec3">;

/** How many places along the bare line its light is reckoned from. */
const LIT_FROM = 6;

export function lineUniforms() {
  const bare = Array.from({ length: LIT_FROM }, () => new Vector3());
  return {
    hour: uniform(12),
    time: uniform(0),
    dark: uniform(1),
    /** The angle one of the frame's pixels spans. */
    pixel: uniform(0.001),
    /** How many of them stand in the frame's height. */
    lines: uniform(720),
    /** How bright the bare line is. */
    shining: uniform(1),
    /** How many of its lamps and windows a town lights. */
    lamps: uniform(1),
    rain: uniform(0),
    /** From the world to the shade's picture (`shade.ts`). */
    toShade: uniform(new Matrix4()),
    bare,
    bareAt: uniformArray<"vec3">(bare, "vec3"),
  };
}
export type Line = ReturnType<typeof lineUniforms>;

/** What a point's paint needs beside the point: the numbers, the sky, and what stands in the light. */
export interface Setting {
  readonly u: Line;
  readonly sky: OpenSky;
  readonly shade: Shade;
}

/** The colours of the bare line, and of the lamps people light. */
export const GOLD = [1, 0.83, 0.5] as const;
const LAMP = [1, 0.6, 0.25] as const;

/** What the eye makes of a colour where no sun reaches it late in the day, and of every colour at night. */
const DIM = [0.74, 0.86, 1.2] as const;

/** How many of its lamps a town has lit by now: some before the sun is down. */
export const lampsLit = ({ u }: Setting, { night, low }: Light): F =>
  max(smoothstep(0.2, 0.75, night), smoothstep(0.72, 1, low).mul(0.8)).mul(u.lamps);

/** What the bare line throws on a point that faces `normal`: a soft light, warmer the farther it has come. */
function thrown({ u }: Setting, at: V3, normal: V3, light: Light): V3 {
  const sum = float(0).toVar();
  Loop({ start: 0, end: LIT_FROM, type: "int", condition: "<" }, ({ i }) => {
    const from = u.bareAt.element(i).sub(at).toVar();
    const far = length(from).toVar();
    sum.addAssign(
      max(along(from.div(far), normal).add(0.35), 0)
        .div(1.35)
        .div(far.mul(far).mul(0.11).add(1)),
    );
  });
  // By day there is too much light about for it to show.
  return vec3(...GOLD)
    .mul(sum)
    .mul(u.shining)
    .mul(mix(0.1, 0.72, max(light.night, light.low.mul(0.7))));
}

/** How much air there is before a point `far` off: it thins what is far to the sky's own colour. */
const thickOf = (far: F): F => exp(far.mul(-0.00145).sub(far.mul(far).mul(0.0000012))).oneMinus();

/** A point of something, as its own paint sees it. */
export interface Point {
  readonly at: V3;
  readonly look: V3;
  readonly far: F;
  readonly light: Light;
}

/** The point a fragment is of, and the light of the hour. */
export function pointOf({ u, sky }: Setting): Point {
  const at = vec3(positionWorld).toVar();
  const from = at.sub(cameraPosition).toVar();
  const far = length(from).toVar();
  return { at, far, look: from.div(far).toVar(), light: sky.light(u.hour) };
}

export interface Coloured extends Omit<Surface, "look" | "reached"> {
  /** How much a town's lamps are about it, and how near the ground it is (1, on it). */
  readonly town?: F;
  readonly foot?: F;
  /** Its own light, and how much of it is that. */
  readonly glow?: { readonly ink: V3; readonly much: F };
  /** How much of the sun comes through it from behind: a leaf, a sail, falling water. */
  readonly through?: F;
}

/** A surface under this sky: painted by the sun past what stands before it, by the line, by the lamps, and seen through the air. */
export function lit(
  setting: Setting,
  { at, look, far, light }: Point,
  { town, foot, glow, through, ...surface }: Coloured,
): V3 {
  const { shade } = setting;
  const open = surface.open ?? float(1);
  const reached = shade
    .reaches(at, surface.normal)
    .mul(smoothstep(0.1, 0.4, open))
    .max(through ? through.mul(0.55) : float(0))
    .toVar();
  const dim = max(light.night.mul(0.9), light.low.mul(reached.oneMinus())).toVar();
  const base = surface.base.mul(mix(vec3(1, 1, 1), vec3(...DIM), dim)).toVar();
  const shown = painted(light, { ...surface, base, look, reached }).toVar();
  if (through) {
    const behind = max(along(surface.normal.negate(), light.towards), 0).mul(reached);
    shown.addAssign(surface.base.mul(light.sunlight).mul(behind).mul(through).mul(0.55));
  }
  const warm = thrown(setting, at, surface.normal, light).toVar();
  if (town) {
    warm.addAssign(
      vec3(...LAMP)
        .mul(town)
        .mul(lampsLit(setting, light))
        .mul(foot ?? float(0.6))
        .mul(1.05),
    );
  }
  shown.addAssign(surface.base.mul(0.8).add(0.12).mul(warm).mul(open.mul(0.6).add(0.4)));
  if (glow) shown.assign(mix(shown, glow.ink, glow.much));
  return seenThrough({ at, look, far, light }, shown);
}

/** `shown`, which has its own light, with the air before it. */
export function seenThrough({ look, far, light }: Point, shown: V3): V3 {
  const thick = thickOf(far).toVar();
  // The glow about a low sun is in the air: there is the less of it before a thing the nearer that is.
  return airedBy(light, shown, look, thick, thick.mul(1.5).add(0.22).min(1));
}
