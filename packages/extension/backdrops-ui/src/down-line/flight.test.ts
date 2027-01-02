import { describe, expect, it } from "vitest";
import { TAU } from "../scene/math";
import { flightOf } from "./flight";
import { dot, plus, unit, wayOf } from "./line";

/** A wide ring about the origin, `up` out of its plane. */
const WIDE = 400;
const COUNT = 1200;
const ring = new Float32Array(
  Array.from({ length: COUNT }, (_, i) => {
    const turn = (i / COUNT) * TAU;
    return [Math.cos(turn) * WIDE, 0, Math.sin(turn) * WIDE, 0, 1, 0];
  }).flat(),
);
const line = wayOf(ring, (TAU * WIDE) / COUNT, true);
const flight = flightOf({ line, rims: [900, 960] });
const STEP = 0.25;
const seen = Array.from({ length: Math.floor(flight.lasts / STEP) }, (_, i) => flight.at(i * STEP));
const headings = seen.slice(1).map(({ at }, i) => plus(at, seen[i]?.at ?? at, -1));

describe("the way of the plane", () => {
  it("has its belly to the line, and keeps clear of it", () => {
    for (const { at, up } of seen) {
      const flat = Math.hypot(at[0], at[2]);
      const under = [(at[0] / flat) * WIDE, 0, (at[2] / flat) * WIDE] as const;
      const off = plus(at, under, -1);
      expect(Math.hypot(...off)).toBeGreaterThan(14);
      expect(dot(unit(off), up)).toBeGreaterThan(0.9);
    }
  });

  it("is flown at an even pace", () => {
    const paces = headings.map((way) => Math.hypot(...way));
    expect(Math.max(...paces) / Math.min(...paces)).toBeLessThan(1.05);
  });

  it("never turns sharply", () => {
    for (const [i, way] of headings.slice(1).entries()) {
      expect(dot(unit(way), unit(headings[i] ?? way))).toBeGreaterThan(0.97);
    }
  });

  it("stays at its end once it is over", () => {
    expect(flight.at(flight.lasts + 5)).toEqual(flight.at(flight.lasts));
  });
});
