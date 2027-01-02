/**
 * Everybody on the deck. Each is a shape moulded in Blender and hung on bones
 * (`cast.ts`, `rig.ts`); what is loose on them, hair, the skirt of a coat, the
 * end of a scarf and a balloon, the wind has hold of here. They are painted as
 * everything else is: by the sun, the lamps and the other hour beside them.
 * They are drawn once for every hour the deck can be seen at, and each shows
 * only where that hour is, so somebody going through the ring is there as
 * far as they have gone through it.
 */
import type { Mesh } from "three/webgpu";
import {
  abs,
  attribute,
  cos,
  cross,
  int,
  length,
  max,
  mix,
  normalGeometry,
  positionGeometry,
  sin,
  smoothstep,
  step,
  varying,
  vec2,
  vec3,
} from "three/tsl";
import type { Show } from "../open-sky/easel";
import type { OpenSky } from "../open-sky/open-sky";
import type { F, Later, V3, V4 } from "./air";
import type { Cast } from "./cast";
import { NAMES, SPOTS, type Who } from "./clock";
import { figure, inkOf, isPart, stuffOf, type Inks, type Posed } from "./figure";
import { STATION } from "./plan";
import { BUILD } from "./posture";
import { JOINTS, skeleton } from "./rig";

/** Her case. */
const LOAD = { case: [0.71, 0.4, 0.25], strap: [0.96, 0.84, 0.63] } as const;
const INK = {
  her: {
    skin: [1, 0.83, 0.74],
    hair: [0.25, 0.15, 0.27],
    coat: [0.93, 0.27, 0.25],
    trim: [0.72, 0.16, 0.22],
    legs: [0.25, 0.2, 0.36],
    shoes: [0.45, 0.23, 0.22],
    sole: [0.24, 0.13, 0.2],
    scarf: [0.74, 0.88, 0.97],
    metal: [0.96, 0.77, 0.42],
    ...LOAD,
  },
  him: {
    skin: [0.98, 0.8, 0.69],
    hair: [0.18, 0.16, 0.26],
    coat: [0.22, 0.32, 0.6],
    trim: [0.15, 0.22, 0.46],
    legs: [0.34, 0.33, 0.46],
    shoes: [0.94, 0.92, 0.94],
    sole: [0.72, 0.7, 0.8],
    scarf: [0.97, 0.72, 0.3],
    metal: [0.86, 0.87, 0.93],
  },
  child: {
    skin: [1.0, 0.83, 0.74],
    hair: [0.35, 0.23, 0.2],
    coat: [0.37, 0.62, 0.85],
    legs: [0.96, 0.94, 0.93],
    shoes: [0.25, 0.21, 0.36],
    scarf: [1.0, 0.95, 0.86],
    case: [0.85, 0.25, 0.29],
    strap: [0.85, 0.25, 0.29],
    trim: [1.0, 0.82, 0.29],
    sole: [0.17, 0.14, 0.25],
    metal: [0.95, 0.78, 0.42],
    toy: [1.0, 0.35, 0.31],
  },
  keeper: {
    skin: [0.95, 0.76, 0.64],
    hair: [0.73, 0.71, 0.76],
    coat: [0.95, 0.92, 0.85],
    legs: [0.18, 0.2, 0.33],
    shoes: [0.17, 0.14, 0.25],
    scarf: [0.24, 0.29, 0.53],
    trim: [0.18, 0.23, 0.45],
    sole: [0.17, 0.14, 0.25],
    metal: [0.95, 0.78, 0.42],
    lamp: [1.0, 0.82, 0.48],
  },
} as const satisfies Record<Who, Inks>;

/** How much of the wind a coat takes, by how long it is. */
const SKIRT = { her: 1, him: 0.42, child: 0.8, keeper: 0.5 } as const satisfies Record<Who, number>;

/** A way turned as `q` turns. */
const turnedBy = (q: V4, v: V3): V3 => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2));

