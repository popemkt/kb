import { describe, expect, it } from "vitest";
import { LIGHT_TRAILS, TRAIL_PALETTES } from "@kb/backdrops";
import { seededRng } from "../scene/rng";
import { variation } from "../scene/seed";
import { paletteFor, trailColours, STOPS } from "./palettes";
import { TRAILS, TRAIL_NAMES, type Trail, type TrailName } from "./paths";
import {
  STRANDS,
  at,
  heatAt,
  layoutStrands,
  layoutVeils,
  openAt,
  samplePath,
  trailsLook,
} from "./trails";

/** The widest a frame is judged at: half of it, frame heights from the burn. */
const FAR = 4.7;

/** Where a trail starts and ends. */
const ends = (name: TrailName) => {
  const samples = samplePath(TRAILS[name]);
  return [samples[0], samples.at(-1)];
};

const sampleNear = (trail: Trail, x: number) =>
  samplePath(trail).reduce((best, p) => (Math.abs(p.x - x) < Math.abs(best.x - x) ? p : best));

describe("the paths", () => {
  it("bend smoothly: no sample turns from the last by more than a couple of degrees", () => {
    for (const name of TRAIL_NAMES) {
      const samples = samplePath(TRAILS[name]);
      samples.slice(1).forEach((p, i) => {
        const before = samples[i];
        if (before === undefined) return;
        expect(p.s).toBeGreaterThan(before.s);
        expect(Math.hypot(p.nx, p.ny)).toBeCloseTo(1, 6);
        const turn = Math.acos(Math.min(1, p.nx * before.nx + p.ny * before.ny));
        expect(turn).toBeLessThan((2 * Math.PI) / 180);
      });
    }
  });

  it("carry the hero from the upper left, through the burn, down to the right", () => {
    const burn = sampleNear(TRAILS.main, 0);
    expect(Math.hypot(burn.x, burn.y)).toBeLessThan(0.02);
    expect(burn.s).toBeCloseTo(0, 6);
    expect(sampleNear(TRAILS.main, -1.5).y).toBeGreaterThan(0.12);
    expect(sampleNear(TRAILS.main, 1.3).y).toBeLessThan(-0.4);
  });

  it("run past both sides of an ultrawide frame, never ending inside it", () => {
    expect(ends("main")[0]?.x).toBeLessThan(-FAR);
    for (const name of ["second", "lance", "arc", "crown"] as const) {
      expect(ends(name)[1]?.x).toBeGreaterThan(FAR);
    }
  });
});

describe("a throat", () => {
  it("draws the strands in and burns, hottest at the hero's", () => {
    const { main } = TRAILS;
    expect(openAt(main, 0)).toBeLessThan(openAt(main, -0.6) / 3);
    expect(openAt(main, 0)).toBeLessThan(openAt(main, 0.6) / 3);
    for (const name of TRAIL_NAMES) {
      for (let x = -4; x <= 4; x += 0.1) {
        expect(heatAt(TRAILS[name], x)).toBeLessThanOrEqual(heatAt(main, 0));
      }
    }
  });

  it("gathers fast and cools slowly, the way light is seen to leave", () => {
    expect(heatAt(TRAILS.main, 0.3)).toBeGreaterThan(heatAt(TRAILS.main, -0.3) * 3);
  });

  it("turns gold to white: warm on the way in and out, neutral where it burns", () => {
    const { tone } = TRAILS.main;
    expect(at(tone, -1)).toBeGreaterThan(0.7);
    expect(at(tone, 0)).toBeLessThan(0.52);
    expect(at(tone, 1.4)).toBeGreaterThan(0.75);
  });
});

describe("the layout", () => {
  it("is the seed's, and has a strand for each the owner's knob can show", () => {
    expect(layoutStrands(seededRng(7))).toEqual(layoutStrands(seededRng(7)));
    expect(layoutStrands(seededRng(7))).not.toEqual(layoutStrands(seededRng(8)));
    for (let seed = 1; seed < 60; seed++) {
      const strands = layoutStrands(seededRng(seed));
      expect(strands).toHaveLength(STRANDS);
      for (const fibre of strands.flatMap(({ fibres }) => fibres)) {
        expect(fibre.width).toBeGreaterThan(0);
        expect(fibre.to).toBeGreaterThan(fibre.from);
      }
    }
    expect(layoutVeils(variation(7))).toEqual(layoutVeils(variation(7)));
  });

  it("keeps the picture with the fewest strands: the hero, the two that meet it, the counter curve and motes", () => {
    const fewest = layoutStrands(seededRng(3)).slice(0, LIGHT_TRAILS.strands.min);
    const trails = new Set(fewest.flatMap(({ fibres }) => fibres.map(({ trail }) => trail)));
    for (const name of ["main", "second", "indigo", "arc"] as const)
      expect(trails.has(name)).toBe(true);
    expect(fewest.some(({ motes }) => motes.length > 0)).toBe(true);
  });
});

describe("the owner's knobs", () => {
  it("at their defaults are the scene as composed", () => {
    expect(trailsLook({})).toEqual({
      strands: STRANDS,
      fan: 1,
      knot: 1,
      veils: 1,
      depth: 1,
      flow: 1,
      pluck: 1,
      scatter: 1,
      slipstream: 1,
      palette: "classic",
    });
  });

  it("each reach the scene, as far as they go", () => {
    for (const knob of Object.values(LIGHT_TRAILS)) {
      const values = knob.kind === "enum" ? knob.options.map(({ id }) => id) : [knob.min, knob.max];
      for (const value of values) {
        expect(Object.entries(trailsLook({ [knob.id]: value }))).toContainEqual([knob.id, value]);
      }
    }
  });
});

describe("trail palettes", () => {
  it("draws Shuffle once from a seed and honours a chosen palette on every seed", () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 128; seed++) {
      const vary = variation(seed);
      const choice = paletteFor("shuffle", vary);
      seen.add(choice);
      expect(paletteFor("shuffle", variation(seed))).toBe(choice);
      expect(paletteFor("aurora", vary)).toBe("aurora");
      expect(paletteFor("missing", vary)).toBe(LIGHT_TRAILS.palette.default);
    }
    expect(seen).toEqual(new Set(TRAIL_PALETTES));
  });

  it("gives each choice different colours in light and ink with a luminous core", () => {
    for (const dark of [true, false]) {
      const ramps = TRAIL_PALETTES.map((id) => trailColours(id, dark));
      expect(new Set(ramps.map((ramp) => JSON.stringify(ramp))).size).toBe(ramps.length);
      for (const ramp of ramps) {
        expect(ramp).toHaveLength(STOPS.length);
        expect(ramp.flat().every((c) => Number.isFinite(c) && c >= 0)).toBe(true);
        const core = ramp[STOPS.indexOf(0.5)] ?? [];
        if (dark) expect(Math.min(...core)).toBeGreaterThan(0.65);
        else expect(Math.max(...core)).toBeGreaterThan(1);
      }
    }
  });
});
