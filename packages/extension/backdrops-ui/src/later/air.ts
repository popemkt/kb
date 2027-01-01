/**
 * What every part of Later is drawn with: the rings as a shader knows them,
 * the hour a point is seen at (`hourAt`), the air between, and how the paint
 * comes to the page.
 */
import { Vector4 } from "three/webgpu";
import {
  Fn,
  If,
  Loop,
  cameraPosition,
  exp,
  float,
  max,
  mix,
  select,
  sign,
  uniform,
  uniformArray,
  vec3,
} from "three/tsl";
import { linearFromSrgb, type TslNode } from "@kb/scene-gpu";
import type { Grounds } from "../gpu/gpu-scene";
import { coated, glare, haze, type Light } from "../open-sky/painter";
import { RINGS } from "./plan";

export type F = TslNode<"float">;
export type V2 = TslNode<"vec2">;
export type V3 = TslNode<"vec3">;

/** Every ring that stands, and the keeper after them. */
export const COUNT = RINGS.length + 1;

export function laterUniforms() {
  const rows = () => Array.from({ length: COUNT }, () => new Vector4());
  const middles = rows();
  const faces = rows();
  const hours = rows();
  return {
    /** Each ring's middle and radius. */
    middles,
    middle: uniformArray<"vec4">(middles, "vec4"),
    /** Which way each faces, and its band. */
    faces,
    face: uniformArray<"vec4">(faces, "vec4"),
    /** How many hours are across each, and how bright its lamps are. */
    hours,
    across: uniformArray<"vec4">(hours, "vec4"),
    /** The hour at the eye. */
    hour: uniform(12),
    time: uniform(0),
    dark: uniform(1),
    /** The angle one of the frame's pixels spans. */
    pixel: uniform(0.001),
    /** How many of them stand in the frame's height. */
    lines: uniform(720),
    ripples: uniform(1),
    lamps: uniform(1),
  };
}
export type Later = ReturnType<typeof laterUniforms>;

/** Whether this is the mirror's picture: its eye lies under the water. */
const mirrorsEye = cameraPosition.y.lessThan(0);

/** Every ring between two points adds its hours, or takes them back where it is seen from behind. */
function passed(u: Later, from: V3, to: V3): F {
  const sum = float(0).toVar();
  Loop({ start: 0, end: COUNT, type: "int", condition: "<" }, ({ i }) => {
    const middle = u.middle.element(i).toVar();
    const way = u.face.element(i).xyz.toVar();
    const near = from.sub(middle.xyz).dot(way).toVar();
    const far = to.sub(middle.xyz).dot(way).toVar();
    If(near.mul(far).lessThan(0), () => {
      const at = mix(from, to, near.div(near.sub(far))).sub(middle.xyz);
      If(at.dot(at).lessThan(middle.w.mul(middle.w)), () => {
        sum.addAssign(u.across.element(i).x.mul(sign(near.sub(far))));
      });
    });
  });
  return sum;
}

const hoursToFn = (u: Later, to: V3): F =>
  Fn(() => {
    const eye = vec3(cameraPosition).toVar();
    const sum = float(0).toVar();
    // Under the water is the mirror's eye: what it sees, the real one sees by way of the surface.
    If(mirrorsEye, () => {
      const water = mix(eye, to, eye.y.div(eye.y.sub(to.y))).toVar();
      sum.assign(passed(u, eye.mul(vec3(1, -1, 1)), water).add(passed(u, water, to)));
    }).Else(() => {
      sum.assign(passed(u, eye, to));
    });
    return sum;
  })();

/** How far in from an outline `deep` metres are, `far` off, in the painter's hundredths of the picture's height (`Surface.inside`). */
export const insetOf = (u: Later, deep: F, far: F): F =>
  deep.div(far.mul(u.pixel).mul(u.lines)).mul(100);

/** The hour a point is seen at from the eye that draws it. */
export const hourAt = (u: Later, to: V3): F => u.hour.add(hoursToFn(u, to));

/** `shown` with `far` metres of the hour's air before it, toward `look`, and the low sun's glow over both. */
export function aired(light: Light, shown: V3, look: V3, far: F): V3 {
  const thick = exp(far.mul(-0.0021)).oneMinus();
  return coated(coated(shown, haze(light, thick)), glare(light, look));
}

/** What becomes of a colour once it is mixed: how a part's picture comes to the page. */
export type Show = (shown: V3) => V3;

/**
 * What a scene painted in display values puts on the stage: light over a
 * dark page, a picture on paper over a light one. The mirror in the water
 * (`water.ts`) keeps the paint as it was mixed: the water mixes it again.
 */
export const exposed = (u: { readonly dark: F }, { paint }: Grounds, shown: V3): V3 =>
  Fn(() => {
    const held = shown.clamp(0, 1.6).toVar();
    const light = linearFromSrgb(held).toVar();
    const paper = paint(light.min(1)).add(max(light.sub(1), vec3(0, 0, 0)));
    return select(mirrorsEye, held, mix(paper, light, u.dark));
  })();
