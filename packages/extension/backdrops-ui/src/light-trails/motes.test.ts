import { describe, expect, it } from "vitest";
import { seededRng } from "../scene/rng";
import { layoutLanes } from "./lanes";
import { lightMotes, type Gust } from "./motes";
import { layoutStrands, type Mote } from "./trails";

const lanes = layoutLanes();
const motes = layoutStrands(seededRng(7)).flatMap((strand) => strand.motes);
const calm: Gust = { pointer: null, strength: 1, time: 0, fan: 1, seen: 5, passing: () => 0 };
type Motes = ReturnType<typeof lightMotes>;

const placeOf = ({ place }: Motes, n: number) =>
  [place[n * 4] ?? 0, place[n * 4 + 1] ?? 0] as const;
/** How far every mote is from where it would have been. */
function off(some: readonly Mote[], seconds: number, gust: Partial<Gust> = {}, dt = 1 / 60) {
  const [thrown, left] = [lightMotes(some, lanes), lightMotes(some, lanes)];
  // It is there before it moves: an arrival throws nothing.
  thrown.advance(dt, { ...calm, pointer: { x: -0.4, y: 0.45 }, ...gust });
  left.advance(dt, calm);
  for (let time = 0; time < seconds - 1e-9; time += dt) {
    const now = time + dt;
    const pointer = now <= 0.2 + 1e-9 ? { x: -0.4, y: 0.45 - (0.85 * now) / 0.2 } : null;
    thrown.advance(dt, { ...calm, time, pointer, ...gust });
    left.advance(dt, { ...calm, time });
  }
  return some.map((_, n) => {
    const [x, y] = placeOf(thrown, n);
    const [homeX, homeY] = placeOf(left, n);
    return { x: x - homeX, y: y - homeY, far: Math.hypot(x - homeX, y - homeY), homeX };
  });
}

describe("motes a stroke passes", () => {
  it("are thrown if they are near it, each its own way", () => {
    const thrown = off(motes, 0.6);
    const near = thrown.filter(({ far }) => far > 0.05);
    expect(near.length).toBeGreaterThan(12);
    for (const { homeX, far } of thrown) if (Math.abs(homeX + 0.4) > 0.6) expect(far).toBe(0);
    const ways = near.map(({ x, y }) => Math.atan2(y, x));
    expect(Math.max(...ways) - Math.min(...ways)).toBeGreaterThan(Math.PI);
  });

  it("go farther the lighter they are", () => {
    const thrown = off(motes, 0.6);
    const one = motes.find((_, n) => (thrown[n]?.far ?? 0) > 0.1);
    if (one === undefined) throw new Error("nothing was thrown");
    const [light, heavy] = off(
      [
        { ...one, mass: 0.6 },
        { ...one, mass: 1.6 },
      ],
      0.5,
    );
    expect(light?.far).toBeGreaterThan((heavy?.far ?? 0) * 1.5);
  });

  it("are taken up again by the light", () => {
    const most = (seconds: number) => Math.max(...off(motes, seconds).map(({ far }) => far));
    expect(most(3.5)).toBeLessThan(most(0.6) * 0.15);
  });

  it("fly the same at 8 ms a frame and at 33 ms", () => {
    const [fine, coarse] = [off(motes, 0.8, {}, 1 / 120), off(motes, 0.8, {}, 1 / 30)];
    fine.forEach(({ far }, n) => {
      expect(Math.abs(far - (coarse[n]?.far ?? 0))).toBeLessThan(0.03);
    });
  });

  it("stay home for a pointer that rests, or with the scatter at zero", () => {
    for (const gust of [{ pointer: { x: -0.4, y: 0.1 } }, { strength: 0 }]) {
      for (const { far } of off(motes, 0.4, gust)) expect(far).toBe(0);
    }
  });
});
