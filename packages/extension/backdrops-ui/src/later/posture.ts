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
import { DOWN, REACH, type Someone, type Tread } from "./clock";

/** They are drawn a little larger than life: it is them one looks for. */
export const LARGE = 1.1;
/** As far as a head turns from its body. */
export const NECK = 1.15;
/** How big a head is, from its middle. */
export const HEAD = 0.13;

/** What sets one's body apart from the other's: how high the hips are as they stand, and from there to the neck; how much they ride and sway and lean as they walk; how wide their arms swing. */
interface Build {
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
} as const satisfies Record<string, Build>;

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
const HELD = { under: 0.255, over: 0.245 } as const;

/** A place in the plane they walk in: how far forward, and how high. */
type At = readonly [x: number, y: number];
/** The middle joint of a limb, and its end. */
export interface Limb {
  readonly bend: At;
  readonly end: At;
}

export interface Posture {
  /** Both legs (knee, ankle) and both arms (elbow, wrist), the near one first. */
  readonly legs: readonly [Limb, Limb];
  readonly arms: readonly [Limb, Limb];
  /** How far each foot is tipped onto its toes, or back on its heel, and how far each arm is drawn in. */
  readonly tips: readonly [number, number];
  readonly drawn: readonly [number, number];
  /** How far the near shoulder is ahead of the other: the hips go against them. */
  readonly shoulders: number;
  /** How far the hips are to one side, and how far all of them is ahead of an even pace. */
  readonly aside: number;
  readonly surge: number;
  readonly hips: number;
  readonly neck: number;
  readonly lean: number;
  /** Where the middle of the head is, which way it is turned from the body, and how far it is bent. */
  readonly head: { readonly at: At; readonly turn: number; readonly bent: number };
  /** Where the middle of what they carry is. */
  readonly held: readonly [x: number, y: number, z: number];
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
  }: {
    readonly hips: number;
    /** Half a leg. */
    readonly long: number;
    readonly surge: number;
    readonly sit: number;
    /** Where the foot is as they sit. */
    readonly seat: number;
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
  return { leg: { bend: [ax / 2 - ay * bent, hips + ay / 2 + ax * bent], end }, tip };
}

/** Everything about the trunk that the limbs hang from. */
interface Trunk {
  readonly walk: number;
  readonly sit: number;
  readonly lean: number;
  readonly hips: number;
  readonly neck: number;
  readonly shoulders: number;
}

/** An arm: how far it swings, how far the elbow lags behind that, how free it is to, and whether its hand is in a pocket. */
function armOf(
  { folds, pockets }: Build,
  { walk, sit, lean, hips, neck, shoulders }: Trunk,
  {
    near,
    swing,
    bends,
    free,
  }: {
    readonly near: boolean;
    readonly swing: number;
    readonly bends: number;
    readonly free: number;
  },
): Limb {
  const shoulder: At = [shoulders * (near ? 0.135 : -0.135) + lean * 0.42 - 0.005, neck - 0.085];
  const folded = folds ? (1 - walk) * free : 0;
  const swings = swing * (free * 0.85 + 0.15);
  const loosely = swings - walk * 0.05 + 0.04 + lean * 0.6;
  const kept = near && pockets;
  const upper = kept ? swings * 0.2 - 0.3 : loosely;
  const fore = kept ? upper + 0.84 : loosely + (bends + 0.16) * free + folded * 0.62;
  const elbow = hung(shoulder, upper, ARM[0]);
  const wrist = hung(elbow, fore, ARM[1]);
  // On their lap as they sit.
  return {
    bend: [lerp(elbow[0], lean * 0.2 - 0.01, sit), lerp(elbow[1], neck - 0.3, sit)],
    end: [lerp(wrist[0], near ? 0.29 : 0.25, sit), lerp(wrist[1], hips + 0.125, sit)],
  };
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
    stoop * 0.55 -
    sit * 0.04;
  const neck = hips + build.trunk + breath * 0.005;

  const long = (build.hips - ANKLE) / 2 + 0.0004;
  const footed = (i: 0 | 1) => {
    const tread = who.treads[i];
    const swings = build.folds ? (Math.sin(time * 0.8) * 0.5 + 0.5) * i * 0.03 : 0;
    const sized = { ...tread, stands: tread.stands / LARGE, next: tread.next / LARGE };
    return legOf(sized, { hips, long, surge, sit, seat: 0.53 - i * 0.07 + swings });
  };
  const [near, far] = [footed(0), footed(1)];

  // No two swings are quite as wide.
  const wide = (1 + Math.sin(turn * 0.37 + build.apart[0]) * 0.16) * build.swings * walk;
  const swungAt = (i: 0 | 1, late: number) => -Math.cos(turn + i * Math.PI - late) * wide;
  const shoulders = swungAt(0, 0.2) * 0.42 + idling * 0.03;
  const trunk = { walk, sit, lean, hips, neck, shoulders };
  const arms = [
    armOf(build, trunk, {
      near: true,
      swing: swungAt(0, 0.35),
      bends: (swungAt(0, 0.95) + wide) * 0.55,
      free: 1,
    }),
    armOf(build, trunk, {
      near: false,
      swing: swungAt(1, 0.35) * 0.8,
      bends: (swungAt(1, 0.95) + wide) * 0.4,
      free: 1 - holds,
    }),
  ] as const;
  const drawn = Math.max(build.folds ? stands * (1 - holds) * 0.86 : 0, sit * 0.82);
  const hand = arms[1].end;
  return {
    legs: [near.leg, far.leg],
    arms,
    tips: [near.tip, far.tip],
    drawn: [build.pockets ? Math.max(drawn, (1 - sit) * 0.3) : drawn, drawn],
    shoulders,
    aside: Math.cos(turn - UNDER) * walk * build.sways + idling * 0.011 + breath * 0.004,
    surge,
    hips,
    neck,
    lean,
    head: {
      at: [lean * 0.56 + sit * 0.02 + 0.025, neck + HEAD + 0.055 - rides * 0.3],
      turn: clamp(gaze, -NECK, NECK),
      // It is held level: what the body nods, the neck takes back.
      bent: walk * 0.05 - lean * walk * 0.35 + settling * 0.25 + sit * 0.05,
    },
    held: [
      lerp(hand[0], REACH.ahead / LARGE, lowered),
      lerp(hand[1] - HELD.under, HELD.over, lowered),
      -REACH.aside / LARGE,
    ],
  };
}
