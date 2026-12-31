import { describe, expect, it } from "vitest";
import { settle, stackOf } from "./stack";

const away = { z: 0, near: 0 };
const LAYERS = [-2, -1.3, -0.7, 0, 0.7, 1.4, 2] as const;

/** Where a push settles to after a second at `hz` frames. */
function run(hz: number) {
  let state = { value: 0, speed: 3 };
  for (let i = 0; i < hz; i++) state = settle(state, 1, 5, 1 / hz);
  return state.value;
}

describe("stackOf", () => {
  it("settles to the same place at any frame rate", () => {
    expect(run(24)).toBeCloseTo(run(144), 9);
    expect(run(24)).toBeCloseTo(1, 1);
  });

  it("closes, and stands apart again by itself", () => {
    const stack = stackOf({ part: 0.2, reach: 0.5 });
    expect(stack.place(2, 0.5)).toBe(2);
    stack.close();
    for (let i = 0; i < 48; i++) stack.advance(1 / 60, away);
    expect(stack.place(2, 0.5)).toBeLessThan(0.65);
    for (let i = 0; i < 360; i++) stack.advance(1 / 60, away);
    expect(stack.place(2, 0.5)).toBeCloseTo(2, 2);
  });

  it("parts about the pointer, no layer passing another at any moment", () => {
    const stack = stackOf({ part: 0.2, reach: 0.5 });
    for (let i = 0; i < 240; i++) {
      if (i === 120) stack.close();
      stack.advance(1 / 60, { z: Math.sin(i / 20) * 2, near: 1 });
      const stood = LAYERS.map((z) => stack.place(z, z / 4));
      expect(stood).toEqual(stood.toSorted((a, b) => a - b));
    }
    const calm = stackOf({ part: 0.2, reach: 0.5 });
    for (let i = 0; i < 120; i++) calm.advance(1 / 60, { z: 0.35, near: 1 });
    expect(calm.place(0.7, 0) - calm.place(0, 0)).toBeGreaterThan(0.8);
  });
});
