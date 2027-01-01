/**
 * Who is at the station, and when. One day, told once: everything that moves
 * by the hour asks here, so what a ring shows an hour on is what the picture
 * itself comes to.
 *
 * The gate in the deck is an hour across. So whoever goes through it on the
 * half hour and comes back an hour later is seen on both sides of it at once,
 * as they are and as they will be; and the four of them go by turns, two on
 * the half hour and two against them, so at nearly any hour there is somebody
 * to be seen twice (`posture.test.ts`). They know it. Before they go through
 * they stop and wave, and an hour on, on the other side, they wave back.
 *
 * She comes in the early afternoon with her case, and waits. He comes off the
 * train before five, and she goes to meet him. They go to the machine and
 * stand at the rail, sit on the bench as the sun goes down, and take the last
 * train home, he holding back at the door for her. A child with a balloon is
 * everywhere at once till supper. The stationmaster winds the clock, empties
 * the post box, lights the lamps and goes his round with a lantern. The cat
 * has the end of the bench the whole time.
 *
 * Nobody and nothing comes or goes but by a way one can see: on foot along
 * the deck, through the door of a train, or in somebody's hand.
 *
 * Places are metres along the deck, right of the eye, and metres off. It is
 * all reckoned in numbers, once a frame for each hour that can be seen
 * (`almanac.ts`), so a shader only looks up what somebody is doing.
 */
import { angleDelta, clamp, clamp01, lerp, smoothstep, TAU } from "../scene/math";
import { PACE } from "./plan";

/** Where the bench, the jetty's end, the machine and the way in are, along the deck. */
export const SPOTS = { bench: 7.3, edge: -3.5, machine: 13.4, out: 17.4 } as const;
/** Where they walk, and where their feet are as they sit. */
export const WALK = -14.7;
const SEAT = -15.38;
/** Where one is aboard: past the door, and behind the side of the train. */
const ABOARD = -5.5;
/** Against the rail at the back, and before the machine. */
const RAIL = -17.05;
const SHELF = [SPOTS.machine + 0.65, -15.7] as const;

type Spot = readonly [x: number, z: number];
/** What somebody does next: at an hour they turn a way, or walk to a place and turn that way there. How long a walk takes is how far it is (`paced`). */
type Move = readonly [at: number, way: number, to?: Spot];

/**
 * How somebody walks, and nobody quite as another: how fast, in metres a
 * second; how far two of their easy steps go, in metres; how far they get ahead of an even pace and behind it
 * again, as a part of the way, and how often; and what their steps are drawn by.
 */
