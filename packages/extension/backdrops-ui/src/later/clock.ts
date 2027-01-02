/**
 * Who is at the station, and when. One day, told once: everything that moves
 * by the hour asks here, so what a ring shows an hour on is what the picture
 * itself comes to.
 *
 * She comes in the early afternoon and waits on the bench. He comes off the
 * five o'clock train. They walk out through the gate to the machine, come
 * back to the bench with something warm as the sun goes down, and take the
 * eight o'clock home, he holding back at the door for her. The cat has the
 * end of the bench the whole time.
 *
 * Nobody and nothing comes or goes but by a way one can see: on foot along
 * the deck, through the door of a train, or in somebody's hand.
 *
 * Places are metres along the deck, right of the eye, and metres off. It is
 * all reckoned in numbers, once a frame for each hour that can be seen
 * (`almanac.ts`), so a shader only looks up what somebody is doing.
 */
import { clamp, clamp01, lerp, smoothstep, TAU } from "../scene/math";

/** Where the bench, the jetty's end, the machine and the way in are, along the deck. */
export const SPOTS = { bench: 7.3, edge: -3.5, machine: 13.4, out: 17.4 } as const;
/** Where they walk, and where their feet are as they sit. */
export const WALK = -14.7;
const SEAT = -15.38;
/** Where one is aboard: past the door, and behind the side of the train. */
const ABOARD = -5.5;

/** One stretch of someone's day: when they set off, how long they walk, and where to. */
type Walk = readonly [at: number, over: number, to: readonly [x: number, z: number]];

/**
 * How somebody walks, and nobody quite as another: how far two of their easy
 * steps go, in metres; how far they get ahead of an even pace and behind it
 * again, as a part of the way, and how often; and what their steps are drawn by.
 */
interface Gait {
  readonly stride: number;
  readonly drift: readonly [much: number, often: number];
  readonly draw: number;
}
/** How many strides it takes to get to one's pace and to lose it, and how long till the legs go at their own. */
const EASING = { pace: 0.7, legs: 0.5 } as const;
/** How much of a stride a foot is down for, and how far ahead of the body it is put, as a part of one. */
export const DOWN = 0.62;
const AHEAD = 0.27;
/** How much one step differs from the next, in metres. */
const UNEVEN = 0.07;
/** How long it takes to turn, half of it, in hours; and how much one turns before feet have to be lifted for it. */
const TURNING = 0.014;
const SHUFFLES = 0.5;

/** How somebody is turned when they do not walk, until an hour. */
type Rest = readonly [until: number, way: number];
/** When they sit, and how long it takes them to sit down and get up. */
type Sitting = readonly [from: number, to: number, into: number, out: number];

/** When something is put down or picked up, and how long the stoop for it takes. */
type Stoop = readonly [at: number, over: number];

/** One of the two: their whole day. */
interface Told {
  readonly gait: Gait;
  readonly here: readonly [from: number, to: number];
  readonly from: readonly [x: number, z: number];
  readonly walks: readonly Walk[];
  readonly rests: readonly Rest[];
  readonly sits: readonly Sitting[];
  /** What they have with them when they come, where they put it down and pick it up again. */
  readonly load?: { readonly down: Stoop; readonly up: Stoop };
}

const QUARTER = Math.PI / 2;

/** The story: everything there is to know of who is where, told once. */
const STORY = {
  her: {
    gait: { stride: 1.12, drift: [0.011, 2], draw: 3.1 },
    here: [13.3, 20.3],
    from: [SPOTS.out, WALK],
    walks: [
      [13.3, 1.2, [SPOTS.bench, SEAT]],
      [17.1, 0.087, [2.75, WALK]],
      [17.31, 0.176, [13.1, WALK]],
      [17.925, 0.172, [SPOTS.bench, SEAT]],
      [19.985, 0.245, [ABOARD - 0.5, WALK]],
    ],
    // On the bench she looks down the line; then at him, and then at the sun.
    rests: [
      [14.66, Math.PI],
      [17.13, QUARTER * 1.3],
      [18, Math.PI],
      [19.945, QUARTER * 0.8],
      [24, Math.PI],
    ],
    // Her case, beside her on the deck.
    load: { down: [14.49, 0.16], up: [19.952, 0.05] },
    sits: [
      [14.68, 17.075, 0.16, 0.036],
      [18.118, 19.95, 0.046, 0.04],
    ],
  },
  him: {
    gait: { stride: 1.36, drift: [-0.016, 1], draw: 8.7 },
    here: [17.035, 20.3],
    from: [ABOARD, WALK],
    walks: [
      [17.062, 0.138, [1.5, WALK]],
      [17.337, 0.172, [12, WALK]],
      [17.894, 0.2, [6.2, SEAT]],
      [19.97, 0.19, [SPOTS.edge + 0.5, WALK + 1]],
      [20.205, 0.05, [ABOARD, WALK]],
    ],
    // At the door he turns to her.
    rests: [
      [18, 0.2],
      [20.05, QUARTER * 1.2],
      [24, 0.3],
    ],
    sits: [[18.15, 19.924, 0.034, 0.03]],
  },
} as const satisfies Record<string, Told>;

