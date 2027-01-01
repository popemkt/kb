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
  abs,
  cameraPosition,
  exp,
  float,
  int,
  length,
  log,
  max,
  min,
  mix,
  select,
  sign,
  sin,
  smoothstep,
  sqrt,
  step,
  uniform,
  uniformArray,
  vec2,
  vec3,
} from "three/tsl";
import { linearFromSrgb, type TslNode } from "@kb/scene-gpu";
import type { Grounds } from "../gpu/gpu-scene";
import { gnoise } from "../gpu/noise";
import type { Hand } from "../open-sky/hand";
import type { OpenSky } from "../open-sky/open-sky";
import { coated, glare, haze, type Light } from "../open-sky/painter";
import { almanac, nthOf } from "./almanac";
import { RINGS } from "./plan";

export type F = TslNode<"float">;
export type V2 = TslNode<"vec2">;
export type V3 = TslNode<"vec3">;
export type V4 = TslNode<"vec4">;

/** The keeper, and after it every ring that stands. */
export const COUNT = RINGS.length + 1;
/** The rings that stand where people are, by their place among all: the one that sweeps past the eye, and the one set in the deck. */
const SWEEP = 1;
export const GATE = 2;
/** How far off the line's first ring can come, however it is turned: nearer than that only the keeper and those two are in the way. */
const NEARER = -26;

/** How many of the rings there are between the eye and somewhere `z` off, or about it. */
export const ringsTo = (z: F): TslNode<"int"> =>
  select(z.greaterThan(NEARER), int(GATE + 1), int(COUNT));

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
    /** How many hours are across a standing ring, and across the keeper. */
    each: uniform(1),
    day: uniform(14),
    time: uniform(0),
    dark: uniform(1),
    /** The angle one of the frame's pixels spans. */
    pixel: uniform(0.001),
    /** How many of them stand in the frame's height. */
    lines: uniform(720),
    /** From a place in the frame (0–1 from its left and top) to the tangents it is seen along, across and down: scale and offset of each. */
    frame: uniform(new Vector4(1, 0, 1, 0)),
    ripples: uniform(1),
    lamps: uniform(1),
    /** What is going on at every hour that can be seen. */
    almanac: almanac(),
  };
}
export type Later = ReturnType<typeof laterUniforms>;

/** Whether this is the mirror's picture: its eye lies under the water. */
const mirrorsEye = cameraPosition.y.lessThan(0);

/** How many rings there are between two points, less those seen from behind: of the standing ones, and of the keeper. */
function passed(u: Later, from: V3, to: V3): V2 {
  const sum = vec2(0, 0).toVar();
  const among = ringsTo(min(from.z, to.z)).toVar();
  Loop({ start: int(0), end: among, type: "int", condition: "<" }, ({ i }) => {
    const middle = u.middle.element(i).toVar();
    const way = u.face.element(i).xyz.toVar();
    const near = from.sub(middle.xyz).dot(way).toVar();
    const far = to.sub(middle.xyz).dot(way).toVar();
    If(near.mul(far).lessThan(0), () => {
      const at = mix(from, to, near.div(near.sub(far))).sub(middle.xyz);
      If(at.dot(at).lessThan(middle.w.mul(middle.w)), () => {
        const way_ = sign(near.sub(far));
        sum.addAssign(select(i.equal(0), vec2(0, way_), vec2(way_, 0)));
      });
    });
  });
  return sum;
}

/** How many rings there are between the eye that draws it and a point, as `passed` counts them. */
const ringsBefore = (u: Later, to: V3): V2 =>
  Fn(() => {
    const eye = vec3(cameraPosition).toVar();
    const sum = vec2(0, 0).toVar();
    // Under the water is the mirror's eye: what it sees, the real one sees by way of the surface.
    If(mirrorsEye, () => {
      const water = mix(eye, to, eye.y.div(eye.y.sub(to.y))).toVar();
      sum.assign(passed(u, eye.mul(vec3(1, -1, 1)), water).add(passed(u, water, to)));
    }).Else(() => {
      sum.assign(passed(u, eye, to));
    });
    return sum;
  })();

