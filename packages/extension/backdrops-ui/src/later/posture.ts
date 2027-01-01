/**
 * How someone holds themselves, as people do who walk, stand, stoop and sit:
 * where each joint is, from what they are doing (`Someone`). All of it is in
 * their own metres: they face +x, +y is up and their feet are on y = 0.
 *
 * A foot comes down on its heel, lies flat, rolls off over its ball, and is
 * drawn up behind before it swings past the other; the knees go where hip and
 * ankle put them. The body is highest over a straight leg and lowest between
 * two, leans to the one that bears it, and is fastest as it falls from one to
 * the other. Hips and shoulders turn against each other, and the arms hang
 * from those: each goes with the other side's leg, a little late, its elbow
 * later still.
 */
import { clamp, clamp01, lerp, smoothstep, TAU } from "../scene/math";
import { CASE, DOWN, REACH, type Act, type Someone, type Tread, type Who } from "./clock";

/** As far as a head turns from its body. */
export const NECK = 1.15;
/** What sets one's body apart from another's: how large they are, for they are drawn a little larger than life, as it is them one looks for, and how large a head they have on that; how high the hips are as they stand, and from there to the neck; how much they ride and sway and lean as they walk; how wide their arms swing. */
export interface Build {
  readonly size: number;
  readonly face: number;
  readonly hips: number;
  readonly trunk: number;
  readonly rides: number;
  readonly sways: number;
  readonly leans: number;
  readonly swings: number;
  /** Whether they stand with their hands together before them, and whether they walk with one in a pocket. */
  readonly folds: boolean;
  readonly pockets: boolean;
  /** What their breath and their small movements are out of step by, and how fast they go. */
  readonly apart: readonly [by: number, pace: number];
}
export const BUILD = {
  her: {
    size: 1.1,
    face: 1,
    hips: 0.86,
    trunk: 0.5,
    rides: 0.016,
    sways: 0.026,
    leans: 0.045,
    swings: 0.27,
    folds: true,
    pockets: false,
    apart: [0, 1],
  },
  him: {
    size: 1.1,
    face: 1,
    hips: 0.93,
    trunk: 0.52,
    rides: 0.021,
    sways: 0.019,
    leans: 0.065,
    swings: 0.33,
    folds: false,
    pockets: true,
    apart: [41.7, 0.87],
  },
  child: {
    size: 0.78,
    face: 1.3,
    hips: 0.86,
    trunk: 0.5,
    rides: 0.03,
    sways: 0.03,
    leans: 0.075,
    swings: 0.42,
    folds: false,
    pockets: false,
    apart: [17.3, 1.35],
  },
  keeper: {
    size: 1.12,
    face: 1,
    hips: 0.93,
    trunk: 0.52,
    rides: 0.014,
    sways: 0.03,
    leans: 0.03,
    swings: 0.22,
    folds: false,
    pockets: false,
    apart: [83.1, 0.8],
  },
} as const satisfies Record<Who, Build>;

/** What somebody does with their hands: how far forward of hanging the near arm is, over the elbow and under it, and the far one if it has part in it (radians); how far the hand goes out to the side; how it beats, so far to the side and so far up and down, at so many radians a second; and how they lean to it and bend their head. */
interface Doing {
  readonly near: readonly [upper: number, fore: number];
  readonly far?: readonly [upper: number, fore: number];
  readonly out?: number;
  readonly beat?: readonly [aside: number, up: number, often: number];
  readonly lean?: number;
  readonly bent?: number;
}
const DOING: Readonly<Record<Act, Doing>> = {
  wave: { near: [2.35, 2.95], out: 0.06, beat: [0.13, 0.03, 8.5], bent: -0.06 },
  point: { near: [1.6, 1.68], beat: [0.01, 0.03, 1.9], bent: -0.12 },
  reach: { near: [1.15, 1.75], out: -0.05, beat: [0.02, 0.05, 4.2], lean: 0.07, bent: 0.04 },
  pet: { near: [0.75, 1.15], out: -0.04, beat: [0.06, 0.02, 3.1], lean: 0.42, bent: 0.2 },
  // Both arms laid on the rail.
  lean: { near: [0.72, 1.5], far: [0.72, 1.5], out: -0.07, lean: 0.2, bent: 0.02 },
};

/** How tall somebody is, in metres. */
export const tallOf = ({ size, hips, trunk, face }: Build): number =>
  (hips + trunk + 0.055 + 0.27 * face) * size;

