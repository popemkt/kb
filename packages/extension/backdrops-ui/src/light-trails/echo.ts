/**
 * What the owner's writes left behind them: a write's light runs out from
 * the head's text, so what is at a place is what the page did as long ago as
 * that light takes to get there (`Reactions.impulse`, kept as a history).
 * So writes merge as the impulse merges them, typing is a low steady
 * shimmer, and nothing is ever started again. The rays, the motes and the
 * veils each carry it at a pace of their own.
 */
import { clamp } from "../scene/math";

/** Where a write's light starts out, about where the head's text ends (hero units). */
export const SOURCE = -1.15;
/** The history: how finely (s) and how much of it is kept. */
const TICK = 1 / 60;
export const TICKS = 480;

export function writeEcho() {
  /** The newest first. */
  const state = new Float32Array(TICKS);
  let ticked = 0;
  return {
    state,
    /** How many of its entries ago `ago` seconds is, `since` the newest was kept. */
    since: () => ticked / TICK,
    advance: (dt: number, impulse: number) => {
      ticked += dt;
      while (ticked >= TICK) {
        ticked -= TICK;
        state.copyWithin(1, 0);
        state[0] = impulse;
      }
    },
    /** What is passing a place `x` when the light runs at `pace`. */
    at: (x: number, pace: number): number => {
      const back = clamp((Math.abs(x - SOURCE) / pace + ticked) / TICK, 0, TICKS - 2);
      const whole = Math.floor(back);
      const newer = state[whole] ?? 0;
      return newer + ((state[whole + 1] ?? 0) - newer) * (back - whole);
    },
  };
}
export const PER_SECOND = 1 / TICK;
