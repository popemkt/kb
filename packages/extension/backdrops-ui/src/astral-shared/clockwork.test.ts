import { describe, expect, it } from "vitest";
import { TAU } from "../scene/math";
import { STEP, STEP_SECONDS, TICK_PERIOD, meshed, tickEase, trainClock } from "./clockwork";

/** A train run from `start` to `until` in frames of `dt`: where a wheel on every `every`th tick stands. */
function run(start: number, dt: number, until: number, every = 1) {
  const clock = trainClock(TICK_PERIOD, start);
  for (let t = start; t <= until; t += dt) clock.advance(t);
  clock.advance(until);
  return clock.position(every);
}

/** Where on its tooth pitch a wheel turned to `spin` stands at `angle` (0–1). */
const phaseAt = (spin: number, teeth: number, angle: number) =>
  ((((angle - spin) / (TAU / teeth)) % 1) + 1) % 1;

describe("tickEase", () => {
  it("starts at rest, overshoots, recoils short of the notch, and settles on it", () => {
    expect(tickEase(0)).toBe(0);
    expect(tickEase(1)).toBe(1);
    expect(tickEase(2)).toBe(1);
    const samples = Array.from({ length: 101 }, (_, i) => tickEase(i / 100));
    expect(Math.max(...samples)).toBeGreaterThan(1);
    expect(Math.max(...samples)).toBeLessThan(1.1);
    expect(Math.min(...samples.slice(60))).toBeLessThan(1);
    // Continuous: no sample jumps by more than a tenth of a step.
    for (let i = 1; i < samples.length; i++) {
      expect(Math.abs((samples[i] ?? 0) - (samples[i - 1] ?? 0))).toBeLessThan(0.1);
    }
  });
});

describe("trainClock", () => {
  it("stands where it would whatever the frame rate", () => {
    for (const until of [7.1, 10.15, 31.3]) {
      const at60 = run(0.5, 1 / 60, until);
      expect(run(0.5, 1 / 144, until)).toBeCloseTo(at60, 6);
      expect(run(0.5, 1 / 24, until)).toBeCloseTo(at60, 6);
      expect(run(0.5, 0.9, until)).toBeCloseTo(at60, 6);
    }
  });

  it("ticks once a period, and a wheel on every fourth tick jumps a quarter as often", () => {
    const settled = 40 * TICK_PERIOD + STEP_SECONDS + 0.01;
    expect(run(0, 0.1, settled)).toBe(40);
    expect(run(0, 0.1, settled, 4)).toBe(10);
  });

  it("an event advances one notch at once, eased, and it settles within the step", () => {
    const clock = trainClock(TICK_PERIOD, 0.5);
    clock.advance(1);
    const before = clock.position(1);
    clock.notch();
    clock.advance(1 + STEP_SECONDS / 4);
    expect(clock.position(1)).toBeGreaterThan(before);
    clock.advance(1 + STEP_SECONDS + 0.01);
    expect(clock.position(1)).toBe(before + 1);
    expect(clock.ticks()).toBe(1);
  });

  it("never goes back", () => {
    const clock = trainClock(TICK_PERIOD, 0);
    clock.advance(9);
    const at = clock.position(1);
    clock.advance(3);
    expect(clock.position(1)).toBe(at);
  });
});

describe("meshed", () => {
  it("touches pitch circles, and turns opposite by the teeth", () => {
    const a = { at: [0.2, -0.1, 0.3] as const, radius: 1, teeth: 60, spin: 0.4 };
    const b = meshed(a, 0.5, { radius: 0.4, teeth: 24 }, 1.1);
    expect(Math.hypot(b.at[0] - a.at[0], b.at[1] - a.at[1])).toBeCloseTo(1.4, 9);
    expect(b.at[2]).toBe(0.3);
    expect(b.ratio).toBeCloseTo((-0.5 * 60) / 24, 9);
  });

  it("keeps the teeth meshed as both turn: the same tooth phase at the contact, step after step", () => {
    const a = { at: [0, 0, 0] as const, radius: 1, teeth: 60, spin: 0.25 };
    const b = meshed(a, 1, { radius: 0.5, teeth: 30 }, 0.7);
    for (const turned of [0, 1, 7, 13]) {
      const aSpin = a.spin + turned * STEP;
      const bSpin = b.spin + turned * b.ratio * STEP;
      // A tooth's centre is half a pitch in, a gap's is at 0: a's tooth faces b's gap, so they sum to half a tooth.
      const sum = phaseAt(aSpin, 60, 0.7) + phaseAt(bSpin, 30, 0.7 + Math.PI);
      expect((((sum - 0.5) % 1) + 1.5) % 1).toBeCloseTo(0.5, 6);
    }
  });
});