/** How many hours are between the eye that draws it and a point, and which of those that can be seen that is (`almanac`). */
export function hoursTo(u: Later, to: V3): { readonly hours: F; readonly nth: F } {
  const { x: rings_, y: keepers } = ringsBefore(u, to).toVar();
  return { hours: rings_.mul(u.each).add(keepers.mul(u.day)), nth: nthOf(rings_, keepers) };
}

/** How far in from an outline `deep` metres are, `far` off, in the painter's hundredths of the picture's height (`Surface.inside`). */
export const insetOf = (u: Later, deep: F, far: F): F =>
  deep.div(far.mul(u.pixel).mul(u.lines)).mul(100);

/** How near a point is to going through a ring: 1 in the ring's own plane, gone a few times `within` metres off it. */
export const crossing = (u: Later, at: V3, within: F): F =>
  Fn(() => {
    const most = float(0).toVar();
    const among = ringsTo(at.z).toVar();
    Loop({ start: int(0), end: among, type: "int", condition: "<" }, ({ i }) => {
      const middle = u.middle.element(i).toVar();
      const from = at.sub(middle.xyz).toVar();
      const inside = smoothstep(middle.w, middle.w.mul(0.97), from.length());
      most.assign(
        max(
          most,
          exp(
            abs(from.dot(u.face.element(i).xyz))
              .div(within)
              .negate(),
          ).mul(inside),
        ),
      );
    });
    return most;
  })();

/** The rings that let light through onto what stands by them. */
const LIGHTING = [SWEEP, GATE] as const;

/**
 * The hours the light itself comes through on its way to a point, from
 * `towards`: the law holds for the light as it does for the eye, so what
 * stands before a ring is lit by the sun of the hour beyond it. And whether
 * a ring's own band stands in that light (1, it does).
 */
const lightThrough = (u: Later, at: V3, towards: V3): { readonly hours: F; readonly shut: F } => {
  let hours: F = float(0);
  let shut: F = float(0);
  for (const i of LIGHTING) {
    const middle = u.middle.element(i).toVar();
    const way = u.face.element(i).toVar();
    const here = at.sub(middle.xyz).dot(way.xyz).toVar();
    const along = towards.dot(way.xyz).toVar();
    const reach = here.negate().div(along).toVar();
    const off = length(at.add(towards.mul(reach)).sub(middle.xyz))
      .sub(middle.w)
      .toVar();
    const ahead = step(0.02, reach)
      .mul(step(0.02, abs(along)))
      .toVar();
    const soft = max(reach.mul(0.012), 0.015);
    hours = hours.add(ahead.mul(step(off, 0)).mul(sign(here)).mul(u.across.element(i).x));
    shut = max(
      shut,
      ahead
        .mul(smoothstep(soft.negate(), soft, off))
        .mul(smoothstep(soft, soft.negate(), off.sub(way.w))),
    );
  }
  return { hours: hours.toVar(), shut: shut.toVar() };
};

/** The hour a point is seen at from the eye that draws it. */
export const hourAt = (u: Later, to: V3): F => u.hour.add(hoursTo(u, to).hours);

/** The light on a point at the hour it is seen at: that of whatever hour it came through a ring from, and how much of it the ring's own band lets by. */
export function lightOn(
  u: Later,
  sky: OpenSky,
  at: V3,
  hour: F,
): { readonly light: Light; readonly reached: F } {
  const here = sky.light(hour);
  const { hours, shut } = lightThrough(u, at, here.towards);
  const { towards, night, low, share, sunlight } = sky.light(hour.add(hours));
  return { light: { ...here, towards, night, low, share, sunlight }, reached: shut.oneMinus() };
}