/** How high the hips are as they sit. */
const SEATED = 0.47;
/** An ankle over the ground, with its foot flat on it, and how far ahead of it the ball of the foot is. */
const ANKLE = 0.075;
const BALL = 0.11;
/** How steeply a foot stands on its toes as it leaves the ground, and on its heel as it comes to it. */
const TOES = 0.95;
const HEEL = 0.32;
/** An arm, above the elbow and below. */
const ARM = [0.245, 0.225] as const;
/** When in a stride both feet are down, and when the near leg stands straight under them. */
const BOTH = 0.06 * TAU;
const UNDER = 0.31 * TAU;
/** Of what is carried, how far its middle is under the hand, and over the ground as it stands there. */
const HELD = { under: 0.285, over: 0.196 } as const;

/** How far to the side of them their joints are, as they stand. */
const ASIDE = {
  hip: 0.06,
  knee: 0.062,
  ankle: 0.05,
  shoulder: 0.135,
  elbow: 0.178,
  wrist: 0.158,
} as const;
/** How far under the neck the shoulders are. */
const SHOULDER = 0.085;

/** A place in the plane they walk in: how far forward, and how high. */
type At = readonly [x: number, y: number];
/** A place in their own measure, the near side last. */
export type Place = readonly [x: number, y: number, z: number];
/** Where a limb hangs from, its middle joint, and its end. */
export interface Limb {
  readonly root: Place;
  readonly bend: Place;
  readonly end: Place;
}

export interface Posture {
  /** Both legs (knee, ankle) and both arms (elbow, wrist), the near one first. */
  readonly legs: readonly [Limb, Limb];
  readonly arms: readonly [Limb, Limb];
  /** How far each foot is tipped onto its toes, or back on its heel. */
  readonly tips: readonly [number, number];
  /** How far the near shoulder is ahead of the other: the hips go against them. */
  readonly shoulders: number;
  /** How far the hips are to one side, and how far all of them is ahead of an even pace. */
  readonly aside: number;
  readonly surge: number;
  readonly hips: number;
  /** How far they lean from the hips. */
  readonly lean: number;
  /** Where the head sits on the neck, which way it is turned from the body, and how far it is bent. */
  readonly head: { readonly at: Place; readonly turn: number; readonly bent: number };
  /** How far they sit. */
  readonly sit: number;
  /** Where the middle of what they have with them is, in their hand or where they put it down, and how it is turned from them. */
  readonly held: { readonly at: Place; readonly turn: number };
}

/** Where that is as she stoops to put it down, and where everybody's was moulded. */
const SET_DOWN: Place = [REACH.ahead / BUILD.her.size, HELD.over, -REACH.aside / BUILD.her.size];

/** The same of either side, the near one first. */
const eitherSide = (limb: (s: 1 | -1) => Limb) => [limb(1), limb(-1)] as const;

/** Somebody as they were moulded: upright, their arms hanging. All they ever do is turned from here. */
export function standing(build: Build): Posture {
  const neck = build.hips + build.trunk;
  return {
    legs: eitherSide((s) => ({
      root: [0, build.hips, ASIDE.hip * s],
      bend: [0, (build.hips + ANKLE) / 2, ASIDE.knee * s],
      end: [0, ANKLE, ASIDE.ankle * s],
    })),
    arms: eitherSide((s) => ({
      root: [-0.005, neck - SHOULDER, ASIDE.shoulder * s],
      bend: [-0.005, neck - SHOULDER - ARM[0], ASIDE.elbow * s],
      end: [-0.005, neck - SHOULDER - ARM[0] - ARM[1], ASIDE.wrist * s],
    })),
    tips: [0, 0],
    shoulders: 0,
    aside: 0,
    surge: 0,
    hips: build.hips,
    lean: 0,
    head: { at: [0.025, neck + 0.055, 0], turn: 0, bent: 0 },
    sit: 0,
    held: { at: SET_DOWN, turn: 0 },
  };
}

const hung = ([x, y]: At, angle: number, by: number): At => [
  x + Math.sin(angle) * by,
  y - Math.cos(angle) * by,
];

