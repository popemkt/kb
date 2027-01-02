/**
 * How whoever was moulded in Blender is painted (`cast.ts`): part by part, by
 * the sun, the lamps and the other hour beside them, as everything else on
 * the deck is.
 */
import { Record as Records } from "effect";
import { Mesh, MeshBasicNodeMaterial, type BufferGeometry } from "three/webgpu";
import {
  Discard,
  Fn,
  abs,
  attribute,
  cameraPosition,
  clamp,
  float,
  length,
  mix,
  mod,
  positionWorld,
  sqrt,
  smoothstep,
  step,
  varying,
  vec3,
} from "three/tsl";
import type { Show } from "../open-sky/easel";
import type { OpenSky } from "../open-sky/open-sky";
import { painted } from "../open-sky/painter";
import { aired, hoursTo, lightOn, spilt, type F, type Later, type V3 } from "./air";
import type { Instances } from "./almanac";
import { PART, type Part } from "./cast";
import { flaked, meetingLight } from "./seam";
import { lampLight, lampsOn, underRoof } from "./station";

/** What the mould tells of a point: which part it is of, how open it lies, and how loose it hangs. */
export function stuffOf(): { readonly part: F; readonly open: F; readonly loose: F } {
  const stuff = attribute<"vec3">("_stuff", "vec3");
  return { part: stuff.x, open: stuff.y, loose: stuff.z };
}

/** Whether a point is of a part: 1 or 0. */
export const isPart = (part: F, name: Part): F => step(abs(part.sub(PART[name])), 0.5);

/** What is told of each part, for the part a point is of: nothing of one that is left out. */
const told = <P extends Part>(part: F, each: Readonly<Record<P, number>>): F =>
  Records.toEntries(each).reduce<F>(
    (sum, [name, much]) => sum.add(isPart(part, name).mul(much)),
    float(0),
  );

type Ink = readonly [number, number, number];
/** The colours of somebody's parts. */
export type Inks = Readonly<Partial<Record<Part, Ink>>>;
export const inkOf = (part: F, inks: Inks): V3 =>
  Records.keys(PART).reduce<V3>(
    (sum, name) => {
      const ink = inks[name];
      return ink ? sum.add(vec3(...ink).mul(isPart(part, name))) : sum;
    },
    vec3(0, 0, 0),
  );

/** How thick about each part is, in metres: as far as its rims can reach into it. */
const THICK = {
  skin: 0.08,
  hair: 0.12,
  coat: 0.1,
  trim: 0.1,
  legs: 0.11,
  shoes: 0.1,
  sole: 0.02,
  scarf: 0.07,
  metal: 0.015,
  case: 0.1,
  strap: 0.1,
  fur: 0.09,
  pale: 0.06,
  nose: 0.02,
  eye: 0.02,
  toy: 0.3,
  lamp: 0.06,
} as const satisfies Record<Part, number>;

/** How polished some of them are. */
const POLISH = { hair: 0.25, metal: 0.6, eye: 0.7, toy: 0.55, lamp: 0.5 } as const;

/** Somebody as they are now: where each point of their mould is in the world, and which way it faces. */
export interface Posed {
  readonly at: V3;
  readonly face: V3;
  /** The colour of a part of them, where a pixel is so many metres wide. */
  readonly ink: (part: F, pixel: F) => V3;
  /** Who is somewhere else at another hour is drawn once for each they can be seen at: which hour this one of them is for, and how many there are. */
  readonly seenAt?: Instances;
}

/** One who was moulded, as they are now. */
export function figure(
  u: Later,
  sky: OpenSky,
  show: Show,
  shape: BufferGeometry,
  { at: where, face, ink: inked, seenAt }: Posed,
): Mesh {
  const made = stuffOf();
  const material = new MeshBasicNodeMaterial();
  material.fog = false;
  material.positionNode = where;
  const [facing, part, open] = [varying(face), varying(made.part), varying(made.open)];
  const meant = seenAt ? varying(seenAt.nth) : null;

  material.colorNode = Fn(() => {
    const at = vec3(positionWorld).toVar();
    const look = at.sub(cameraPosition).toVar();
    const far = length(look).toVar();
    look.divAssign(far);
    const seen = hoursTo(u, at);
    const nth = seen.nth.toVar();
    if (meant) Discard(abs(nth.sub(meant)).greaterThan(0.5));
    const hour = u.hour.add(seen.hours).toVar();
    const pixel = u.pixel.mul(far).toVar();
    const { gone, burning } = flaked(u, at, pixel);
    Discard(gone.greaterThan(0.5));

    const clock = mod(hour, 24).toVar();
    const { light, reached } = lightOn(u, sky, at, hour);
    const normal = facing.normalize().toVar();
    const ink = inked(part, pixel).toVar();
    const shelter = underRoof(at, light.towards);
    const graze = clamp(look.dot(normal).negate(), 0, 1);
    const shown = painted(light, {
      base: ink,
      normal,
      look,
      // In hundredths of the picture, as round as the part is thick, and three times as fine, or a rim would be all there is of an arm.
      inside: sqrt(graze.mul(graze).oneMinus().max(0))
        .oneMinus()
        .mul(told(part, THICK))
        .mul(320)
        .div(pixel.mul(u.lines)),
      gloss: told(part, POLISH),
      // What they keep of it from themselves: in a fold or under a chin no sun gets to.
      reached: reached.mul(shelter.sun).mul(smoothstep(0.2, 0.52, open)),
      open: shelter.open.mul(mix(float(0.4), float(1), open)),
    }).toVar();
    // The sky makes stone of what it lights alone; under skin there is blood.
    shown.mulAssign(mix(vec3(1, 1, 1), vec3(1.34, 1.03, 0.87), isPart(part, "skin")));
    shown.addAssign(
      ink.mul(
        lampLight(u, { at, normal, clock, nth })
          .add(spilt(u, sky, at, normal, hour).mul(0.3))
          .mul(mix(float(0.5), float(1), open)),
      ),
    );
    // A lantern burns when the lamps do.
    shown.addAssign(vec3(1, 0.72, 0.36).mul(isPart(part, "lamp")).mul(lampsOn(u, clock).mul(1.5)));
    // Who steps through a ring goes as everything does that it stands in: in flakes, lit by where they are bound.
    shown.assign(mix(shown, meetingLight(sky, hour), burning));
    return show(aired(light, shown, look, far));
  })();
  const mesh = new Mesh(shape, material);
  mesh.frustumCulled = false;
  if (seenAt) {
    mesh.onBeforeRender = () => {
      mesh.count = seenAt.count();
    };
  }
  return mesh;
}