/** What another hour throws on a point facing `normal`: a ring is a window on its hour, and lights what stands near it. */
export function spilt(u: Later, { day }: OpenSky, at: V3, normal: V3, hour: F): V3 {
  let sum: V3 = vec3(0, 0, 0);
  for (const i of LIGHTING) {
    const middle = u.middle.element(i).toVar();
    const way = u.face.element(i).xyz;
    const from = middle.xyz.sub(at).toVar();
    const far = length(from).toVar();
    const towards = from.div(far).toVar();
    const side = towards.dot(way).toVar();
    const beyond = hour.sub(sign(side).mul(u.across.element(i).x)).toVar();
    const reach = middle.w.mul(middle.w).toVar();
    const much = reach
      .div(far.mul(far).add(reach))
      .mul(abs(side).mul(0.8).add(0.2))
      .mul(max(normal.dot(towards).add(0.2), 0));
    sum = sum.add(mix(day.at("horizon", beyond), day.at("sunlight", beyond), 0.4).mul(much));
  }
  return sum;
}

/** `shown` with `far` metres of the hour's air before it, toward `look`, and the low sun's glow over both. */
export function aired(light: Light, shown: V3, look: V3, far: F): V3 {
  const thick = exp(far.mul(-0.0021)).oneMinus();
  return coated(coated(shown, haze(light, thick)), glare(light, look));
}

/** What becomes of a colour once it is mixed, how a part's picture comes to the page. What lies in the water says how much of it is `gone` into the page. */
export type Show = (shown: V3, gone?: F) => V4;

/** Where the water starts to run out into the page, and where it is all page (from the frame's top). */
const EBB = { from: 0.79, to: 1 } as const;

/**
 * How much of a place in the frame is the page already. The picture has no
 * lower edge: toward the page the water thins into ripples that lie along it
 * and grow as they come nearer, drift, and draw in and out as it would on a
 * beach. A painter lets each fade, a cel has them in three flat tones.
 */
export const ebb = (u: Later, at: V2, { wash }: Hand): F => {
  const share = at.y
    .sub(EBB.from)
    .div(EBB.to - EBB.from)
    .clamp(0, 1)
    .pow(1.6)
    .toVar();
  const down = max(at.y.mul(u.frame.z).add(u.frame.w), 0.02);
  const across = at.x.mul(u.frame.x).add(u.frame.y).div(down);
  const lap = sin(u.time.mul(0.32).add(across.mul(0.35))).mul(0.05);
  const ripple = gnoise(
    vec2(across.mul(0.55).add(u.time.mul(0.03)), log(down).mul(11).add(lap.mul(4))),
  )
    .mul(0.62)
    .add(gnoise(vec2(across.mul(1.9).sub(u.time.mul(0.05)), log(down).mul(25).add(7))).mul(0.38));
  const run = share
    .mul(2.05)
    .add(lap.mul(share))
    .sub(smoothstep(0.24, 0.76, ripple).mul(0.95));
  return wash(smoothstep(0, 1, run), 3);
};

/**
 * What a scene painted in display values puts on the stage: light over a
 * dark page, a picture on paper over a light one, and `gone` of it the page
 * itself. The mirror in the water (`water.ts`) keeps the paint as it was
 * mixed: the water mixes it again.
 */
export const exposed = (
  u: { readonly dark: F },
  { ground, paint }: Grounds,
  shown: V3,
  gone: F,
): V3 =>
  Fn(() => {
    const held = shown.clamp(0, 1.6).toVar();
    const light = linearFromSrgb(held).toVar();
    const paper = paint(light.min(1)).add(max(light.sub(1), vec3(0, 0, 0)));
    // Mixed by eye, not by light: halfway to a page looks halfway.
    const seen = mix(sqrt(mix(paper, light, u.dark)), sqrt(ground), gone).toVar();
    return select(mirrorsEye, held, seen.mul(seen));
  })();
