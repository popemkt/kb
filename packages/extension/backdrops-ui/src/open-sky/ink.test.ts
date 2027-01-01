import { describe, expect, it } from "vitest";
import { hueToward, inkOf, inkThat, looksOf } from "./ink";
import { HANDS } from "./hand";
import { inkAt, INKS } from "./day";
import { paletteOf } from "./pixels";

describe("an ink by how it looks", () => {
  it("is mixed again from its own looks", () => {
    for (const hex of ["184eb2", "fb8850", "7264aa", "0c1740", "ffffff"]) {
      const ink = inkOf(hex);
      const again = inkThat(looksOf(ink));
      for (const [i, part] of again.entries()) expect(part).toBeCloseTo(ink[i] ?? NaN, 1);
    }
  });

  it("keeps its hue and its light where a screen cannot show it as strong as it is asked for", () => {
    const shown = inkThat({ light: 0.6, strong: 0.9, hue: 277 });
    for (const part of shown) {
      expect(part).toBeGreaterThanOrEqual(0);
      expect(part).toBeLessThanOrEqual(1);
    }
    expect(looksOf(shown).light).toBeCloseTo(0.6, 1);
    expect(looksOf(shown).hue).toBeCloseTo(277, -1);
  });

  it("goes round to another hue the short way", () => {
    expect(hueToward(350, 10, 0.5)).toBeCloseTo(0);
    expect(hueToward(10, 350, 0.5)).toBeCloseTo(0);
    expect(hueToward(200, 280, 0.25)).toBeCloseTo(220);
  });
});

describe("a cel's inks", () => {
  it("set the lit side of a cloud farther from its shade than a painter's do, at every hour", () => {
    for (let hour = 0; hour < 24; hour += 0.5) {
      const apart = (mixed: (typeof HANDS)["cel"]["mixed"]) =>
        looksOf(mixed("lit", inkAt("lit", hour))).light -
        looksOf(mixed("shade", inkAt("shade", hour))).light;
      expect(apart(HANDS.cel.mixed)).toBeGreaterThan(apart(HANDS.painted.mixed));
    }
  });
});

describe("paletteOf", () => {
  const keeps = ["d8404a", "ffffff"].map(inkOf);
  const palette = paletteOf(40, keeps);

  it("holds so many colours, the kept ones among them, none twice", () => {
    expect(palette).toHaveLength(40);
    expect(palette).toEqual(expect.arrayContaining(keeps));
    expect(new Set(palette.map(String)).size).toBe(40);
  });

  it("has a colour near every ink of the day", () => {
    const near = (hour: number, ink: (typeof INKS)[number]) => {
      const { light } = looksOf(inkAt(ink, hour));
      return Math.min(...palette.map((one) => Math.abs(looksOf(one).light - light)));
    };
    for (let hour = 0; hour < 24; hour += 1)
      for (const ink of INKS) expect(near(hour, ink)).toBeLessThan(0.06);
  });
});