/** How a foot is tipped, where that puts the ankle, and where the knee goes for it. */
function legOf(
  { stands, next, through, lifted }: Tread,
  {
    hips,
    long,
    surge,
    sit,
    seat,
    side,
    aside,
  }: {
    readonly hips: number;
    /** Half a leg. */
    readonly long: number;
    readonly surge: number;
    readonly sit: number;
    /** Where the foot is as they sit. */
    readonly seat: number;
    /** Which side of them it is on, and how far to one side the hips are. */
    readonly side: 1 | -1;
    readonly aside: number;
  },
): { readonly leg: Limb; readonly tip: number } {
  const swung = clamp01((through - DOWN) / (1 - DOWN));
  /** How much of a step it is about to take, and how much of one brings it where it comes down. */
  const off = clamp01((next - stands) / 0.8);
  const struck = (at: number) => clamp01(at / 0.22) * -HEEL;
  const rolls = clamp01((through - 0.3) / (DOWN - 0.3)) ** 2.1 * TOES;
  const tip =
    lerp(rolls * off, struck(next), smoothstep(0, 0.82, swung)) +
    (through <= DOWN ? struck(stands) * smoothstep(0.1, 0, through) : 0) +
    lifted * 0.3;
  // What tipping it over its ball, or back on its heel, does to the ankle.
  const over = Math.max(tip, 0);
  const [cs, sn] = [Math.cos(over), Math.sin(over)];
  const drawnUp = Math.sin(swung ** 0.7 * Math.PI) * (1 - 0.6 * swung) * 0.1;
  const x = lerp(stands, next, smoothstep(0, 1, swung)) + BALL - cs * BALL + sn * ANKLE - surge;
  const y =
    sn * BALL + cs * ANKLE + Math.max(-tip, 0) * 0.05 + drawnUp * off + clamp01(lifted) * 0.04;
  const end: At = [lerp(x, seat, sit), lerp(y, ANKLE, sit)];
  const [ax, ay] = [end[0], end[1] - hips];
  const far = Math.max(Math.hypot(ax, ay), 0.05);
  const bent = Math.sqrt(Math.max(long ** 2 - (far / 2) ** 2, 0)) / far;
  return {
    leg: {
      root: [0, hips, aside + ASIDE.hip * side],
      bend: [ax / 2 - ay * bent, hips + ay / 2 + ax * bent, aside / 2 + ASIDE.knee * side],
      end: [...end, ASIDE.ankle * side],
    },
    tip,
  };
}

/** Everything about the trunk that the limbs hang from. */
interface Trunk {
  readonly walk: number;
  readonly sit: number;
  readonly lean: number;
  readonly hips: number;
  readonly long: number;
  readonly shoulders: number;
  readonly aside: number;
}

/** So far up a trunk that leans from the hips. */
const upTrunk = ({ hips, lean }: Pick<Trunk, "hips" | "lean">, by: number): At => [
  Math.sin(lean) * by,
  hips + Math.cos(lean) * by,
];

/** What an arm is busy with, and how much: where its two lengths point, and how far out the hand is. */
interface Busy {
  readonly much: number;
  readonly upper: number;
  readonly fore: number;
  readonly out: number;
}

/** What one of them has an arm do at a time: nothing of the far one if that holds something, or has no part in it. */
function busy({ act }: Someone, near: boolean, holds: number, time: number): Busy {
  const { near: mine, far, out = 0, beat: [aside, up, often] = [0, 0, 0] } = DOING[act.name];
  const [upper, fore] = near ? mine : (far ?? [0, 0]);
  return {
    much: act.much * (near ? 1 : far ? 1 - holds : 0),
    upper,
    fore: fore + Math.sin(time * often * 0.5) * up,
    out: out + Math.sin(time * often) * aside,
  };
}

/** An arm: how far it swings, how far the elbow lags behind that, how free it is to, how far it is drawn in, whether its hand is in a pocket, and what it is doing instead. */
function armOf(
  { folds, pockets }: Build,
  trunk: Trunk,
  {
    near,
    swing,
    bends,
    free,
    drawn,
    doing,
  }: {
    readonly near: boolean;
    readonly swing: number;
    readonly bends: number;
    readonly free: number;
    readonly drawn: number;
    readonly doing: Busy;
  },
): Limb {
  const { walk, lean, hips, aside } = trunk;
  const sit = trunk.sit * (1 - doing.much);
  const side = near ? 1 : -1;
  const [x, y] = upTrunk(trunk, trunk.long - SHOULDER);
  const shoulder: At = [x + trunk.shoulders * ASIDE.shoulder * side - 0.005, y];
  const folded = folds ? (1 - walk) * free : 0;
  const swings = swing * (free * 0.85 + 0.15);
  const loosely = swings - walk * 0.05 + 0.04 + lean * 0.6;
  const kept = near && pockets;
  const easy = kept ? swings * 0.2 - 0.3 : loosely;
  const upper = lerp(easy, doing.upper, doing.much);
  const fore = lerp(
    kept ? easy + 0.84 : loosely + (bends + 0.16) * free + folded * 0.62,
    doing.fore,
    doing.much,
  );
  const elbow = hung(shoulder, upper, ARM[0]);
  const wrist = hung(elbow, fore, ARM[1]);
  // On their lap as they sit.
  return {
    root: [...shoulder, aside + ASIDE.shoulder * side],
    bend: [
      lerp(elbow[0], lean * 0.2 - 0.01, sit),
      lerp(elbow[1], hips + trunk.long - 0.3, sit),
      aside + (ASIDE.elbow - 0.015 * drawn) * side,
    ],
    end: [
      lerp(wrist[0], near ? 0.29 : 0.25, sit),
      lerp(wrist[1], hips + 0.125, sit),
      aside + (ASIDE.wrist - 0.128 * drawn + doing.out * doing.much) * side,
    ],
  };
}