/** The wind along the deck, in gusts, never quite down. */
const windOf = (u: Later): V3 =>
  vec3(-0.96, 0, 0.3).mul(
    sin(u.time.mul(0.43))
      .mul(0.22)
      .add(sin(u.time.mul(1.13)).mul(0.1))
      .add(0.95),
  );

/** The loose end of each one's scarf: how far it reaches, and what it is banded with. */
const SCARF = {
  her: { long: 0.94, band: [0.86, 0.3, 0.3] },
  him: { long: 0.64, band: [0.3, 0.3, 0.52] },
  child: { long: 0.5, band: [0.85, 0.25, 0.29] },
  keeper: { long: 0.42, band: [0.95, 0.77, 0.42] },
} as const satisfies Record<Who, unknown>;
/** Where along it its bands begin and end. */
const BANDS = [
  [0.7, 0.77],
  [0.82, 0.92],
] as const;

/** The loose end of a scarf, a band on the wind from where it is tied: where it goes and which way it faces, `along` from 0 to 1. */
function streaming(
  {
    from,
    wind,
    along,
    time,
    long,
    still,
  }: {
    readonly from: V3;
    readonly wind: V3;
    readonly along: F;
    readonly time: F;
    readonly long: number;
    /** How far out of the wind it is, as they sit. */
    readonly still: F;
  },
  { place, face }: { readonly place: V3; readonly face: V3 },
) {
  const lies = (t: F): V3 => {
    const s = t.mul(5);
    const beat = time.mul(3.4).sub(s.mul(0.95));
    // It swings wider the farther out it is, and sinks.
    return vec3(
      wind.x.mul(s.mul(0.141).sub(s.mul(s).mul(0.006))).mul(still.mul(-0.5).add(1)),
      sin(beat)
        .mul(s)
        .mul(0.016)
        .sub(s.mul(s.mul(0.006).add(0.024)).mul(still.mul(2.2).add(1))),
      wind.z.mul(s.mul(0.13)).add(sin(beat.add(0.9)).mul(s).mul(0.026)),
    ).mul(long);
  };
  const on = lies(along).toVar();
  const out = lies(along.add(0.02))
    .sub(lies(along.sub(0.02)))
    .normalize()
    .toVar();
  // It hangs on edge, and turns a little over as it goes.
  const roll = sin(time.mul(2.1).sub(along.mul(4)))
    .mul(0.85)
    .mul(along)
    .toVar();
  const side = cross(out, vec3(0, cos(roll), sin(roll)))
    .negate()
    .normalize()
    .toVar();
  const up = cross(side, out).negate().toVar();
  const set = (v: V3): V3 => out.mul(v.x.negate()).add(up.mul(v.y)).add(side.mul(v.z));
  return { at: from.add(on).add(set(vec3(0, place.y, place.z))), face: set(face) };
}

/** Where the mould has somebody's scarf tied, and the middle of their face. */
const MOULD = {
  her: skeleton(BUILD.her).mould,
  him: skeleton(BUILD.him).mould,
  child: skeleton(BUILD.child).mould,
  keeper: skeleton(BUILD.keeper).mould,
} as const satisfies Record<Who, unknown>;
const faceOf = (name: Who) =>
  MOULD[name].head.at.clone().add({ x: 0, y: 0.13 * BUILD[name].face, z: 0 });

