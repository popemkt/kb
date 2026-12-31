import { Matrix4 } from "three/webgpu";
import { describe, expect, it, vi } from "vitest";
import { TAU } from "../scene/math";
import { variation } from "../scene/seed";
import type { Bearing, Grip } from "./schematic.ts";
import { compose } from "./compositions";
import { handling } from "./handling";

const rim: Grip = { radius: 0.3, on: "rim" };
const free = { kind: "coast", drag: 1.4, gain: 1, kick: 0.92 } as const;
const right = { x: 0.3, y: 0 };
const step = 1 / 60;

/** A hand on one part: `bearing` about `frame`'s z, caught at `grip`; its turn, read as the scene reads it. */
function one(bearing: Bearing, grip: Grip = rim, frame = new Matrix4()) {
  const hand = handling();
  const held = hand.hold(bearing, frame);
  hand.grasp(grip, frame, held);
  const angle = () => held.turning?.angle ?? 0;
  const velocity = () => held.turning?.velocity ?? 0;
  return { hand, angle, velocity };
}

describe("Handling Astral schematic’s moving parts", () => {
  it("brings the next sign round on a tap, the sun's place a twelfth of its year on", () => {
    const chart = compose("planisphere", variation(7)).parts.find(({ bearing }) => bearing);
    if (chart?.bearing?.kind !== "coast" || !chart.grip) throw new Error("missing chart");
    const { bearing, grip } = chart;
    const { hand } = one(bearing, grip);
    for (let taps = 1; taps <= 3; taps++) {
      hand.advance(9, null, { x: 0.1, y: 0.1 }, 0, vi.fn());
      expect(hand.shaft() * (bearing.ratio ?? 1)).toBeCloseTo((-TAU / 12) * taps, 5);
    }
  });

  it("turns one shaft from any part geared to it, each by its own ratio", () => {
    const hand = handling();
    const [slow, quick] = [0.5, 2].map((ratio, i) => {
      const held = hand.hold({ ...free, ratio }, new Matrix4());
      hand.grasp({ radius: 0.2 + 0.2 * i, on: "rim" }, new Matrix4(), held);
      return held;
    });
    expect(slow?.turning).toBe(quick?.turning);
    hand.advance(9, null, { x: 0.2, y: 0 }, 0, vi.fn());
    expect(hand.shaft() * 0.5).toBeCloseTo(free.kick, 4);
    const before = hand.shaft();
    hand.advance(9, null, { x: 0.4, y: 0 }, 0, vi.fn());
    expect((hand.shaft() - before) * 2).toBeCloseTo(free.kick, 4);
  });

  it("catches the near part first at a crossing, whatever the order of the parts", () => {
    for (const sign of [-1, 1]) {
      const hand = handling();
      const [a, b] = [sign, -sign].map((z) => {
        const frame = new Matrix4().makeTranslation(0, 0, z);
        const held = hand.hold(free, frame);
        hand.grasp(rim, frame, held);
        return held.turning;
      });
      hand.advance(step, null, right, 0, vi.fn());
      expect(sign > 0 ? a?.angle : b?.angle).toBeGreaterThan(0);
      expect(sign > 0 ? b?.angle : a?.angle).toBe(0);
    }
  });

  it("turns a ball with the stroke from anywhere on its near side, and leaves what is past it alone", () => {
    for (const direction of [-1, 1]) {
      for (const at of [-0.12, 0, 0.12]) {
        // Its axis up the page.
        const upright = new Matrix4().makeRotationX(-Math.PI / 2);
        const { hand, velocity } = one(free, { radius: 0.3, on: "ball" }, upright);
        hand.advance(step, { x: 0, y: at }, null, 0, vi.fn());
        hand.advance(step, { x: 0.035 * direction, y: at }, null, 0, vi.fn());
        expect(Math.sign(velocity())).toBe(direction);
      }
    }
    const { hand, velocity } = one(free, { radius: 0.3, on: "ball" });
    hand.advance(step, null, { x: 0.31, y: 0 }, 0, vi.fn());
    expect(velocity()).toBe(0);
  });

  it("coasts by elapsed time, including when the pointer leaves", () => {
    const coast = (hz: number) => {
      const { hand, angle } = one(free);
      const notch = vi.fn();
      hand.advance(1 / hz, null, right, 0, notch);
      const initial = angle();
      for (let i = 1; i < hz * 2; i++) hand.advance(1 / hz, null, null, 0, notch);
      expect(angle()).toBeGreaterThan(initial);
      expect(angle()).toBeLessThan(free.kick);
      expect(notch).not.toHaveBeenCalled();
      return angle();
    };
    expect(coast(30)).toBeCloseTo(coast(120), 9);
  });

  it("gives in a cradle no further than it may, and settles back where it lay", () => {
    const { hand, angle } = one({ kind: "cradle", rate: 1.5, limit: 0.4, gain: 1, kick: 9 });
    let furthest = 0;
    hand.advance(step, null, right, 0, vi.fn());
    for (let i = 0; i < 600; i++) {
      hand.advance(step, null, null, 0, vi.fn());
      furthest = Math.max(furthest, angle());
    }
    expect(furthest).toBeCloseTo(0.4, 5);
    expect(angle()).toBeCloseTo(0, 3);
  });

  it("stores work in the spring and pays it out in distinct ticks", () => {
    const { hand } = one({ kind: "wind" });
    const notch = vi.fn();
    hand.advance(step, null, right, 0, notch);
    expect(notch).not.toHaveBeenCalled();
    for (let i = 0; i < 30; i++) hand.advance(step, null, null, 0, notch);
    expect(notch).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 240; i++) hand.advance(step, null, null, 0, notch);
    expect(notch).toHaveBeenCalledTimes(4);
  });

  it("ignores distant taps, re-entry, resize jumps, held frames and typing", () => {
    const { hand, angle, velocity } = one(free);
    const notch = vi.fn();
    expect(hand.advance(step, right, { x: 0.5, y: 0 }, 0, notch)).toBe(false);
    hand.advance(step, null, null, 0, notch);
    hand.advance(step, { x: 0.3, y: 0.04 }, null, 0, notch);
    hand.lift();
    hand.advance(step, right, null, 0, notch);
    hand.advance(step, { x: 0.3, y: 0.04 }, right, 1, notch);
    hand.advance(0, right, right, 0, notch);
    hand.advance(step, right, null, 0, notch);
    expect(angle()).toBe(0);
    expect(velocity()).toBe(0);
  });
});
