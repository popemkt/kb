import { describe, expect, it } from "vitest";
import { TAU } from "../scene/math";
import { fallsOf } from "./ground";
import { dot, placed, plus, unit, wayOf, type Xyz } from "./line";

/** A ring about the origin, `up` out of its plane. */
const COUNT = 240;
const ring = new Float32Array(
  Array.from({ length: COUNT }, (_, i) => {
    const turn = (i / COUNT) * TAU;
    return [Math.cos(turn) * 50, 0, Math.sin(turn) * 50, 0, 1, 0];
  }).flat(),
);
const way = wayOf(ring, 1, true);

describe("a way through the world", () => {
  it("closes on itself", () => {
    const [once, again] = [way.at(3.4), way.at(3.4 + way.long)];
    for (const k of [0, 1, 2] as const) expect(again.at[k]).toBeCloseTo(once.at[k], 6);
  });

  it("has three sides square to each other everywhere", () => {
    for (let s = 0; s < way.long; s += 7.3) {
      const { along, up, side } = way.at(s);
      for (const pair of [dot(along, up), dot(along, side), dot(up, side)]) {
        expect(pair).toBeCloseTo(0, 6);
      }
    }
  });

  it("places a thing as far out as it is told, whichever way round", () => {
    const frame = way.at(11);
    for (const round of [0, 1, 2.5, 4]) {
      const off = plus(placed(frame, round, 6), frame.at, -1);
      expect(Math.hypot(...off)).toBeCloseTo(6, 6);
      expect(dot(off, frame.along)).toBeCloseTo(0, 6);
    }
  });
});

describe("the falls", () => {
  const world = { line: way, rims: [40, 80], water: 9 } as const;
  const shape = fallsOf(world);
  const at = shape.getAttribute("position");
  const spot = shape.getAttribute("spot");

  it("fall in to the line from all round, never out again", () => {
    const lowest = new Map<number, number>();
    for (let i = 0; i < spot.count; i++) {
      const [round, out] = [spot.getX(i), spot.getZ(i)];
      expect(out).toBeLessThanOrEqual(lowest.get(round) ?? world.water);
      lowest.set(round, out);
    }
    for (const out of lowest.values()) expect(out).toBeLessThan(0.5);
  });

  it("are seen from outside", () => {
    const index = shape.getIndex();
    const corner = (i: number): Xyz => {
      const k = index?.getX(i) ?? i;
      return [at.getX(k), at.getY(k), at.getZ(k)];
    };
    const [a, b, c] = [corner(0), corner(1), corner(2)];
    const [u, v] = [plus(b, a, -1), plus(c, a, -1)];
    const facing = unit([
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ]);
    expect(dot(facing, plus(a, way.at(40).at, -1))).toBeGreaterThan(0);
  });
});
