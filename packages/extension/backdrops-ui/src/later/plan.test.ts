import { describe, expect, it } from "vitest";
import { TAU } from "../scene/math";
import {
  chime,
  facing,
  goOver,
  missOf,
  nowAt,
  RINGS,
  settle,
  STRETCH,
  waterUnder,
  type Standing,
} from "./plan";

const day = (hour: number) => ((hour % 24) + 24) % 24;
const PAGES = [true, false];

describe("nowAt", () => {
  it("keeps a page to its own half of the day", () => {
    for (let t = 0; t < STRETCH * 2; t += 1.3) {
      const noon = day(nowAt(t, false).hour);
      expect(noon).toBeGreaterThan(14.3);
      expect(noon).toBeLessThan(18.3);
      const night = day(nowAt(t, true).hour);
      expect(night).toBeGreaterThan(18);
      expect(night).toBeLessThan(22.1);
    }
  });

  it("ends a day without a cut: what stood through the great ring is what stands once it has passed", () => {
    for (const dark of PAGES) {
      const before = nowAt(STRETCH - 1e-4, dark);
      const after = nowAt(STRETCH + 1e-4, dark);
      // It is at the eye, and what is beyond it is the next day's first hour.
      expect(before.keeper.z).toBeCloseTo(0, 1);
      expect(before.hour + before.keeper.hours).toBeCloseTo(after.hour, 3);
      expect(after.keeper.z).toBeGreaterThanOrEqual(0);
    }
  });

  it("brings the great ring up the line only ever nearer", () => {
    for (const dark of PAGES) {
      let last = -Infinity;
      for (let t = STRETCH / 2; t < STRETCH; t += 0.5) {
        const { z } = nowAt(t, dark).keeper;
        expect(z).toBeGreaterThanOrEqual(last);
        last = z;
      }
    }
  });
});

const settled = (ring: Standing, seconds: number, dt: number) => {
  for (let t = 0; t < seconds; t += dt) settle(ring, dt);
  return ring;
};

describe("a ring under the hand", () => {
  const [plan] = RINGS;
  if (!plan) throw new Error("no ring stands");
  it("swings and comes back to how it stood", () => {
    const pushed = settled({ plan, turn: 0, spin: 2 }, 1, 1 / 60);
    expect(Math.abs(pushed.turn)).toBeGreaterThan(0.3);
    const rested = settled(pushed, 30, 1 / 60);
    expect(rested.turn).toBeCloseTo(0, 3);
    expect(rested.spin).toBeCloseTo(0, 3);
  });

  it("stands the same a moment after it is pressed, and goes right over", () => {
    const ring: Standing = { plan, turn: 0.2, spin: 0 };
    const before = facing(ring.turn, 0);
    goOver(ring);
    for (const [i, part] of facing(ring.turn, 0).entries())
      expect(part).toBeCloseTo(before[i] ?? NaN, 9);
    expect(ring.turn).toBeCloseTo(0.2 - TAU, 9);
    expect(settled(ring, 30, 1 / 60).turn).toBeCloseTo(0, 3);
  });

  it("is found by a line through its middle, and not by one beside it", () => {
    const eye = { x: 0.4, y: 2.7, z: 0 };
    const far = eye.z - plan.z;
    const through = (dx: number) => ({
      from: eye,
      x: (plan.x + dx - eye.x) / far,
      y: (plan.y - eye.y) / far,
    });
    const ring: Standing = { plan, turn: 0, spin: 0 };
    expect(missOf(ring, through(0))).toBeCloseTo(0, 6);
    expect(missOf(ring, through(plan.radius * 2))).toBeGreaterThan(1.5);
  });
});

describe("chime", () => {
  it("runs out from the nearest ring, and dies away", () => {
    expect(chime(0, 0.16)).toBeGreaterThan(chime(3, 0.16));
    expect(chime(3, 0.7)).toBeGreaterThan(chime(0, 0.7));
    for (const [i] of RINGS.entries()) {
      expect(chime(i, 0)).toBe(0);
      expect(chime(i, 12)).toBeLessThan(0.01);
      expect(chime(i, Infinity)).toBe(0);
    }
  });
});

describe("waterUnder", () => {
  const from = { x: 1, y: 2.75, z: 0 };
  it("is where a line down meets the water, within reach", () => {
    const at = waterUnder({ from, x: 0.5, y: -0.25 }, 110);
    expect(at).toEqual({ x: 1 + 0.5 * 11, z: -11 });
  });
  it("is nowhere for a line at the sky, or too far off", () => {
    expect(waterUnder({ from, x: 0, y: 0.1 }, 110)).toBeNull();
    expect(waterUnder({ from, x: 0, y: -0.01 }, 110)).toBeNull();
  });
});
