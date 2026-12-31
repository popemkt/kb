import { describe, expect, it } from "vitest";
import {
  ASTRAL_LINE_KNOB,
  ASTRAL_SIZE_KNOB,
  ASTRAL_STARS_KNOB,
  ASTRAL_VARIANTS,
} from "@kb/backdrops";
import { walk } from "../astral-shared/tree";
import { astralTuning, sized } from "../astral-shared/tuning";
import { variation } from "../scene/seed";
import { CONTOUR, gleamAt } from "./schematic.ts";
import { compose } from "./compositions";

describe("gleamAt", () => {
  it("crosses once, whole, and is dark at both ends", () => {
    const life = Array.from({ length: 401 }, (_, i) => gleamAt(i / 400));
    for (let i = 1; i < life.length; i++) {
      expect(life[i]?.travel ?? 0).toBeGreaterThanOrEqual(life[i - 1]?.travel ?? 0);
    }
    expect([gleamAt(0).travel, gleamAt(1).travel]).toEqual([0, 1]);
    expect(gleamAt(0).strength).toBeCloseTo(0);
    expect(gleamAt(1).strength).toBeCloseTo(0);
    const brightest = life.reduce((x, y) => (y.strength > x.strength ? y : x));
    expect(brightest.travel).toBeCloseTo(0.5, 1);
  });
});

describe("compose", () => {
  it("composes each variant the same for the same seed, and anew for another", () => {
    for (const { id: variant } of ASTRAL_VARIANTS) {
      expect(compose(variant, variation(5))).toEqual(compose(variant, variation(5)));
      expect(compose(variant, variation(5))).not.toEqual(compose(variant, variation(6)));
    }
  });

  it("gives every composition one light, and only finite places", () => {
    for (const { id: variant } of ASTRAL_VARIANTS) {
      const mechanism = compose(variant, variation(1));
      expect(mechanism.variant).toBe(variant);
      const parts = [...walk(mechanism.parts)];
      const hubs = parts.filter((p) => p.shape.kind === "star" && p.shape.hub === true);
      expect(hubs).toHaveLength(1);
      for (const part of parts) for (const v of part.at) expect(Number.isFinite(v)).toBe(true);
    }
  });

  it("gears the orrery to one shaft: every planet's push turns it as every planet's drive reads it", () => {
    const planets = [...walk(compose("orrery", variation(4)).parts)].filter((p) => p.grip);
    expect(planets).toHaveLength(5);
    for (const { bearing, drive } of planets) {
      if (bearing?.kind !== "coast" || drive?.kind !== "turn") throw new Error("not geared");
      expect(bearing.ratio).toBeCloseTo(drive.ratio, 9);
    }
    // The nearer the sun, the quicker.
    const rates = planets.map(({ drive }) => (drive?.kind === "turn" ? drive.rate : 0));
    expect(rates).toEqual(rates.toSorted((x, y) => y - x));
  });

  it("closes the watch in the order it stands apart", () => {
    const layers = compose("movement", variation(4)).parts.flatMap(({ at, closed }) =>
      closed ? [{ open: at[2], closed: closed.z }] : [],
    );
    expect(layers.length).toBeGreaterThan(8);
    const apart = layers.toSorted((x, y) => x.open - y.open || x.closed - y.closed);
    expect(apart.map((layer) => layer.closed)).toEqual(
      layers.map((layer) => layer.closed).toSorted((x, y) => x - y),
    );
  });
});

describe("astralTuning", () => {
  it("at the knobs' defaults is the instrument as it is composed", () => {
    expect(astralTuning({}, CONTOUR)).toEqual({ size: 1, line: 1, stars: 1 });
    for (const { id: variant } of ASTRAL_VARIANTS) {
      const { panel, wide } = compose(variant, variation(2));
      expect(sized(panel, astralTuning({}, CONTOUR).size)).toEqual(panel);
      expect(sized(wide, astralTuning({}, CONTOUR).size)).toEqual(wide);
    }
  });

  it("draws the instrument larger or smaller where it stood, its ink heavier or finer, its sky's stars brighter or gone", () => {
    const { wide } = compose("movement", variation(2));
    const big = sized(
      wide,
      astralTuning({ [ASTRAL_SIZE_KNOB.id]: ASTRAL_SIZE_KNOB.max }, CONTOUR).size,
    );
    const small = sized(
      wide,
      astralTuning({ [ASTRAL_SIZE_KNOB.id]: ASTRAL_SIZE_KNOB.min }, CONTOUR).size,
    );
    expect(big.scale).toBeCloseTo(wide.scale * ASTRAL_SIZE_KNOB.max);
    expect(small.scale).toBeCloseTo(wide.scale * ASTRAL_SIZE_KNOB.min);
    expect([big.x, big.y]).toEqual([wide.x, wide.y]);
    expect(astralTuning({ [ASTRAL_LINE_KNOB.id]: 2 }, CONTOUR).line).toBeCloseTo(2);
    expect(
      astralTuning({ [ASTRAL_LINE_KNOB.id]: ASTRAL_LINE_KNOB.min }, CONTOUR).line,
    ).toBeLessThan(1);
    expect(astralTuning({ [ASTRAL_STARS_KNOB.id]: 1.5 }, CONTOUR).stars).toBe(1.5);
    expect(astralTuning({ [ASTRAL_STARS_KNOB.id]: 0 }, CONTOUR).stars).toBe(0);
  });
});
