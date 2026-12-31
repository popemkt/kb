import { describe, expect, it } from "vitest";
import {
  ASTRAL_LINE_KNOB,
  ASTRAL_SIZE_KNOB,
  ASTRAL_STARS_KNOB,
  ASTRAL_VARIANTS,
} from "@kb/backdrops";
import { CONSTELLATION_POINTS } from "../astral-shared/ambient";
import { walk } from "../astral-shared/tree";
import { astralTuning, sized } from "../astral-shared/tuning";
import { variation } from "../scene/seed";
import { CONSTELLATION_LINKS, HAIR, gleamAt } from "./astral.ts";
import { compose } from "./compositions";

/** A gleam's life sampled at `n` even steps. */
const lifeOf = (n: number) => Array.from({ length: n + 1 }, (_, i) => gleamAt(i / n));
/** How far the gleam travels over the hundredth after `l`. */
const stride = (l: number) => gleamAt(l + 0.01).travel - gleamAt(l).travel;

describe("gleamAt", () => {
  it("crosses once, gathering slowly, quickest at its strike, slowing as it leaves", () => {
    const life = lifeOf(400);
    for (let i = 1; i < life.length; i++) {
      expect(life[i]?.travel ?? 0).toBeGreaterThanOrEqual(life[i - 1]?.travel ?? 0);
    }
    expect(gleamAt(0).travel).toBe(0);
    expect(gleamAt(1).travel).toBeCloseTo(1);
    expect(stride(0.05)).toBeLessThan(stride(0.4));
    expect(stride(0.95)).toBeLessThan(stride(0.5));
  });

  it("is dark at both ends and brightest at its strike", () => {
    expect(gleamAt(0).strength).toBe(0);
    expect(gleamAt(1).strength).toBe(0);
    const brightest = lifeOf(400).reduce((a, b) => (b.strength > a.strength ? b : a));
    expect(brightest.travel).toBeCloseTo(0.5, 1);
  });

  it("splits its colours in two hard steps at the strike, then not at all", () => {
    const splits = lifeOf(1000).map((g) => g.split);
    expect(new Set(splits)).toEqual(new Set([0, 1, -1]));
    const first = splits.indexOf(1);
    const swapped = splits.indexOf(-1);
    expect(first).toBeGreaterThan(0);
    expect(swapped).toBeGreaterThan(first);
    expect(splits.slice(swapped).includes(1)).toBe(false);
  });

  it("flashes at the strike and rings down with ZZZ's overshoot", () => {
    const flashes = lifeOf(2000).map((g) => g.flash);
    expect(Math.max(...flashes)).toBeCloseTo(1, 2);
    expect(Math.min(...flashes)).toBeCloseTo(-0.42, 1);
    expect(Math.abs(gleamAt(1).flash)).toBeLessThan(0.01);
  });
});

describe("compose", () => {
  it("composes each variant the same for the same seed, and anew for another", () => {
    for (const { id: variant } of ASTRAL_VARIANTS) {
      expect(compose(variant, variation(5))).toEqual(compose(variant, variation(5)));
      expect(compose(variant, variation(5))).not.toEqual(compose(variant, variation(6)));
    }
  });

  it("gives every composition a hub star and stars of its own, and only finite positions", () => {
    for (const { id: variant } of ASTRAL_VARIANTS) {
      const mechanism = compose(variant, variation(1));
      expect(mechanism.variant).toBe(variant);
      const parts = [...walk(mechanism.parts)];
      const stars = parts.filter((p) => p.shape.kind === "star");
      expect(stars.filter((p) => p.shape.kind === "star" && p.shape.hub === true)).toHaveLength(1);
      expect(stars.length).toBeGreaterThan(4);
      for (const part of parts) for (const v of part.at) expect(Number.isFinite(v)).toBe(true);
    }
  });

  it("gives every composition a constellation that fits the sky's slots, its links joining its own stars", () => {
    for (const { id: variant } of ASTRAL_VARIANTS) {
      const { constellation } = compose(variant, variation(3));
      expect(constellation.stars.length).toBeGreaterThan(2);
      expect(constellation.stars.length).toBeLessThanOrEqual(CONSTELLATION_POINTS);
      expect(constellation.links.length).toBeLessThanOrEqual(CONSTELLATION_LINKS);
      for (const [from, to] of constellation.links) {
        expect(constellation.stars[from]).toBeDefined();
        expect(constellation.stars[to]).toBeDefined();
      }
    }
  });
});

describe("astralTuning", () => {
  it("at the knobs' defaults is the instrument as it was drawn before it had a knob", () => {
    expect(astralTuning({}, HAIR)).toEqual({ size: 1, line: 0.3, stars: 1 });
    for (const { id: variant } of ASTRAL_VARIANTS) {
      const { panel, wide } = compose(variant, variation(2));
      expect(sized(panel, astralTuning({}, HAIR).size)).toEqual(panel);
      expect(sized(wide, astralTuning({}, HAIR).size)).toEqual(wide);
    }
  });

  it("draws the instrument larger or smaller where it stood, its ink heavier or finer, its sky's stars brighter or gone", () => {
    const { wide } = compose("movement", variation(2));
    const big = sized(
      wide,
      astralTuning({ [ASTRAL_SIZE_KNOB.id]: ASTRAL_SIZE_KNOB.max }, HAIR).size,
    );
    const small = sized(
      wide,
      astralTuning({ [ASTRAL_SIZE_KNOB.id]: ASTRAL_SIZE_KNOB.min }, HAIR).size,
    );
    expect(big.scale).toBeCloseTo(wide.scale * ASTRAL_SIZE_KNOB.max);
    expect(small.scale).toBeCloseTo(wide.scale * ASTRAL_SIZE_KNOB.min);
    expect([big.x, big.y]).toEqual([wide.x, wide.y]);
    expect(astralTuning({ [ASTRAL_LINE_KNOB.id]: 2 }, HAIR).line).toBeCloseTo(0.6);
    expect(astralTuning({ [ASTRAL_LINE_KNOB.id]: ASTRAL_LINE_KNOB.min }, HAIR).line).toBeLessThan(
      0.3,
    );
    expect(astralTuning({ [ASTRAL_STARS_KNOB.id]: 1.5 }, HAIR).stars).toBe(1.5);
    expect(astralTuning({ [ASTRAL_STARS_KNOB.id]: 0 }, HAIR).stars).toBe(0);
  });
});
