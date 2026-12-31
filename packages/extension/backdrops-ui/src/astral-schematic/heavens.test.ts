import { describe, expect, it } from "vitest";
import { TAU } from "../scene/math";
import { CAPRICORN, ECLIPTIC, OBLIQUITY, almucantar, chart, sunAt } from "./heavens";

const degrees = (d: number) => (d * Math.PI) / 180;
const from = ([x, y]: readonly [number, number], [u, v]: readonly [number, number]) =>
  Math.hypot(x - u, y - v);

describe("heavens", () => {
  it("runs the sun round the ecliptic's circle, between the tropics", () => {
    for (let i = 0; i < 24; i++) {
      expect(from(sunAt((i / 24) * TAU), ECLIPTIC.at)).toBeCloseTo(ECLIPTIC.radius, 9);
    }
    // Midwinter on the plate's edge, midsummer on Cancer's tropic, the equinoxes on the equator.
    expect(Math.hypot(...sunAt(TAU * 0.75))).toBeCloseTo(1, 9);
    const cancer = Math.tan((Math.PI / 2 - OBLIQUITY) / 2) / CAPRICORN;
    expect(Math.hypot(...sunAt(TAU * 0.25))).toBeCloseTo(cancer, 9);
    expect(Math.hypot(...sunAt(0))).toBeCloseTo(1 / CAPRICORN, 9);
  });

  it("puts a latitude's horizon through east and west, and the pole as high as the latitude", () => {
    for (const latitude of [degrees(43), degrees(52)]) {
      const horizon = almucantar(latitude, 0);
      for (const side of [-1, 1]) {
        expect(from([side / CAPRICORN, 0], horizon.at)).toBeCloseTo(horizon.radius, 9);
      }
      const poles = almucantar(latitude, latitude);
      expect(from([0, 0], poles.at)).toBeCloseTo(poles.radius, 9);
    }
  });

  it("charts stars on the plate, each figure's lines between them", () => {
    const { stars, links } = chart();
    expect(stars.length).toBeGreaterThan(30);
    for (const { at } of stars) expect(Math.hypot(...at)).toBeLessThan(1);
    const known = new Set(stars.map(({ at }) => at.join()));
    for (const link of links) for (const end of link) expect(known.has(end.join())).toBe(true);
  });
});
