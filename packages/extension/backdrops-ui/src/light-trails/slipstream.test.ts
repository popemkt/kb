import { describe, expect, it } from "vitest";
import { CELL, COLUMNS, LINES, slipstream } from "./slipstream";

type Air = ReturnType<typeof slipstream>;

/** How far the air at a place has been carried. */
const at = ({ state }: Air, x: number, y: number) => {
  const cell =
    Math.round(y / CELL + (LINES - 1) / 2) * COLUMNS + Math.round(x / CELL + (COLUMNS - 1) / 2);
  return { x: state[cell * 2] ?? 0, y: state[cell * 2 + 1] ?? 0 };
};
const farthest = ({ state }: Air) => Math.max(...state.map(Math.abs));

/** Left to right across the middle in `over` seconds, then away, for `seconds` in all. */
function stroke(over: number, seconds: number, dt = 1 / 60, strength = 1): Air {
  const air = slipstream();
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    // A frame is told where the pointer is at its end.
    const now = t + dt;
    air.advance(dt, now <= over + 1e-9 ? { x: -0.3 + (0.6 * now) / over, y: 0 } : null, strength);
  }
  return air;
}

describe("the air a stroke stirs", () => {
  it("is carried along a broad way, slowly or in a flick", () => {
    for (const over of [1, 0.12]) {
      const air = stroke(over, over + 0.5);
      expect(at(air, 0, 0).x).toBeGreaterThan(0.05);
      expect(at(air, 0, 0.1).x).toBeGreaterThan(0.03);
      expect(Math.abs(at(air, 3, 0).x)).toBeLessThan(0.001);
    }
  });

  it("goes on after the pointer has gone, and comes round behind itself", () => {
    const [just, later] = [stroke(0.12, 0.15), stroke(0.12, 0.8)];
    expect(at(later, 0, 0).x).toBeGreaterThan(at(just, 0, 0).x * 2);
    expect(at(later, 0, 0.35).x).toBeLessThan(-0.002);
    expect(at(later, 0, -0.35).x).toBeLessThan(-0.002);
  });

  it("gathers again, and is then still", () => {
    expect(farthest(stroke(0.12, 3.2))).toBeLessThan(farthest(stroke(0.12, 0.5)) * 0.15);
    const air = stroke(0.12, 12);
    expect(air.advance(1 / 60, null, 1)).toBe(false);
    expect(farthest(air)).toBe(0);
  });

  it("rounds off as it gathers: no cell is left standing out from its neighbours", () => {
    const { state } = stroke(0.9, 1.5);
    let sharpest = 0;
    for (let o = 0; o < state.length; o += 2) {
      const [here, next, last] = [o, o + 2, o - 2].map((i) => state[i] ?? 0);
      sharpest = Math.max(sharpest, Math.abs((next ?? 0) + (last ?? 0) - 2 * (here ?? 0)));
    }
    expect(sharpest).toBeLessThan(farthest(stroke(0.9, 1.5)) * 0.15);
  });

  it("goes the same way at 8 ms a frame and at 33 ms", () => {
    const [fine, coarse] = [stroke(0.4, 1, 1 / 120), stroke(0.4, 1, 1 / 30)];
    const least = farthest(coarse) * 0.05;
    fine.state.forEach((v, i) => {
      expect(Math.abs(v - (coarse.state[i] ?? 0))).toBeLessThan(least);
    });
  });

  it("is never carried out of the picture, however hard it is stirred", () => {
    const air = slipstream();
    for (let i = 0; i < 400; i++) {
      air.advance(1 / 60, { x: Math.sin(i / 3) * 0.6, y: Math.cos(i / 5) * 0.4 }, 2);
      expect(farthest(air)).toBeLessThan(0.35);
    }
  });

  it("does not move for a pointer that rests, or with the slipstream at zero", () => {
    const air = slipstream();
    for (let i = 0; i < 30; i++) air.advance(1 / 60, { x: 0.2, y: 0.1 }, 1);
    expect(farthest(air)).toBe(0);
    expect(farthest(stroke(0.2, 0.5, 1 / 60, 0))).toBe(0);
  });
});
