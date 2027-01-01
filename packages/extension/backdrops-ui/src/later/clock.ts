/**
 * Who is at the station, and when. One day, told once: everything that moves
 * by the hour asks here, so what a ring shows an hour on is what the picture
 * itself comes to.
 *
 * She comes in the early afternoon and waits on the bench. He comes off the
 * five o'clock train. They walk out through the gate to the machine, come
 * back to the bench with something warm as the sun goes down, and take the
 * eight o'clock home. After that the station is the cat's.
 *
 * Places are metres along the deck, right of the eye, and metres off.
 */
import {
  clamp,
  cos,
  float,
  fract,
  max,
  min,
  mix,
  pow,
  select,
  sin,
  smoothstep,
  step,
  vec2,
} from "three/tsl";
import { TAU } from "../scene/math";
import type { F, V2 } from "./air";

/** Where the bench, the jetty's end, the machine and the way in are, along the deck. */
export const SPOTS = { bench: 7.3, edge: -3.5, machine: 13.4, out: 17.4 } as const;
/** Where they walk, and where their feet are as they sit. */
const WALK = -14.7;
const SEAT = -15.38;

/** One stretch of someone's day: when they set off, how long they walk, and where to. */
type Walk = readonly [at: number, over: number, to: readonly [x: number, z: number]];

/** How far two easy steps go, in metres, and how much of a walk goes into setting off and again into stopping. */
const STRIDE = 1.16;
const EASING = 0.09;
/** How long it takes to turn before a walk and after it, in hours. */
const TURNING = 0.014;

/** How somebody is turned when they do not walk, until an hour. */
type Rest = readonly [until: number, way: number];
/** When they sit, and how long it takes them to sit down and get up. */
type Sitting = readonly [from: number, to: number, into: number, out: number];

/** One of the two: their whole day. */
interface Told {
  readonly here: readonly [from: number, to: number];
  readonly from: readonly [x: number, z: number];
  readonly walks: readonly Walk[];
  readonly rests: readonly Rest[];
  readonly sits: readonly Sitting[];
}

const QUARTER = Math.PI / 2;

/** The story: everything there is to know of who is where, told once. */
const STORY = {
  her: {
    here: [13.3, 20.25],
    from: [SPOTS.out, WALK],
    walks: [
      [13.3, 1.3, [SPOTS.bench, SEAT]],
      [17.1, 0.075, [3.4, WALK]],
      [17.31, 0.19, [13.1, WALK]],
      [17.92, 0.19, [SPOTS.bench, SEAT]],
      [20.04, 0.22, [SPOTS.edge + 1.2, WALK]],
    ],
    // On the bench she looks down the line; then at him, and then at the sun.
    rests: [
      [17.13, QUARTER * 1.3],
      [18, Math.PI],
      [24, QUARTER * 0.8],
    ],
    sits: [
      [14.62, 17.075, 0.2, 0.036],
      [18.13, 20.015, 0.036, 0.036],
    ],
  },
  him: {
    here: [17.08, 20.24],
    from: [SPOTS.edge, WALK],
    walks: [
      [17.1, 0.11, [2.3, WALK]],
      [17.325, 0.19, [12, WALK]],
      [17.9, 0.19, [6.2, SEAT]],
      [20.04, 0.22, [SPOTS.edge, WALK]],
    ],
    rests: [
      [18, 0.2],
      [24, QUARTER * 1.2],
    ],
    sits: [[18.12, 20, 0.036, 0.036]],
  },
} as const satisfies Record<string, Told>;

/** What a walk comes to: how far and which way, and in how many strides of what length. */
function paced(from: readonly [number, number], [, , to]: Walk) {
  const [dx, dz] = [to[0] - from[0], to[1] - from[1]];
  const long = Math.hypot(dx, dz) / (1 - EASING);
  const strides = Math.max(1, Math.round(long / STRIDE));
  // Round by the near side, as one does who would be seen.
  const heading = Math.atan2(dz, dx);
  return {
    dx,
    dz,
    strides,
    stride: long / strides,
    heading: heading < -QUARTER ? heading + TAU : heading,
  };
}