/** One of them at the `nth` hour: where a point of the mould is, and which way it faces. */
function posed(u: Later, { name, nth }: { readonly name: Who; readonly nth: F }) {
  const { size, apart } = BUILD[name];
  const spot = u.almanac.row(nth, name, "spot").toVar();
  const { x: cs, y: sn, z: walk } = u.almanac.row(nth, name, "facing").toVar();
  const { z: here, w: sit } = spot;
  /** From the world's axes to their own, and back. */
  const own = (v: V3): V3 => vec3(v.x.mul(cs).add(v.z.mul(sn)), v.y, v.z.mul(cs).sub(v.x.mul(sn)));
  const back = (v: V3): V3 => vec3(v.x.mul(cs).sub(v.z.mul(sn)), v.y, v.x.mul(sn).add(v.z.mul(cs)));
  const { part, loose } = stuffOf();
  // Nothing on one of them stirs as it does on the other.
  const time = u.time.add(apart[0]);
  // What they walk into is a wind too.
  const wind = own(windOf(u))
    .sub(vec3(walk.mul(0.26), 0, 0))
    .toVar();

  const [cloth, hair] = [isPart(part, "coat").add(isPart(part, "trim")), isPart(part, "hair")];
  // A skirt lies close about the legs of one who sits.
  const close = smoothstep(0, 0.15, loose).mul(cloth).mul(sit).toVar();
  const mould = positionGeometry.mul(mix(vec3(1, 1, 1), vec3(0.42, 1, 0.68), close)).toVar();
  const which = attribute<"uvec4">("skinIndex", "uvec4");
  const share = attribute<"vec4">("skinWeight", "vec4");
  let hung: V3 = vec3(0, 0, 0);
  let face: V3 = vec3(0, 0, 0);
  for (const k of ["x", "y", "z", "w"] as const) {
    const { turn, to } = u.almanac.bone(nth, name, int(which[k]));
    const [turn_, to_] = [turn.toVar(), to.toVar()];
    hung = hung.add(turnedBy(turn_, mould).add(to_.xyz).mul(to_.w).mul(share[k]));
    face = face.add(turnedBy(turn_, normalGeometry).mul(share[k]));
  }

  // Skirts and hair give to the wind by how loose they hang, and ripple in it.
  const beat = sin(time.mul(3.1).add(mould.y.mul(6)).add(mould.x.mul(5)));
  // On the side it comes from it only presses the cloth to them.
  const toLee = wind.normalize().toVar();
  const lee = mould.xz.normalize().dot(toLee.xz);
  const flapping = wind
    .mul(beat.mul(0.25).add(1))
    .mul(smoothstep(-0.5, 1, lee).mul(0.15).add(0.012).mul(SKIRT[name]))
    .mul(sit.mul(-0.75).add(1));
  const waving = sin(time.mul(2.6).add(mould.y.mul(11)).add(mould.z.mul(9)));
  const streams = vec3(
    wind.x.mul(0.12).add(waving.mul(0.028)),
    length(wind).mul(loose).mul(0.025),
    wind.z.mul(0.12).add(waving.mul(0.016)),
  );
  // A balloon leans with the wind on its string, and tugs at it.
  const tugs = vec3(
    wind.x.mul(0.34).add(sin(time.mul(1.3)).mul(0.1)),
    sin(time.mul(2.3)).mul(0.03).sub(0.06),
    wind.z.mul(0.34).add(sin(time.mul(0.9).add(1)).mul(0.09)),
  ).mul(loose.mul(loose));
  const toy = isPart(part, "toy").add(isPart(part, "legs").mul(step(1e-3, loose)));
  const at = hung.add(flapping.mul(cloth).add(streams.mul(hair)).mul(loose)).add(tugs.mul(toy));
  const knot = MOULD[name].tail.at;
  const tied = u.almanac.bone(nth, name, int(JOINTS.indexOf("tail")));
  const end = streaming(
    {
      // It leaves the neck on the side it blows to, and under the chin if that is ahead.
      from: tied.to.xyz
        .add(vec3(...knot))
        .add(vec3(toLee.x.mul(0.05).add(0.03), max(toLee.x, 0).mul(-0.055), toLee.z.mul(0.06))),
      wind,
      along: loose,
      time,
      long: SCARF[name].long,
      still: sit,
    },
    { place: positionGeometry.sub(vec3(...knot)), face: normalGeometry },
  );
  const flies = isPart(part, "scarf").mul(step(1e-3, loose)).toVar();
  const where = mix(at, end.at, flies);
  const facing = mix(face, end.face, flies);
  const stand = vec3(spot.x, STATION.deck, spot.y);
  return {
    // Nobody here: all of them is one point.
    at: stand.add(back(where).mul(size).mul(here)).toVar(),
    face: back(facing),
  };
}

