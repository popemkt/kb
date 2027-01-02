import { describe, expect, it } from "vitest";
import { wayOf } from "./line";
import { stringOf } from "./string";

/** A straight line to the right, forty deep, up as up is; bare from 10 to 50. */
const rows = new Float32Array(
  Array.from({ length: 64 }, (_, i) => [i - 30, 0, -40, 0, 1, 0]).flat(),
);
const world = { line: wayOf(rows, 1, false), rims: [10, 50] } as const;
const view = { eye: { x: 0, y: 0, z: 0 } };
/** Where the eye sees the line at `s`, and so far over it. */
const seen = (s: number, over = 0) => ({ x: (s - 30) / 40, y: over });
const lights = (string: ReturnType<typeof stringOf>) => string.sent.filter(({ z }) => z > 0);

describe("the bare line as a string", () => {
  it("is plucked where it is pressed, and sends a light both ways from there", () => {
    const string = stringOf(world);
    string.press(view, seen(20));
    expect(string.pluck.x).toBeCloseTo(0.25, 2);
    expect(string.pluck.y).toBe(0);
    expect(lights(string).map(({ x }) => Math.round(x))).toEqual([20, 20]);
    string.advance(0.5);
    const [over, back] = lights(string);
    expect(over?.x).toBeGreaterThan(20);
    expect(back?.x).toBeLessThan(20);
  });

  it("is moved less the farther off the press", () => {
    const pulled = (over: number) => {
      const string = stringOf(world);
      string.press(view, seen(30, over));
      return Math.abs(string.pluck.z);
    };
    expect(pulled(0.01)).toBeGreaterThan(pulled(0.1));
    expect(pulled(0.1)).toBeGreaterThan(pulled(0.4));
    expect(pulled(0.4)).toBeGreaterThan(0);
  });

  it("is plucked by a pointer that crosses it, not by one that only comes near", () => {
    const string = stringOf(world);
    string.pass(view, seen(30, 0.05), 1);
    string.pass(view, seen(30, 0.02), 1);
    expect(string.pluck.z).toBe(0);
    string.pass(view, seen(30, -0.02), 1);
    expect(string.pluck.z).not.toBe(0);
    expect(string.pluck.x).toBeCloseTo(0.5, 2);
  });

  it("leaves it still for a pointer whose brush is off", () => {
    const string = stringOf(world);
    string.pass(view, seen(30, 0.02), 0);
    string.pass(view, seen(30, -0.02), 0);
    expect(string.pluck.z).toBe(0);
  });

  it("carries a light from one land to the other, and then it is gone", () => {
    const string = stringOf(world);
    string.send(1, 1);
    expect(lights(string)[0]?.x).toBeLessThan(10);
    for (let i = 0; i < 20; i++) string.advance(0.1);
    expect(lights(string)[0]?.x).toBeGreaterThan(30);
    for (let i = 0; i < 50; i++) string.advance(0.1);
    expect(lights(string)).toEqual([]);
  });
});