/** So much of a way of `whole`, gone at an even pace but for `ease` of it at either end, in which one sets off and stops. It comes to `whole - ease`. */
function ramped(at: number, whole: number, ease: number): number {
  const on = clamp(at, 0, whole);
  const [off, left] = [Math.min(on, ease), Math.max(on - (whole - ease), 0)];
  return (
    off ** 2 / (2 * ease) + clamp(on - ease, 0, whole - 2 * ease) + left - left ** 2 / (2 * ease)
  );
}

/** What a walk comes to: how far and which way, and in how many strides of what length, the last a half one that brings the feet together. */
function paced(from: readonly [number, number], [, , to]: Walk, { stride }: Gait) {
  const [dx, dz] = [to[0] - from[0], to[1] - from[1]];
  const long = Math.hypot(dx, dz);
  const strides = Math.max(1, Math.round(long / stride + EASING.pace - 0.5)) + 0.5;
  // Round by the near side, as one does who would be seen.
  const heading = Math.atan2(dz, dx);
  return {
    along: [dx / long, dz / long] as const,
    strides,
    stride: long / (strides - EASING.pace),
    heading: heading < -QUARTER ? heading + TAU : heading,
  };
}

/**
 * What a foot does. It stands so far ahead of the body, and goes to so far
 * ahead of it next, in metres; `through` is how much of its own stride has
 * gone by (it is down until `DOWN`), and `lifted` how far it is up to turn on
 * the spot. A foot that is down stays where it was put, whatever the body
 * does over it.
 */
export interface Tread {
  readonly stands: number;
  readonly next: number;
  readonly through: number;
  readonly lifted: number;
}

/** Someone at an hour: whether they are here, where, and how they hold themselves. */
export interface Someone {
  readonly here: boolean;
  /** Where the middle of their body is: along the deck, and off. */
  readonly place: readonly [x: number, z: number];
  /** Where in their stride they are (a turn is two steps), and how much they walk at all. */
  readonly turn: number;
  readonly walk: number;
  readonly treads: readonly [Tread, Tread];
  readonly sit: number;
  /** Which way their body is turned: 0 along the deck to the right, half a turn to the left, a quarter toward the eye. */
  readonly way: number;
  /** How far their head is turned ahead of it: one looks where one is going before one goes. */
  readonly lead: number;
  readonly load: Load;
}

/** What someone has with them: whether it is in their hand, how near the deck it is (1, on it), how far they stoop to it, and whether it stands there without them. */
interface Load {
  readonly held: boolean;
  readonly lowered: number;
  readonly stoop: number;
  readonly left: boolean;
}
const NOTHING: Load = { held: false, lowered: 0, stoop: 0, left: false };

/** How much of a stoop goes by before what is carried is down. */
const SET = 0.55;
/** How far ahead of her she puts her case, and how far to the side her hand is. */
export const REACH = { ahead: 0.55, aside: 0.235 } as const;
/** Where that is, along the deck and off, and which way she is turned as she does. */
export const CASE = {
  at: [SPOTS.bench - REACH.ahead, SEAT + REACH.aside],
  way: Math.PI,
} as const;

function carried({ load }: Told, hour: number): Load {
  if (!load) return NOTHING;
  const { down, up } = load;
  const t = clamp01((hour - down[0]) / down[1]) - clamp01((hour - up[0]) / up[1]);
  return {
    held: t <= SET,
    lowered: smoothstep(0, SET, t),
    stoop: smoothstep(0, SET * 0.9, t) * smoothstep(1, SET, t),
    left: t > SET,
  };
}

/** One of their turns: from when to when, and how far round. */
type Turn = readonly [from: number, to: number, round: number];

/** Every turn in someone's day: from one rest to the next, into a walk and out of it. */
function turnsOf({ from, walks, rests, gait }: Told): readonly Turn[] {
  const rested = (hour: number) => rests.find(([until]) => until > hour)?.[1] ?? 0;
  // Who walks as it changes how they rest comes to it at the end of their walk.
  const walking = (hour: number) => walks.some(([at, over]) => at <= hour && hour < at + over);
  const turns: Turn[] = rests
    .slice(0, -1)
    .filter(([until]) => !walking(until))
    .map(([until, rest]) => [until - TURNING, until + TURNING, rested(until) - rest]);
  let was = from;
  for (const walk of walks) {
    const [at, over, to] = walk;
    const { heading } = paced(was, walk, gait);
    // Nearly all of it is done before the first step is taken, and begun before the last.
    turns.push(
      [at - 1.6 * TURNING, at + 0.4 * TURNING, heading - rested(at)],
      [at + over - 0.4 * TURNING, at + over + 1.6 * TURNING, rested(at + over) - heading],
    );
    was = to;
  }
  return turns;
}