/** Where what somebody left standing is from where they are now, and how it is turned from how they are. */
function leftBy({ place, way }: Someone, surge: number, size: number): Posture["held"] {
  const [dx, dz] = [(CASE.at[0] - place[0]) / size, (CASE.at[1] - place[1]) / size];
  const [cs, sn] = [Math.cos(way), Math.sin(way)];
  return { at: [dx * cs + dz * sn - surge, HELD.over, dz * cs - dx * sn], turn: CASE.way - way };
}

/** How `who`, of this build, holds themselves, `gaze` their head's turn from their body, at a time in seconds. */
export function posture(build: Build, who: Someone, gaze: number, seconds: number): Posture {
  const { turn, walk, sit } = who;
  const time = seconds * build.apart[1] + build.apart[0];
  const stands = 1 - walk;
  const { stoop, lowered } = who.load;
  /** How much the far arm has to do with what they carry. */
  const holds = Math.max(who.load.held ? 1 : 0, stoop);
  const settling = sit * (1 - sit) * 4;
  const breath = Math.sin(time * 1.7) * 0.5;
  /** One who stands shifts from leg to leg. */
  const idling = (Math.sin(time * 0.37) + Math.sin(time * 0.83) * 0.4) * stands;
  const surge = Math.sin((turn - BOTH) * 2) * walk * 0.014;
  const rides = Math.cos((turn - UNDER) * 2) * build.rides * walk;
  const hips = lerp(build.hips + rides - 0.036 * walk, SEATED, sit) - stoop * 0.24;
  const lean =
    settling * 0.42 +
    (Math.cos((turn - BOTH) * 2) * 0.016 + build.leans) * walk +
    stoop * 0.55 +
    (DOING[who.act.name].lean ?? 0) * who.act.much -
    sit * 0.04;
  const tall = build.trunk + breath * 0.005;
  const aside = Math.cos(turn - UNDER) * walk * build.sways + idling * 0.011 + breath * 0.004;

  const long = (build.hips - ANKLE) / 2 + 0.0004;
  const footed = (i: 0 | 1) => {
    const tread = who.treads[i];
    const swings = build.folds ? (Math.sin(time * 0.8) * 0.5 + 0.5) * i * 0.03 : 0;
    const sized = { ...tread, stands: tread.stands / build.size, next: tread.next / build.size };
    const seat = 0.53 - i * 0.07 + swings;
    return legOf(sized, { hips, long, surge, sit, seat, side: i === 0 ? 1 : -1, aside });
  };
  const [near, far] = [footed(0), footed(1)];

  // No two swings are quite as wide.
  const wide = (1 + Math.sin(turn * 0.37 + build.apart[0]) * 0.16) * build.swings * walk;
  const swungAt = (i: 0 | 1, late: number) => -Math.cos(turn + i * Math.PI - late) * wide;
  const shoulders = swungAt(0, 0.2) * 0.42 + idling * 0.03;
  const trunk = { walk, sit, lean, hips, long: tall, shoulders, aside };
  const drawn = Math.max(build.folds ? stands * (1 - holds) * 0.86 : 0, sit * 0.82);
  const far_ = busy(who, false, holds, seconds);
  const arms = [
    armOf(build, trunk, {
      near: true,
      swing: swungAt(0, 0.35),
      bends: (swungAt(0, 0.95) + wide) * 0.55,
      free: 1,
      drawn: (build.pockets ? Math.max(drawn, (1 - sit) * 0.3) : drawn) * (1 - who.act.much),
      doing: busy(who, true, holds, seconds),
    }),
    armOf(build, trunk, {
      near: false,
      swing: swungAt(1, 0.35) * 0.8,
      bends: (swungAt(1, 0.95) + wide) * 0.4,
      free: 1 - holds,
      drawn: drawn * (1 - far_.much),
      doing: far_,
    }),
  ] as const;
  const hand = arms[1].end;
  const [x, y] = upTrunk(trunk, tall);
  return {
    legs: [near.leg, far.leg],
    arms,
    tips: [near.tip, far.tip],
    shoulders,
    aside,
    surge,
    hips,
    lean,
    sit,
    head: {
      at: [x + sit * 0.02 + 0.025, y + 0.055 - rides * 0.3, aside],
      turn: clamp(gaze, -NECK, NECK),
      // It is held level: what the body nods, the neck takes back.
      bent:
        walk * 0.05 -
        lean * walk * 0.35 +
        settling * 0.25 +
        sit * 0.05 +
        (DOING[who.act.name].bent ?? 0) * who.act.much,
    },
    held: who.load.left
      ? leftBy(who, surge, build.size)
      : {
          at: [
            lerp(hand[0], SET_DOWN[0], lowered),
            lerp(hand[1] - HELD.under, SET_DOWN[1], lowered),
            SET_DOWN[2],
          ],
          turn: 0,
        },
  };
}
