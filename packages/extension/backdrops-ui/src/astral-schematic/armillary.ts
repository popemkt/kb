/**
 * #4 Armillary: the sky as one sphere of rings about the earth. Every ring
 * is a circle of the same globe (the equator, the tropics, the polar
 * circles, the two colures through the poles, and the zodiac's broad band
 * the sun goes along), so its outline is one circle and its crossings are
 * the sky's. It turns on its poles in the meridian, and the meridian slides
 * in the horizon's ring to set the latitude, the two ways a real one moves;
 * the half beyond the earth is drawn as hidden lines are.
 */
import { TAU } from "../scene/math";
import type { Variation } from "../scene/seed";
import type { Bearing, Mechanism, Part } from "./schematic";
import { SIGNS, figureAt } from "./figures";
import { OBLIQUITY } from "./heavens";
import { body, group, hoop, ink, line, ring, rod, star } from "./parts";

/** The sphere's radius: the rings' circles are cut from it. */
const SPHERE = 0.9;
/** The zodiac's band stands just outside it. */
const BAND = 0.925;
const BAND_WIDTH = 0.17;

/** A parallel at `declination` (radians), as a narrow hoop. */
const parallel = (declination: number, width: number, metal: "ivory" | "steel"): Part => {
  const radius = SPHERE * Math.cos(declination);
  return {
    shape: hoop(radius, width, metal, { weight: 0.85 }),
    at: [0, 0, SPHERE * Math.sin(declination)],
  };
};

/** The zodiac: its band divided in degrees and signs, and the sun going along it. */
function zodiac(vary: Variation): Part {
  const half = BAND_WIDTH / 2;
  return {
    shape: hoop(BAND, BAND_WIDTH, "gilt", {
      weight: 1.15,
      engravings: [
        { kind: "scale", from: -half, to: -half + 0.04, ticks: 72, major: 6 },
        { kind: "rings", radii: [-half + 0.04] },
        { kind: "scale", from: half, to: -half, ticks: 12, major: 1 },
      ],
    }),
    at: [0, 0, 0],
    tilt: [OBLIQUITY, 0, 0],
    children: [
      // Each sign cut in the outside of the band, its feet to the south.
      ...SIGNS.map((sign, i) =>
        group(
          [
            {
              shape: ink("gilt", figureAt(sign, [0, 0.02], 0.085, Math.PI / 2)),
              at: [0, -(BAND + 0.004), 0],
              tilt: [Math.PI / 2, 0, 0],
            },
          ],
          { spin: ((i + 0.5) / 12) * TAU + Math.PI / 2 },
        ),
      ),
      group(
        [{ shape: star(0.25, "ivory", { hub: true, across: 0.72 }), at: [BAND + 0.03, 0, 0] }],
        {
          spin: vary.phase("armillary.sun"),
          drive: { kind: "turn", rate: -TAU / 240, ratio: 0 },
        },
      ),
    ],
  };
}

export function armillary(vary: Variation): Mechanism {
  const latitude = (vary.range("armillary.latitude", 48, 60) * Math.PI) / 180;
  const facing = vary.sign("armillary.facing");
  const poles: Bearing = { kind: "coast", drag: 2.3, gain: 1.25, kick: TAU / 8 };
  const slides: Bearing = { kind: "cradle", rate: 1.5, limit: 0.5, gain: 1.4, kick: 0.34 };
  const sphere: Part = {
    shape: { kind: "group" },
    at: [0, 0, 0],
    // Its axis to the pole, and turning on it.
    tilt: [-Math.PI / 2, 0, 0],
    spin: vary.phase("armillary.turn"),
    drive: { kind: "turn", rate: TAU / 110, ratio: 0 },
    bearing: poles,
    // Caught anywhere on the globe but near its outline, where the meridian is.
    grip: { radius: 0.84, on: "ball" },
    children: [
      {
        shape: hoop(SPHERE, 0.055, "ivory", {
          engravings: [{ kind: "scale", from: -0.0275, to: 0.0275, ticks: 72, major: 6 }],
        }),
        at: [0, 0, 0],
      },
      ...[1, -1].map((side) => parallel(side * OBLIQUITY, 0.026, "ivory")),
      ...[1, -1].map((side) => parallel(side * (Math.PI / 2 - OBLIQUITY), 0.022, "steel")),
      // The colures: through the poles and the year's four corners.
      {
        shape: ring(SPHERE, SPHERE - 0.035, "steel", { weight: 0.85 }),
        at: [0, 0, 0],
        tilt: [Math.PI / 2, 0, 0],
      },
      {
        shape: ring(SPHERE, SPHERE - 0.035, "steel", { weight: 0.85 }),
        at: [0, 0, 0],
        tilt: [0, Math.PI / 2, 0],
      },
      zodiac(vary),
    ],
  };
  return {
    variant: "armillary",
    unit: 0.328,
    panel: { x: 0.24, y: 0.34, scale: 0.66 },
    wide: { x: 0.8, y: 0.41, scale: 1 },
    // From above and from the side its pole leans to, so its parallels stand open as ellipses.
    lean: [
      vary.range("armillary.above", 0.24, 0.32),
      -facing * vary.range("armillary.aside", 0.3, 0.46),
      0,
    ],
    drift: { yaw: 0.07, pitch: 0.03, period: 75, follow: 0.12 },
    recede: { from: 0, over: 0.6, by: 0.75 },
    farDashed: true,
    pool: { at: [-0.06, -0.01], across: 1.05, up: 0.52 },
    parts: [
      // The horizon, which stands still, and its line on to the left, across the sheet.
      {
        shape: ring(1.2, 1.045, "ivory", {
          thickness: 0.02,
          weight: 1.15,
          engravings: [
            { kind: "scale", from: 1.18, to: 1.125, ticks: 180, major: 15 },
            { kind: "rings", radii: [1.18, 1.125] },
          ],
        }),
        at: [0, 0, 0],
        tilt: [-Math.PI / 2, 0, 0],
      },
      {
        shape: line({ kind: "across", station: -4.4 }, "steel", {
          style: "axis",
          weight: 0.7,
          alpha: 0.42,
        }),
        at: [0, 0, 0],
      },
      {
        shape: ring(1.005, 0.93, "ivory", {
          thickness: 0.02,
          weight: 1.15,
          engravings: [
            { kind: "scale", from: 0.995, to: 0.958, ticks: 180, major: 15 },
            { kind: "rings", radii: [0.995] },
          ],
        }),
        at: [0, 0, 0],
        // The pole's height over the horizon is the latitude.
        spin: facing * (latitude - Math.PI / 2),
        bearing: slides,
        grip: { radius: 0.97, on: "rim" },
        children: [
          {
            shape: rod(2.24, 0.0075, "gilt"),
            at: [0, -1.12, 0],
            tilt: [-Math.PI / 2, 0, 0],
          },
          ...[1, -1].map((side): Part => ({ shape: body(0.026, "gilt"), at: [0, side * 1.12, 0] })),
          sphere,
        ],
      },
      { shape: body(0.105, "lapis"), at: [0, 0, 0] },
    ],
  };
}
