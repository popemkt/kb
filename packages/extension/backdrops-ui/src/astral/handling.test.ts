import { Matrix4 } from "three/webgpu";
import { describe, expect, it, vi } from "vitest";
import { TAU } from "../scene/math";
import { variation } from "../scene/seed";
import { compose } from "./compositions";
import { handling } from "./handling";

const rim = { kind: "free", radius: 0.3, drag: 1.4, gain: 1, kick: 0.92 } as const;
const right = { x: rim.radius, y: 0 };
const step = 1 / 60;

describe("Handling Astral’s moving parts", () => {
  it("opens on an indexed figure and advances one sector per tap, including the pinion’s turn", () => {
    for (const seed of [1, 2, 4, 7, 9, 41]) {
      const chart = compose("planisphere", variation(seed));
      const plate = chart.parts.find((part) => part.grip?.kind === "chart");
      const window = chart.parts.find(
        (part) => part.shape.kind === "wheel" && part.shape.boreAt !== undefined,
      );
      if (plate?.grip?.kind !== "chart" || window?.shape.kind !== "wheel" || !window.shape.boreAt)
        throw new Error("missing chart");
      const [x, y] = window.shape.boreAt;
      const hand = handling();
      const wheel = hand.attach(plate.grip, new Matrix4());
      const sectors = plate.children?.filter((c) => c.shape.kind === "group") ?? [];
      expect(sectors).toHaveLength(6);
      for (let i = 0; i < sectors.length; i++) {
        const angle = (plate.spin ?? 0) + wheel.angle;
        const distances = sectors.map(({ at: [u, v] }) =>
          Math.hypot(
            u * Math.cos(angle) - v * Math.sin(angle) - x,
            u * Math.sin(angle) + v * Math.cos(angle) - y,
          ),
        );
        expect(Math.min(...distances)).toBeLessThan(0.00001);
        hand.advance(4, null, { x: 0, y: 0 }, 0, vi.fn());
        expect(wheel.angle).toBeCloseTo(((i + 1) * TAU) / sectors.length, 5);
        expect(hand.input() * plate.grip.ratio).toBeCloseTo(wheel.angle);
      }
    }
  });
  it("catches the near hoop first at a crossing, independent of the order of the parts", () => {
    for (const sign of [-1, 1]) {
      const hand = handling();
      const a = hand.attach(rim, new Matrix4().makeTranslation(0, 0, sign));
      const b = hand.attach(rim, new Matrix4().makeTranslation(0, 0, -sign));
      hand.advance(step, null, right, 0, vi.fn());
      expect(sign > 0 ? a.angle : b.angle).toBeGreaterThan(0);
      expect(sign > 0 ? b.angle : a.angle).toBe(0);
    }
  });
  it("can brush the near branch of an edge-on ring in either direction", () => {
    for (const direction of [-1, 1]) {
      const hand = handling();
      const ring = hand.attach(rim, new Matrix4().makeRotationX(Math.PI / 2));
      hand.advance(step, { x: 0, y: 0 }, null, 0, vi.fn());
      hand.advance(step, { x: 0.035 * direction, y: 0 }, null, 0, vi.fn());
      expect(Math.sign(ring.velocity)).toBe(-direction);
      expect(hand.input()).toBe(0);
    }
  });
  it("coasts by elapsed time, including when the pointer leaves", () => {
    const coast = (hz: number) => {
      const hand = handling();
      const ring = hand.attach(rim, new Matrix4());
      const after = vi.fn();
      hand.advance(1 / hz, null, right, 0, after);
      const initial = ring.angle;
      for (let i = 1; i < hz * 2; i++) hand.advance(1 / hz, null, null, 0, after);
      expect(ring.angle).toBeGreaterThan(initial);
      expect(ring.angle).toBeLessThan(rim.kick);
      expect(after).not.toHaveBeenCalled();
      return ring.angle;
    };
    expect(coast(30)).toBeCloseTo(coast(120), 9);
  });
  it("stores work in the spring and pays it out in distinct ticks", () => {
    const hand = handling();
    hand.attach({ kind: "wind", radius: 0.3 }, new Matrix4());
    const notch = vi.fn();
    hand.advance(step, null, right, 0, notch);
    expect(notch).not.toHaveBeenCalled();
    for (let i = 0; i < 30; i++) hand.advance(step, null, null, 0, notch);
    expect(notch).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 240; i++) hand.advance(step, null, null, 0, notch);
    expect(notch).toHaveBeenCalledTimes(4);
  });
  it("ignores distant taps, re-entry, resize jumps, held frames and typing", () => {
    const hand = handling();
    const ring = hand.attach(rim, new Matrix4());
    const notch = vi.fn();
    hand.advance(step, right, { x: 0.5, y: 0 }, 0, notch);
    hand.advance(step, null, null, 0, notch);
    hand.advance(step, { x: 0.3, y: 0.04 }, null, 0, notch);
    hand.resetPointer();
    hand.advance(step, right, null, 0, notch);
    hand.advance(step, { x: 0.3, y: 0.04 }, right, 1, notch);
    hand.advance(0, right, right, 0, notch);
    hand.advance(step, right, null, 0, notch);
    expect(ring.angle).toBe(0);
    expect(ring.velocity).toBe(0);
  });
});
