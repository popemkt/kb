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
} from "./air";
import { hoursAbout } from "./almanac";
import { figure, onHead, PART, type Held } from "./figure";
import { STATION } from "./plan";
import { BUILD, LARGE } from "./posture";
import { flaked, meetingLight } from "./seam";
import { lampLight, underRoof } from "./station";

/** The card someone is seen on: how wide and how high, and how far to the eye's side of them it hangs. */
const CARD = { wide: 2.7, tall: 2.35, before: 0.6 } as const;
/** How many hours off they can be seen at: an hour back, now and an hour on, and the same past the keeper. */
const SEEN = { back: 1, on: 1 } as const;

/** Her case, whoever has it. */
const LOAD = { case: [0.71, 0.4, 0.25], strap: [0.96, 0.84, 0.63] } as const;
const INK = {
  her: {
    skin: [1, 0.83, 0.74],
    hair: [0.25, 0.15, 0.27],
    coat: [0.93, 0.27, 0.25],
    legs: [0.25, 0.2, 0.36],
    shoes: [0.45, 0.23, 0.22],
    scarf: [1, 0.95, 0.86],
    ...LOAD,
  },
  him: {
    skin: [0.98, 0.8, 0.69],
    hair: [0.18, 0.16, 0.26],
    coat: [0.22, 0.32, 0.6],
    legs: [0.34, 0.33, 0.46],
    shoes: [0.94, 0.92, 0.94],
    scarf: [0.97, 0.72, 0.3],
    ...LOAD,
  },
} as const satisfies Record<
  string,
  Readonly<Record<keyof typeof PART, readonly [number, number, number]>>
>;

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

/** One of them at an hour as they are turned and hold themselves: between the world's axes and their own, and their shape in them. */
function posed(u: Later, nth: F, him: F) {
  const row = (name: Parameters<Later["almanac"]["row"]>[2]) =>
    u.almanac.row(nth, him, name).toVar();
  const { x: cs, y: sn, z: walk } = row("facing");
  const { w: sit } = row("spot");
  const more = row("more");
  /** From the world's axes to their own, and back. */
  const turned = (v: V3): V3 =>
    vec3(v.x.mul(cs).add(v.z.mul(sn)), v.y, v.z.mul(cs).sub(v.x.mul(sn)));
  const back = (v: V3): V3 => vec3(v.x.mul(cs).sub(v.z.mul(sn)), v.y, v.x.mul(sn).add(v.z.mul(cs)));
  const gust = sin(u.time.mul(0.43))
    .mul(0.22)
    .add(sin(u.time.mul(1.13)).mul(0.1))
    .add(0.95);
  const wind = turned(vec3(-0.96, 0, 0.3))
    .xz.mul(gust)
    .toVar();
  const held: Held = {
    legs: [row("legA"), row("legB")],
    arms: [row("armA"), row("armB")],
    feet: row("feet"),
    drawn: more.xy,
    surge: more.z,
    trunk: row("trunk"),
    head: row("head"),
    // Nothing on one of them stirs as it does on the other.
    who: vec4(sit, him, walk, u.time.add(him.mul(BUILD.him.apart[0]))).toVar(),
    load: row("load"),
  };
  // What they walk into is a wind too.
  const body = figure(held, wind.sub(vec2(walk.mul(0.26), 0)));
  /** A point in their own measure. */
  const own = (p: V3): V3 => p.div(LARGE).sub(vec3(held.surge, 0, 0));
  const shape = (p: V3) => body(own(p)).mul(vec2(LARGE, 1));
  return { turned, back, sit, held, own, shape };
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
    nth,
    sit,
    turned,
    back,
  }: {
    readonly on: V3;
    readonly look: V3;
    readonly pixel: F;
    readonly feet: V3;
    /** The hour this one of them is for. */
    readonly nth: F;
    readonly sit: F;
    readonly turned: (v: V3) => V3;
    readonly back: (v: V3) => V3;
  },
) {
  // Where the whole of them would be at another hour than this one of them is, there is nobody.
  const nearest = on.sub(look.mul(0.1)).toVar();
  const off = (at: V3) => abs(hoursTo(u, at).nth.sub(nth)).greaterThan(0.5);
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
  const seen = hoursTo(u, at);
  Discard(abs(seen.nth.sub(nth)).greaterThan(0.5));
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
  return { p, at, hour: u.hour.add(seen.hours).toVar(), cover, slope, normal };
}

/** A face, as far as one sees it from here: two eyes under the fringe, and the blood in the cheeks. */
function faced(
  ink: V3,
  {
    part,
    p,
    held,
    pixel,
  }: {
    readonly part: F;
    /** In their own measure. */ readonly p: V3;
    readonly held: Held;
    readonly pixel: F;
  },
): V3 {
  const u_ = onHead(p, held.head, held.feet.w).toVar();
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
  const hours = hoursAbout(SEEN.back, SEEN.on);
  const [him, nth] = [index.mod(2), hours.nth(floor(index.div(2)))];
  /** Where their middle is, and whether they are here at all. */
  const spot = u.almanac.row(nth, him, "spot").toVar();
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
  const which = varying(vec2(nth, him));

  const paint = Fn(() => {
    const on = vec3(positionWorld).toVar();
    const look = on.sub(cameraPosition).normalize().toVar();
    const far = length(on.sub(cameraPosition)).toVar();
    const pixel = u.pixel.mul(far).toVar();
    const { x: nth_, y: him_ } = which;
    const { turned, back, sit, held, own, shape } = posed(u, nth_, him_);

    const { p, at, hour, cover, slope, normal } = walkedInto(u, shape, {
      on,
      look,
      pixel,
      feet,
      nth: nth_,
      sit,
      turned,
      back,
    });
    const part = shape(p).y.toVar();
    const { gone, burning } = flaked(u, at, pixel);
    Discard(gone.greaterThan(0.5));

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
    const ink = faced(inkOf(part, step(0.5, him_)).toVar(), { part, p: own(p), held, pixel });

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
      ink.mul(
        lampLight(u, { at, normal, clock, nth: nth_ }).add(
          spilt(u, sky, at, normal, hour).mul(0.3),
        ),
      ),
    );
    // Who steps through a ring goes as everything does that it stands in: in flakes, lit by where they are bound.
    shown.assign(mix(shown, meetingLight(sky, hour), burning));
    const seen = show(aired(light, shown, look, far)).toVar();
    return vec4(seen.rgb, cover);
  })();
  material.colorNode = paint;
  const mesh = new Mesh(new PlaneGeometry(1, 1), material);
  mesh.frustumCulled = false;
  mesh.count = hours.count * 2;
  mesh.renderOrder = 2;
  return mesh;
}