/** A face, as far as one sees it from here: two eyes under the fringe with the light in them, a mouth, and the blood in the cheeks. `on`: from the middle of the head, its face toward +x. */
function faced(
  ink: V3,
  { part, on, pixel }: { readonly part: F; readonly on: V3; readonly pixel: F },
) {
  const skin = isPart(part, "skin").mul(step(0.03, on.x)).mul(step(-0.2, on.y)).toVar();
  const soft = pixel.div(0.03);
  const aside = abs(on.z).sub(0.046);
  const eye = length(vec2(aside.div(0.0165), on.y.add(0.022).div(0.025)));
  // Dark above where the lashes are, and its own colour below.
  const iris = mix(vec3(0.42, 0.24, 0.4), vec3(0.15, 0.09, 0.2), smoothstep(-0.034, -0.014, on.y));
  ink.assign(mix(ink, iris, smoothstep(soft.add(1), 1, eye).mul(skin).mul(0.94)));
  const glint = length(vec2(aside.add(0.004), on.y.add(0.013))).div(0.0055);
  ink.assign(mix(ink, vec3(1, 1, 1), smoothstep(1.2, 0.8, glint).mul(skin).mul(0.9)));
  const mouth = length(vec2(on.z.div(0.013), on.y.add(0.083).div(0.0035)));
  ink.assign(
    mix(ink, vec3(0.72, 0.34, 0.36), smoothstep(soft.add(1), 0.6, mouth).mul(skin).mul(0.6)),
  );
  const cheek = length(vec2(abs(on.z).sub(0.066).div(0.032), on.y.add(0.058).div(0.02)));
  ink.assign(mix(ink, vec3(1, 0.5, 0.46), smoothstep(1, 0.3, cheek).mul(skin).mul(0.4)));
}

/** One of them, once for every hour they can be seen at. */
function someone(u: Later, name: Who): Posed {
  const seenAt = u.almanac.instances(name);
  const { nth } = seenAt;
  const on = varying(positionGeometry.sub(vec3(...faceOf(name))).div(BUILD[name].face));
  const along = varying(stuffOf().loose);
  return {
    ...posed(u, { name, nth }),
    ink: (part, pixel) => {
      const ink = inkOf(part, INK[name]).toVar();
      faced(ink, { part, on, pixel });
      for (const [from, to] of BANDS) {
        const band = step(from, along).mul(step(along, to)).mul(isPart(part, "scarf"));
        ink.assign(mix(ink, vec3(...SCARF[name].band), band));
      }
      return ink;
    },
    seenAt,
  };
}

/** The cat, who has the end of the bench the whole time: where she lies, and her colours. */
const CAT = {
  at: [SPOTS.bench + 0.92, STATION.deck + 0.47, -15.82],
  inks: {
    fur: [0.94, 0.63, 0.3],
    pale: [1, 0.94, 0.86],
    nose: [0.85, 0.44, 0.42],
    eye: [0.16, 0.1, 0.18],
  },
} as const;

/** She breathes, and the end of her tail is never quite still. */
function cat(u: Later): Posed {
  const { loose } = stuffOf();
  const breath = sin(u.time.mul(1.5)).mul(0.005).mul(step(loose, 0.01));
  const swings = sin(u.time.mul(0.9).sub(loose.mul(1.3)))
    .mul(0.07)
    .add(sin(u.time.mul(2.7).sub(loose.mul(2))).mul(0.018))
    .mul(loose)
    .mul(loose);
  return {
    at: vec3(...CAT.at)
      .add(positionGeometry)
      .add(normalGeometry.mul(breath))
      .add(vec3(swings, abs(swings).mul(0.3), 0)),
    face: normalGeometry,
    ink: (part) => inkOf(part, CAT.inks),
  };
}

export const folk = (u: Later, sky: OpenSky, show: Show, cast: Cast): readonly Mesh[] => [
  ...NAMES.map((name) => figure(u, sky, show, cast[name], someone(u, name))),
  figure(u, sky, show, cast.cat, cat(u)),
];