/** One step is not quite the next: what sets the `nth` of a walk apart, from -0.5 to 0.5. */
const unlike = (nth: number, draw: number): number => {
  const n = Math.sin(nth * 12.9898 + draw * 78.233) * 43758.5453;
  return n - Math.floor(n) - 0.5;
};

/** One walk of somebody's, at an hour: how far they are, and what their feet do. */
function walked(from: readonly [number, number], walk: Walk, gait: Gait, hour: number) {
  const [at, over] = walk;
  const { along, strides, stride } = paced(from, walk, gait);
  const [much, often] = gait.drift;
  const t = clamp01((hour - at) / over);
  const long = strides + EASING.legs;
  /** How many strides they have taken. */
  const phase = ramped((t + Math.sin(t * TAU * often) * much) * long, long, EASING.legs);
  const gone = (by: number) => ramped(by, strides, EASING.pace) * stride;
  const here = gone(phase);
  const tread = (ahead: number): Tread => {
    const nth = Math.floor(phase + ahead);
    /** Where it is put for the `k`th time: under where the body will be over it. It starts where they stood and ends where they stop. */
    const put = (k: number): number => {
      const over_ = k - ahead + AHEAD;
      if (over_ < 0.4) return 0;
      if (over_ > strides - 0.25) return gone(strides);
      return gone(over_) + unlike(k + ahead, gait.draw + at) * UNEVEN;
    };
    const stands = put(nth);
    const next = lerp(stands, put(nth + 1), smoothstep(0, 0.1, phase));
    return { stands: stands - here, next: next - here, through: phase + ahead - nth, lifted: 0 };
  };
  return {
    gone: [along[0] * here, along[1] * here] as const,
    turn: phase * TAU,
    walk: smoothstep(0, EASING.pace, Math.min(phase, strides - phase)),
    treads: [tread(0), tread(0.5)] as const,
  };
}

/** How far each foot is lifted to turn where they stand: a few small steps, one foot and then the other. */
function shuffled(turns: readonly Turn[], hour: number): readonly [number, number] {
  const lifts: [number, number] = [0, 0];
  for (const [since, until, round] of turns) {
    const t = (hour - since) / (until - since);
    if (Math.abs(round) < SHUFFLES || t <= 0 || t >= 1) continue;
    const half = ((t * (Math.abs(round) > 2 ? 2 : 1)) % 1) * 2;
    lifts[0] += Math.sin(clamp01((half - 0.1) / 0.85) * Math.PI);
    lifts[1] += Math.sin(clamp01((half - 1.05) / 0.85) * Math.PI);
  }
  return lifts;
}

/** How far the body is behind the feet as they sit. */
const SAT = 0.5;
const STOOD: Tread = { stands: 0, next: 0, through: 0, lifted: 0 };

/**
 * Somebody by their day. They turn, set off on a short step, walk at a pace
 * of their own and bring their feet together where they stop.
 */
function told(someone: Told): (hour: number) => Someone {
  const { here, from, walks, rests, sits, gait } = someone;
  const turns = turnsOf(someone);
  const wayAt = (hour: number): number =>
    turns.reduce(
      (way, [since, until, round]) => way + smoothstep(since, until, hour) * round,
      rests[0]?.[1] ?? 0,
    );
  return (hour) => {
    let [x, z] = from;
    let now = { turn: 0, walk: 0, treads: [STOOD, STOOD] as readonly [Tread, Tread] };
    let was = from;
    for (const walk of walks) {
      if (hour < walk[0]) break;
      const { gone, ...going } = walked(was, walk, gait, hour);
      x += gone[0];
      z += gone[1];
      now = going;
      was = walk[2];
    }
    const sit = sits.reduce(
      (most, [down, up, into, out]) =>
        Math.max(most, smoothstep(down, down + into, hour) * smoothstep(up, up - out, hour)),
      0,
    );
    const way = wayAt(hour);
    const lifts = shuffled(turns, hour);
    return {
      ...now,
      here: here[0] <= hour && hour <= here[1],
      place: [x - Math.cos(way) * sit * SAT, z - Math.sin(way) * sit * SAT],
      treads: [
        { ...now.treads[0], lifted: lifts[0] },
        { ...now.treads[1], lifted: lifts[1] },
      ],
      sit,
      way,
      lead: wayAt(hour + TURNING * 0.6) - way,
      load: carried(someone, hour),
    };
  };
}

/** Her day and his, by the clock. */
export const WHO = { her: told(STORY.her), him: told(STORY.him) } as const;
