/**
 * The arithmetic of an Astral instrument's works, whatever draws it: a
 * train that ticks in eased steps, wheels that mesh, and places on a plate.
 * Nothing here touches three.
 */
import { TAU } from "../scene/math";

export type Vec3 = readonly [number, number, number];

/** The place `angle` round a circle of radius `r`, at height `z`. */
export const polar = (r: number, angle: number, z = 0): Vec3 => [
  r * Math.cos(angle),
  r * Math.sin(angle),
  z,
];

/** One step of a tick: a sixtieth of a turn, as a seconds wheel. */
export const STEP = TAU / 60;

/** How often the instrument ticks (s), and how long a step takes. Calm: a slow escapement. */
export const TICK_PERIOD = 2;
export const STEP_SECONDS = 0.34;

/** How far a step overshoots before the escapement's recoil settles it (a share of a step). */
const OVERSHOOT = 0.06;

/**
 * A step's shape over `u` (0–1): a quick advance a little past the notch,
 * a recoil just short of it, then the rest. 0 at 0, 1 from 1 on.
 */
export function tickEase(u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  if (u < 0.5) {
    const k = u / 0.5;
    return (1 + OVERSHOOT) * (1 - (1 - k) ** 3);
  }
  const s = (u - 0.5) / 0.5;
  return 1 + OVERSHOOT * Math.cos(TAU * 0.75 * s) * (1 - s) ** 2;
}

/**
 * A train's position, in ticks: it ticks every `period` seconds from its
 * start, and an event adds one more at once (`notch`). Steps under way are
 * eased (`tickEase`); one begun while another is under way runs over it.
 */
export interface TrainClock {
  /** Advance to `time` (seconds; only ever forward). */
  readonly advance: (time: number) => void;
  /** One more tick, now. */
  readonly notch: () => void;
  /** Where a wheel that moves on every `every`th tick stands: whole ticks and the eased step. */
  readonly position: (every: number) => number;
  /** How many ticks have begun. */
  readonly ticks: () => number;
}

interface Begun {
  readonly index: number;
  readonly at: number;
}

export function trainClock(period: number, start: number): TrainClock {
  let now = start;
  let scheduled = Math.floor(start / period);
  let begun = scheduled;
  let underway: Begun[] = [];
  const begin = (at: number) => {
    underway.push({ index: begun, at });
    begun += 1;
  };
  return {
    advance: (time) => {
      if (time < now) return;
      now = time;
      while ((scheduled + 1) * period <= now) {
        scheduled += 1;
        begin(scheduled * period);
      }
      underway = underway.filter((tick) => now - tick.at < STEP_SECONDS);
    },
    notch: () => begin(now),
    position: (every) => {
      const k = Math.max(1, Math.round(every));
      // Steps a wheel has finished: of the ticks done, every kth.
      const done = begun - underway.length;
      let at = Math.floor(done / k);
      for (const tick of underway) {
        if ((tick.index + 1) % k === 0) at += tickEase((now - tick.at) / STEP_SECONDS);
      }
      return at;
    },
    ticks: () => begun,
  };
}

/**
 * Wheel `b` meshing with wheel `a`: where its centre stands (`angle` from
 * a's, both pitch circles touching), its turn at rest so its teeth fall
 * in a's gaps, and its ratio, opposite a's by their teeth.
 */
export function meshed(
  a: { readonly at: Vec3; readonly radius: number; readonly teeth: number; readonly spin: number },
  aRatio: number,
  b: { readonly radius: number; readonly teeth: number },
  angle: number,
): { readonly at: Vec3; readonly spin: number; readonly ratio: number } {
  const d = a.radius + b.radius;
  const at: Vec3 = [a.at[0] + d * Math.cos(angle), a.at[1] + d * Math.sin(angle), a.at[2]];
  // a's tooth phase where they touch (0 at a tooth's centre), and b's the mirror of it.
  const pitchA = TAU / a.teeth;
  const pitchB = TAU / b.teeth;
  const phase = ((((angle - a.spin) / pitchA - 0.5) % 1) + 1) % 1;
  const want = (((0.5 - phase) % 1) + 1) % 1;
  const spin = angle + Math.PI - (want + 0.5) * pitchB;
  return { at, spin, ratio: (-aRatio * a.teeth) / b.teeth };
}