/** Someone at an hour: whether they are here, where, and how they hold themselves. */
export interface Someone {
  readonly here: F;
  /** Where their feet are: along the deck, and off. */
  readonly place: V2;
  /** Where in their stride they are: a whole turn is two steps, and it only ever runs on. */
  readonly step: F;
  /** How far a whole stride takes them, in metres: nothing as they stand. */
  readonly stride: F;
  readonly sit: F;
  /** Which way their body is turned: 0 along the deck to the right, half a turn to the left, a quarter toward the eye. */
  readonly way: F;
}

/**
 * Somebody by their day, for the shader. They set off, keep one pace and
 * stop. Their steps are counted out over each walk, so a foot that is down
 * stays where it was put, whichever way they go.
 */
function told({ here, from, walks, rests, sits }: Told, hour: F): Someone {
  let place: V2 = vec2(...from);
  let strode: F = float(0);
  let stride: F = float(0);
  let way: F = float(rests.at(-1)?.[1] ?? 0);
  for (const [until, rest] of rests.slice(0, -1).toReversed()) {
    way = select(hour.lessThan(until), float(rest), way);
  }
  let was = from;
  for (const walk of walks) {
    const [at, over, to] = walk;
    const pace = paced(was, walk);
    const t = clamp(hour.sub(at).div(over), 0, 1).toVar();
    const [off, left] = [min(t, EASING).toVar(), max(t.sub(1 - EASING), 0).toVar()];
    const gone = off
      .mul(off)
      .div(2 * EASING)
      .add(clamp(t.sub(EASING), 0, 1 - 2 * EASING))
      .add(left.sub(left.mul(left).div(2 * EASING)))
      .div(1 - EASING);
    place = place.add(vec2(pace.dx, pace.dz).mul(gone));
    strode = strode.add(t.mul(pace.strides));
    stride = stride.add(min(min(t, t.oneMinus()).div(EASING), 1).max(0).mul(pace.stride));
    way = mix(
      way,
      float(pace.heading),
      smoothstep(at - TURNING, at + TURNING, hour).mul(
        smoothstep(at + over + TURNING, at + over - TURNING, hour),
      ),
    );
    was = to;
  }
  let sit: F = float(0);
  for (const [down, up, into, out] of sits) {
    sit = max(sit, smoothstep(down, down + into, hour).mul(smoothstep(up, up - out, hour)));
  }
  return {
    here: step(here[0], hour).mul(step(hour, here[1])),
    place,
    step: strode.mul(TAU),
    stride,
    sit,
    way,
  };
}

/** Her day and his, by the clock, for the shader. */
export const whoIsHere = (clock: F): { readonly her: Someone; readonly him: Someone } => ({
  her: told(STORY.her, clock),
  him: told(STORY.him, clock),
});

/** How far the body is behind the feet as they sit. */
const SAT = 0.5;

/** Where the middle of their body is, over the deck. */
export const standsAt = ({ place, sit, way }: Someone): V2 =>
  place.sub(vec2(cos(way), sin(way)).mul(sit.mul(SAT)));

/** The cat has the bench before she comes and after they go. */
const CAT = { until: 14.1, from: 20.6 } as const;
/** Whether the bench is the cat's. */
export const catIsHere = (clock: F): F => step(clock, CAT.until).add(step(CAT.from, clock)).min(1);

/** How long the train is, where its near end stands at the station (metres along the line from the eye), and how often it comes. */
export const TRAIN = { long: 57, stop: 12.4, every: 3 } as const;

/** When one comes, how long it takes coming in and standing, and how far off it is then and how fast it goes. */
const FIRST = 16.86;
const [COMES, LEAVES, COMING, GOING] = [0.17, 0.46, 170, 2600];

/** How long ago, in hours, the last train came in. */
export const sinceIn = (hour: F): F => fract(hour.sub(FIRST).div(TRAIN.every)).mul(TRAIN.every);

/**
 * How far along the line the train's near end is: every three hours one comes
 * up the line, stands a while, and goes back the way it came. It is never
 * seen far off: through the first ring it is an hour later and the line is
 * empty, so it comes out of the ring as out of a door.
 */
export function trainAt(hour: F): F {
  const since = sinceIn(hour).toVar();
  const coming = pow(clamp(since.div(COMES), 0, 1).oneMinus(), 2).mul(COMING);
  const going = pow(since.sub(LEAVES).max(0), 2).mul(GOING);
  return select(since.lessThan(LEAVES), coming, going).add(TRAIN.stop);
}
