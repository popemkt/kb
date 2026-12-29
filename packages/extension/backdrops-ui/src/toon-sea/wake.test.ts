import { describe, expect, it, vi } from "vitest";
import { trail } from "./wake";

describe("water contact", () => {
  const start = { x: 0.125, y: 0.5 },
    end = { x: 0.625, y: 0.25 };
  it("joins samples continuously across slow frames", () => {
    const step = trail();
    const draw = vi.fn();
    step(1 / 60, start, false, draw);
    step(1 / 30, end, false, draw);
    const middle = { x: 0.375, y: 0.375 };
    expect(draw).toHaveBeenCalledTimes(2);
    expect(draw).toHaveBeenNthCalledWith(1, start, middle, expect.any(Number));
    expect(draw).toHaveBeenNthCalledWith(2, middle, end, expect.any(Number));
  });
  it("never connects separate visits or taps", () => {
    const step = trail();
    const draw = vi.fn();
    step(1 / 60, start, false, draw);
    step(1 / 60, null, false, draw);
    step(1 / 60, end, false, draw);
    expect(draw).not.toHaveBeenCalled();
    step(1 / 30, start, true, draw);
    expect(draw).toHaveBeenNthCalledWith(1, start, start, 1);
    expect(draw).toHaveBeenNthCalledWith(2, start, start, 0);
  });
  it("sleeps after the last ripple, and never steps at rest", () => {
    const step = trail();
    const draw = vi.fn();
    step(0, end, true, draw);
    expect(draw).not.toHaveBeenCalled();
    expect(step(1 / 60, start, true, draw)).toBe(1);
    expect(step(1 / 240, null, false, draw)).toBe(1);
    step(1 / 60, null, false, draw);
    expect(draw).toHaveBeenLastCalledWith({ x: 0, y: 0 }, { x: 0, y: 0 }, 0);
    for (let i = 0; i < 139; i++) step(1 / 60, null, false, draw);
    const fading = step(1 / 60, null, false, draw);
    expect(fading).toBeGreaterThan(0);
    expect(fading).toBeLessThan(1);
    for (let i = 0; i < 40; i++) step(1 / 60, null, false, draw);
    draw.mockClear();
    expect(step(1 / 60, null, false, draw)).toBe(0);
    expect(draw).not.toHaveBeenCalled();
  });
});