interface Gait {
  readonly speed: number;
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
const TURNING = 0.016;
const SHUFFLES = 0.5;

/** How long it takes to sit down, and to get up again. */
const SITTING = { down: 0.05, up: 0.04 } as const;

/** What one does with one's hands where one stands. `posture.ts` has how. */
export type Act = "wave" | "point" | "reach" | "pet" | "lean";
/** How long it takes to begin it, and to leave off. */
const BEGINS = 0.016;

/** When something is put down or picked up, and how long the stoop for it takes. */
type Stoop = readonly [at: number, over: number];

/** One of them: their whole day. */
interface Told {
  readonly gait: Gait;
  readonly here: readonly [from: number, to: number];
  readonly from: Spot;
  /** Which way they face as they come. */
  readonly facing: number;
  readonly moves: readonly Move[];
  readonly sits?: readonly (readonly [from: number, to: number])[];
  readonly does?: readonly (readonly [from: number, to: number, act: Act])[];
  /** What they have with them: never out of their hand, or where they put it down and pick it up again. */
  readonly load?: "kept" | { readonly down: Stoop; readonly up: Stoop };
}

const QUARTER = Math.PI / 2;

/** Which way: along the deck to where it ends, back to the trains, toward the eye, and out over the water behind. */
const [ON, BACK, HERE, AWAY] = [0, Math.PI, QUARTER, -QUARTER];

/** Where each of them stands to wave at the gate, on this side of it and beyond. */
const GATE = {
  her: [
    [10.75, WALK],
    [13.9, WALK],
  ],
  him: [
    [8.7, WALK - 0.25],
    [14.9, WALK - 0.25],
  ],
  child: [
    [10.9, -14.1],
    [13.85, -14.2],
  ],
  keeper: [
    [8.9, -13.7],
    [15, -14],
  ],
} as const;
/** What the stationmaster has to do: the clock, the post and the lamp by the trains. */
const ROUND = { clock: [3.55, -16.3], post: [1.9, -16.1], lamp: [-2.6, -14.3] } as const;

/** The story: everything there is to know of who is where, told once. */
const STORY = {
  her: {
    gait: { speed: 1.05, stride: 1.12, drift: [0.011, 2], draw: 3.1 },
    here: [14.2, 21.345],
    from: [SPOTS.out, WALK],
    facing: BACK,
    moves: [
      [14.37, BACK, [SPOTS.bench, SEAT]],
      [14.645, HERE],
      // To the machine, and back from the rail an hour later.
      [15.24, ON, GATE.her[0]],
      [15.46, AWAY, SHELF],
      [15.69, AWAY, [15.3, RAIL]],
      [16.25, BACK, GATE.her[1]],
      [16.46, AWAY, [SPOTS.bench + 1.25, SEAT + 0.15]],
      // He is on this one.
      [16.76, BACK, [2.75, WALK]],
      [17.19, ON, GATE.her[0]],
      [17.46, AWAY, [13.1, RAIL]],
      [18.24, BACK, GATE.her[1]],
      [18.46, HERE, [SPOTS.bench, SEAT]],
      [19.39, ON, GATE.her[0]],
      [19.58, AWAY, [13.3, RAIL]],
      [20.39, BACK, GATE.her[1]],
      [20.57, BACK, [SPOTS.bench, SEAT]],
      [20.77, HERE, [-2.4, WALK]],
      [21.13, BACK, [ABOARD - 0.5, WALK]],
    ],
    // Her case, beside her on the deck.
    load: { down: [14.6, 0.04], up: [20.72, 0.04] },
    sits: [
      [14.67, 15.21],
      [18.65, 19.36],
    ],
    does: [
      [15.34, 15.45, "wave"],
      [15.6, 15.68, "reach"],
      [15.77, 16.22, "lean"],
      [16.34, 16.45, "wave"],
      [16.58, 16.73, "pet"],
      [16.93, 17.0, "wave"],
      [17.36, 17.45, "wave"],
      [17.56, 18.21, "lean"],
      [18.33, 18.45, "wave"],
      [19.48, 19.57, "wave"],
      [19.69, 20.36, "lean"],
      [20.47, 20.56, "wave"],
    ],
  },
  him: {
    gait: { speed: 1.12, stride: 1.36, drift: [-0.016, 1], draw: 8.7 },
    here: [16.855, 21.345],
    from: [ABOARD, WALK],
    facing: ON,
    moves: [
      [16.886, ON, [1.5, WALK]],
      [17.2, ON, GATE.him[0]],
      [17.47, AWAY, SHELF],
      [17.71, AWAY, [12.3, RAIL]],
      [18.25, BACK, GATE.him[1]],
      [18.47, HERE, [6.2, SEAT]],
      [19.4, ON, GATE.him[0]],
      [19.59, AWAY, [12.4, RAIL]],
      [20.39, BACK, GATE.him[1]],
      [20.58, BACK, [5.4, WALK]],
      [20.79, BACK, [-3, -13.8]],
      // At the door he turns to her.
      [21.08, HERE * 0.6],
      [21.205, BACK, [ABOARD, WALK]],
    ],
    sits: [[18.67, 19.37]],
    does: [
      [17.05, 17.1, "wave"],
      [17.36, 17.45, "wave"],
      [17.61, 17.69, "reach"],
      [17.8, 18.22, "lean"],
      [18.34, 18.45, "wave"],
      [19.49, 19.57, "wave"],
      [19.71, 19.95, "lean"],
      [20, 20.14, "point"],
      [20.18, 20.36, "lean"],
      [20.47, 20.56, "wave"],
    ],
  },
  child: {
    gait: { speed: 1.3, stride: 1, drift: [0.02, 3], draw: 5.3 },
    here: [14.2, 19.62],
    from: [SPOTS.out, -14.1],
    facing: BACK,
    moves: [
      [14.45, AWAY, [16.2, RAIL]],
      [15.25, BACK, GATE.child[1]],
      // To the cat, down to the trains, and back.
      [15.49, AWAY, [SPOTS.bench + 1.25, SEAT + 0.15]],
      [15.86, BACK, [0.6, -14.1]],
      [16.17, ON, GATE.child[0]],
      [16.5, AWAY, SHELF],
      [16.8, AWAY, [16.2, RAIL]],
      [17.27, BACK, GATE.child[1]],
      [17.5, AWAY, [SPOTS.bench + 1.25, SEAT + 0.15]],
      [17.82, BACK, [0.6, -14.1]],
      [18.17, ON, GATE.child[0]],
      [18.51, AWAY, [15.2, RAIL]],
      [19.28, BACK, GATE.child[1]],
      [19.52, ON, [SPOTS.out, -14.1]],
    ],
    load: "kept",
    does: [
      [14.7, 14.95, "point"],
      [15.35, 15.48, "wave"],
      [15.6, 15.83, "pet"],
      [16.04, 16.15, "point"],
      [16.37, 16.49, "wave"],
      [16.62, 16.74, "reach"],
      [16.95, 17.15, "point"],
      [17.37, 17.49, "wave"],
      [17.61, 17.79, "pet"],
      [18, 18.13, "wave"],
      [18.37, 18.49, "wave"],
      [18.75, 19.1, "point"],
      [19.37, 19.49, "wave"],
    ],
  },
  keeper: {
    gait: { speed: 0.95, stride: 1.24, drift: [-0.008, 2], draw: 12.9 },
    here: [13.4, 23.4],
    from: [SPOTS.out, -13.7],
    facing: BACK,
    moves: [
      [13.5, HERE * 1.2, [15.7, -15.9]],
      [15.4, BACK, GATE.keeper[1]],
      // The clock, the post, and back through.
      [15.64, AWAY, ROUND.clock],
      [16.03, AWAY, ROUND.post],
      [16.28, ON, GATE.keeper[0]],
      [16.63, HERE * 0.8, [15.7, -15.9]],
      [17.42, BACK, GATE.keeper[1]],
      // The lamps, as the sun goes.
      [17.64, AWAY, ROUND.lamp],
      [18.14, ON, GATE.keeper[0]],
      [18.64, HERE * 1.2, [15.7, -15.9]],
      [19.4, BACK, GATE.keeper[1]],
      [19.64, AWAY, ROUND.clock],
      [20.02, ON, GATE.keeper[0]],
      [20.64, HERE * 0.8, [15.7, -15.9]],
      // He sees the last train off, and has another look at the lamp.
      [21.15, BACK, GATE.keeper[1]],
      [21.62, AWAY, ROUND.lamp],
      [22.14, ON, GATE.keeper[0]],
      [22.64, HERE * 1.2, [15.7, -15.9]],
      [23.3, ON, [SPOTS.out, -13.7]],
    ],
    load: "kept",
    does: [
      [15.5, 15.6, "wave"],
      [15.86, 16.0, "reach"],
      [16.13, 16.25, "reach"],
      [16.51, 16.61, "wave"],
      [17.51, 17.61, "wave"],
      [18.02, 18.12, "reach"],
      [18.48, 18.61, "wave"],
      [19.48, 19.61, "wave"],
      [19.86, 19.99, "reach"],
      [20.32, 20.6, "wave"],
      [21.32, 21.6, "wave"],
      [21.98, 22.11, "reach"],
      [22.47, 22.6, "wave"],
    ],
  },
} as const satisfies Record<string, Told>;
export type Who = keyof typeof STORY;
/** All of them, in the order they are kept in. */
export const NAMES = ["her", "him", "child", "keeper"] as const satisfies readonly Who[];

/** So much of a way of `whole`, gone at an even pace but for `ease` of it at either end, in which one sets off and stops. It comes to `whole - ease`. */
function ramped(at: number, whole: number, ease: number): number {
  const on = clamp(at, 0, whole);
  const [off, left] = [Math.min(on, ease), Math.max(on - (whole - ease), 0)];
  return (
    off ** 2 / (2 * ease) + clamp(on - ease, 0, whole - 2 * ease) + left - left ** 2 / (2 * ease)
  );
}

/** What a walk comes to: how long it takes, which way it goes, and in how many strides of what length, the last a half one that brings the feet together. */
function paced(from: Spot, to: Spot, { speed, stride: easy }: Gait) {
  const [dx, dz] = [to[0] - from[0], to[1] - from[1]];
  const long = Math.hypot(dx, dz);
  const strides = Math.max(1, Math.round(long / easy + EASING.pace - 0.5)) + 0.5;
  const stride = long / (strides - EASING.pace);
  return {
    over: (((strides + EASING.legs) * stride) / speed) * PACE,
    along: [dx / long, dz / long] as const,
    strides,
    stride,
    heading: Math.atan2(dz, dx),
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
  /** What they do with their hands, and how much they are at it. */
  readonly act: { readonly name: Act; readonly much: number };
}

/** What someone has with them: whether it is in their hand, how near the deck it is (1, on it), how far they stoop to it, and whether it stands there without them. */
interface Load {
  readonly held: boolean;
  readonly lowered: number;
  readonly stoop: number;
  readonly left: boolean;
}
const NOTHING: Load = { held: false, lowered: 0, stoop: 0, left: false };
const KEPT: Load = { ...NOTHING, held: true };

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
  if (load === undefined) return NOTHING;
  if (load === "kept") return KEPT;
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
/** One of their walks: when they set off, how long it takes, and from where to where. */
export interface Walk {
  readonly at: number;
  readonly over: number;
  readonly from: Spot;
  readonly to: Spot;
}

/** How far round it is from one way to another: the shorter way, and right about by the near side, as one turns who would be seen. */
function roundTo(from: number, to: number): number {
  const round = angleDelta(from, to);
  const unseen = Math.abs(round) > 2.6 && Math.sin(from + round / 2) < 0;
  return unseen ? round - Math.sign(round) * TAU : round;
}

/** Everything somebody's moves come to: each walk, and each turn, into a walk, out of it, or where they stand. */
function movesOf({ from, facing, moves, gait }: Told) {
  const [walks, turns]: [Walk[], Turn[]] = [[], []];
  let [at, way]: [Spot, number] = [from, facing];
  const turned = (since: number, until: number, to: number) => {
    const round = roundTo(way, to);
    turns.push([since, until, round]);
    way += round;
  };
  for (const [hour, rests, to] of moves) {
    if (to !== undefined) {
      const { over, heading } = paced(at, to, gait);
      // Nearly all of a turn is done before the first step is taken, and begun before the last.
      turned(hour - 1.6 * TURNING, hour + 0.4 * TURNING, heading);
      turned(hour + over - 0.4 * TURNING, hour + over + 1.6 * TURNING, rests);
      walks.push({ at: hour, over, from: at, to });
      at = to;
    } else turned(hour - TURNING, hour + TURNING, rests);
  }
  return { walks, turns };
}

/** One step is not quite the next: what sets the `nth` of a walk apart, from -0.5 to 0.5. */
const unlike = (nth: number, draw: number): number => {
  const n = Math.sin(nth * 12.9898 + draw * 78.233) * 43758.5453;
  return n - Math.floor(n) - 0.5;
};

/** One walk of somebody's, at an hour: how far they are, and what their feet do. */
function walked({ at, over, from, to }: Walk, gait: Gait, hour: number) {
  const { along, strides, stride } = paced(from, to, gait);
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
  const { here, from, facing, sits = [], does = [], gait } = someone;
  const { walks, turns } = movesOf(someone);
  const wayAt = (hour: number): number =>
    turns.reduce(
      (way, [since, until, round]) => way + smoothstep(since, until, hour) * round,
      facing,
    );
  const at = (hour: number): Someone["act"] => {
    const now = does.find(([since, until]) => since <= hour && hour < until);
    if (!now) return { name: "wave", much: 0 };
    const [since, until, name] = now;
    return {
      name,
      much: smoothstep(since, since + BEGINS, hour) * smoothstep(until, until - BEGINS, hour),
    };
  };
  return (hour) => {
    let [x, z] = from;
    let now = { turn: 0, walk: 0, treads: [STOOD, STOOD] as readonly [Tread, Tread] };
    for (const walk of walks) {
      if (hour < walk.at) break;
      const { gone, ...going } = walked(walk, gait, hour);
      x += gone[0];
      z += gone[1];
      now = going;
    }
    const sit = sits.reduce(
      (most, [down, up]) =>
        Math.max(
          most,
          smoothstep(down, down + SITTING.down, hour) * smoothstep(up, up - SITTING.up, hour),
        ),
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
      act: at(hour),
    };
  };
}

/** Everybody's day, by the clock. */
export const WHO: Readonly<Record<Who, (hour: number) => Someone>> = {
  her: told(STORY.her),
  him: told(STORY.him),
  child: told(STORY.child),
  keeper: told(STORY.keeper),
};
/** Every walk of theirs, in its order. */
export const walksOf = (name: Who): readonly Walk[] => movesOf(STORY[name]).walks;
