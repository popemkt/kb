/**
 * The two of them. Each is a shape in space (`figure.ts`) that a line of
 * sight is walked into, on a card that only bounds it, and is painted as
 * everything else is: by the sun, the lamps and the other hour beside them.
 * They are drawn once for every hour the deck can be seen at, and each shows
 * only where that hour is, so somebody going through the ring is there as
 * far as they have gone through it.
 */
import { Record as Records } from "effect";
import { Mesh, MeshBasicNodeMaterial, PlaneGeometry } from "three/webgpu";
import {
  Break,
  Discard,
  Fn,
  If,
  Loop,
  abs,
  cameraPosition,
  clamp,
  cos,
  float,
  floor,
  instanceIndex,
  length,
  max,
  min,
  mix,
  mod,
  positionGeometry,
  positionWorld,
  sin,
  smoothstep,
  sqrt,
  step,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import type { OpenSky } from "../open-sky/open-sky";
import { painted } from "../open-sky/painter";
import { TAU } from "../scene/math";
import {
  aired,
  hoursTo,
  lightOn,
  spilt,
  type F,
  type V2,
  type Later,
  type Show,
  type V3,
  type V4,
} from "./air";
import { standsAt, whoIsHere, type Someone } from "./clock";
import { figure, onHead, PART, posture, type Posture } from "./figure";
import { STATION } from "./plan";
import { lampLight, underRoof } from "./station";

/** The card someone is seen on: how wide and how high, and how far to the eye's side of them it hangs. */
const CARD = { wide: 2.7, tall: 2.35, before: 0.6 } as const;
/** How many hours off they can be seen at: an hour back, now and an hour on, and the same past the keeper. */
const SEEN = { back: 1, each: 3 } as const;
/** They are drawn a little larger than life: it is them one looks for. */
const LARGE = 1.1;
/** As far as a head turns from its body. */
const NECK = 1.15;

const INK = {
  her: {
    skin: [1, 0.83, 0.74],
    hair: [0.25, 0.15, 0.27],
    coat: [0.93, 0.27, 0.25],
    legs: [0.25, 0.2, 0.36],
    shoes: [0.45, 0.23, 0.22],
    scarf: [1, 0.95, 0.86],
  },
  him: {
    skin: [0.98, 0.8, 0.69],
    hair: [0.18, 0.16, 0.26],
    coat: [0.22, 0.32, 0.6],
    legs: [0.34, 0.33, 0.46],
    shoes: [0.94, 0.92, 0.94],
    scarf: [0.97, 0.72, 0.3],
  },
} as const satisfies Record<
  string,
  Readonly<Record<keyof typeof PART, readonly [number, number, number]>>
>;

/** Which way someone's head is turned from their body: about, and now and then to the other, if they are by. */
function glanceOf(who: Someone, other: Someone, time: F): F {
  const to = standsAt(other).sub(standsAt(who)).toVar();
  const off = to.y.atan(to.x).sub(who.way).toVar();
  // The short way round.
  const round = off.sub(floor(off.div(TAU).add(0.5)).mul(TAU));
  const now = time.mul(0.33).add(who.place.x.mul(0.4));
  const seeking = smoothstep(-0.1, 0.35, sin(now).add(sin(now.mul(2.3)).mul(0.5)))
    .mul(other.here)
    .mul(smoothstep(4, 2.5, length(to)));
  const about = sin(time.mul(0.21))
    .mul(0.3)
    .add(sin(time.mul(0.57)).mul(0.1));
  return mix(about, clamp(round, -NECK, NECK), seeking);
}

/** The colour of a part of one of them. */
function inkOf(part: F, him: F): V3 {
  let ink: V3 = vec3(0, 0, 0);
  for (const [name, number] of Records.toEntries(PART)) {
    ink = ink.add(
      mix(vec3(...INK.her[name]), vec3(...INK.him[name]), him).mul(
        step(abs(part.sub(number)), 0.5),
      ),
    );
  }
  return ink;
}

/** One of them as they are turned and hold themselves: between the world's axes and their own, and their shape in them. */
function posed(
  u: Later,
  { facing, doing, gaze }: { readonly facing: V2; readonly doing: V4; readonly gaze: F },
) {
  const way = facing.normalize().toVar();
  /** From the world's axes to their own, and back. */
  const turned = (v: V3): V3 =>
    vec3(v.x.mul(way.x).add(v.z.mul(way.y)), v.y, v.z.mul(way.x).sub(v.x.mul(way.y)));
  const back = (v: V3): V3 =>
    vec3(v.x.mul(way.x).sub(v.z.mul(way.y)), v.y, v.x.mul(way.y).add(v.z.mul(way.x)));
  const gust = sin(u.time.mul(0.43))
    .mul(0.22)
    .add(sin(u.time.mul(1.13)).mul(0.1))
    .add(0.95);
  const wind = turned(vec3(-0.96, 0, 0.3))
    .xz.mul(gust)
    .toVar();
  const who = step(0.5, doing.w).toVar();
  const held = posture({
    step: doing.x,
    stride: doing.y.div(LARGE),
    sit: doing.z,
    him: who,
    gaze,
    time: u.time,
  });
  // What they walk into is a wind too.
  const body = figure(held, wind.sub(vec2(doing.y.mul(0.22), 0)));
  const shape = (p: V3) => body(p.div(LARGE)).mul(vec2(LARGE, 1));
  return { turned, back, who, held, shape };
}

/** Walk a line of sight into one of them: the point it meets, how much of the pixel that covers, and which way it faces there. */
function walkedInto(
  u: Later,
  shape: (p: V3) => V2,
  {
    on,
    look,
    pixel,
    feet,
    hours,
    sit,
    turned,
    back,
  }: {
    readonly on: V3;
    readonly look: V3;
    readonly pixel: F;
    readonly feet: V3;
    readonly hours: F;
    readonly sit: F;
    readonly turned: (v: V3) => V3;
    readonly back: (v: V3) => V3;
  },
) {
  // Where the whole of them would be at another hour than this one of them is, there is nobody.
  const nearest = on.sub(look.mul(0.1)).toVar();
  const off = (at: V3) => abs(hoursTo(u, at).sub(hours)).greaterThan(0.01);
  Discard(off(nearest).and(off(nearest.add(look.mul(1.4)))));
  const start = turned(on.sub(look.mul(0.7)).sub(feet)).toVar();
  const along = turned(look).toVar();
  // The sight's nearest to the upright they stand about: past a coat's reach it meets nothing.
  const flat = along.xz.toVar();
  const past = start.xz.sub(flat.mul(start.xz.dot(flat).div(flat.dot(flat)))).toVar();
  Discard(length(past.sub(vec2(sit.mul(0.2), 0))).greaterThan(1.05));
  const gone = max(start.xz.dot(flat).div(flat.dot(flat)).negate().sub(1.05), 0).toVar();
  // The nearest it came to them, in pixels' worth, and where that was.
  const least = float(1e3).toVar();
  const best = float(0).toVar();
  Loop({ start: 0, end: 36, type: "int", condition: "<" }, () => {
    const d = shape(start.add(along.mul(gone))).x.toVar();
    If(d.lessThan(least), () => {
      least.assign(d);
      best.assign(gone);
    });
    If(d.lessThan(0.0018).or(gone.greaterThan(2.4)), () => {
      Break();
    });
    gone.addAssign(d.mul(0.9).max(0.006));
  });
  Discard(least.greaterThan(pixel));
  const p = start.add(along.mul(best)).toVar();
  const at = back(p).add(feet).toVar();
  const here = hoursTo(u, at).toVar();
  Discard(abs(here.sub(hours)).greaterThan(0.01));
  const cover = smoothstep(pixel, pixel.mul(0.15), least);

  const e = max(pixel.mul(0.35), 0.0025).toVar();
  const slope = vec3(0, 0, 0).toVar();
  for (const [x, y, z] of [
    [1, -1, -1],
    [-1, -1, 1],
    [-1, 1, -1],
    [1, 1, 1],
  ] as const) {
    const corner = vec3(x, y, z);
    slope.addAssign(corner.mul(shape(p.add(corner.mul(e))).x));
  }
  const normal = back(slope.normalize()).toVar();
  return { p, at, here, cover, slope, normal };
}

/** A face, as far as one sees it from here: two eyes under the fringe, and the blood in the cheeks. */
function faced(
  ink: V3,
  {
    part,
    p,
    held,
    pixel,
  }: { readonly part: F; readonly p: V3; readonly held: Posture; readonly pixel: F },
): V3 {
  const u_ = onHead(p.div(LARGE), held.head, held.feet.w).toVar();
  const skin = step(part, 1.5).mul(step(0.03, u_.x)).mul(step(-0.2, u_.y));
  const eye = length(vec2(abs(u_.z).sub(0.05).div(0.016), u_.y.add(0.018).div(0.026)));
  const soft = pixel.div(0.03);
  ink.assign(mix(ink, vec3(0.2, 0.13, 0.28), smoothstep(soft.add(1), 1, eye).mul(skin).mul(0.9)));
  const cheek = length(vec2(abs(u_.z).sub(0.072).div(0.034), u_.y.add(0.055).div(0.02)));
  ink.assign(mix(ink, vec3(1, 0.5, 0.46), smoothstep(1, 0.3, cheek).mul(skin).mul(0.4)));
  return ink;
}

export function folk(u: Later, sky: OpenSky, show: Show): Mesh {
  const index = float(instanceIndex);
  const him = index.mod(2).toVar();
  const nth = floor(index.div(2));
  const meant = nth
    .mod(SEEN.each)
    .sub(SEEN.back)
    .mul(u.each)
    .add(floor(nth.div(SEEN.each)).mul(u.day));
  /** One of them, by this instance's hour. */
  const one = (of: (who: Someone, other: Someone) => V4) =>
    Fn(() => {
      const { her, him: he } = whoIsHere(mod(u.hour.add(meant), 24));
      return mix(of(her, he), of(he, her), him);
    })();
  /** Where their middle is, whether they are here at all, and which way their head is turned. */
  const spot = one((who, other) =>
    vec4(standsAt(who), who.here, glanceOf(who, other, u.time)),
  ).toVar();
  const stand = vec3(spot.x, STATION.deck, spot.y).toVar();
  const towards = cameraPosition.sub(stand).toVar();
  const level = vec2(towards.x, towards.z).normalize().toVar();

  const material = new MeshBasicNodeMaterial({ transparent: true });
  material.fog = false;
  material.depthWrite = false;
  // Nobody here: the card is a point.
  material.positionNode = stand
    .add(
      vec3(level.y, 0, level.x.negate())
        .mul(positionGeometry.x.mul(CARD.wide))
        .add(vec3(0, 1, 0).mul(positionGeometry.y.add(0.49).mul(CARD.tall)))
        .mul(spot.z),
    )
    .add(vec3(level.x, 0, level.y).mul(CARD.before));

  const feet = varying(stand);
  const hours = varying(meant);
  /** Where in their stride they are, how long it is, how far they sit, and who it is. */
  const doing = varying(
    vec4(one(({ step: turn, stride, sit }) => vec4(turn, stride, sit, 0)).xyz, him),
  );
  const facing = varying(one(({ way }) => vec4(cos(way), sin(way), 0, 0)).xy);
  const gaze = varying(spot.w);

  const paint = Fn(() => {
    const on = vec3(positionWorld).toVar();
    const look = on.sub(cameraPosition).normalize().toVar();
    const far = length(on.sub(cameraPosition)).toVar();
    const pixel = u.pixel.mul(far).toVar();
    const { turned, back, who, held, shape } = posed(u, { facing, doing, gaze });

    const { p, at, here, cover, slope, normal } = walkedInto(u, shape, {
      on,
      look,
      pixel,
      feet,
      hours,
      sit: doing.z,
      turned,
      back,
    });
    const part = shape(p).y.toVar();

    const hour = u.hour.add(here).toVar();
    const clock = mod(hour, 24).toVar();
    const { light, reached } = lightOn(u, sky, at, hour);
    // What they keep of it from themselves.
    const sun = turned(light.towards).toVar();
    const clear = float(1).toVar();
    Loop({ start: 1, end: 6, type: "int", condition: "<" }, ({ i }) => {
      const reach = float(i).mul(0.055);
      clear.assign(
        min(
          clear,
          smoothstep(0, 0.012, shape(p.add(slope.normalize().mul(0.02)).add(sun.mul(reach))).x),
        ),
      );
    });
    const ink = faced(inkOf(part, who).toVar(), { part, p, held, pixel });

    const shelter = underRoof(at, light.towards);
    const graze = clamp(look.dot(normal).negate(), 0, 1);
    const shown = painted(light, {
      base: ink,
      normal,
      look,
      inside: sqrt(graze.mul(graze).oneMinus().max(0)).oneMinus().mul(5),
      gloss: step(abs(part.sub(PART.hair)), 0.5).mul(0.25),
      reached: reached.mul(shelter.sun).mul(clear),
      open: shelter.open,
    }).toVar();
    shown.addAssign(
      ink.mul(lampLight(u, at, normal, clock).add(spilt(u, sky, at, normal, hour).mul(0.3))),
    );
    const seen = show(aired(light, shown, look, far)).toVar();
    return vec4(seen.rgb, cover);
  })();
  material.colorNode = paint;
  const mesh = new Mesh(new PlaneGeometry(1, 1), material);
  mesh.frustumCulled = false;
  mesh.count = SEEN.each * 2 * 2;
  mesh.renderOrder = 2;
  return mesh;
}
