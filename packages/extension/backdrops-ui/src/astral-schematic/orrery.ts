/**
 * #2 Orrery: a planetary machine, and what it says. Each planet stands on
 * an arm from its own tube of the column, and each tube carries a wheel
 * that a cone of wheels on the lay shaft drives, so the periods are the
 * teeth's and to turn one planet is to turn them all, on or back. The sheet
 * to its left is the same motion seen from the side and written down, the
 * ephemeris; the same shaft feeds it, so it runs on and back with them.
 */
import { polar, meshed } from "../astral-shared/clockwork";
import { TAU } from "../scene/math";
import type { Variation } from "../scene/seed";
import type { Mechanism, Metal, Part } from "./schematic";
import { SIGNS, figuresOn } from "./figures";
import { arm, body, group, hoop, ink, line, ring, rod, star, wheel } from "./parts";

/** A planet: its orbit, its size, its metal, and the teeth that carry it (its tube's wheel and the lay shaft's). */
interface Planet {
  readonly orbit: number;
  readonly radius: number;
  readonly metal: Metal;
  readonly teeth: readonly [own: number, lay: number];
  /** What goes with it: the home planet has the moon, and the sheet's strongest line; the outermost its ring. */
  readonly has?: "moon" | "ring";
}

/** The column's wheels and the lay shaft's mesh at one distance, so each pair's teeth come to the same sum. */
const PLANETS: readonly Planet[] = [
  { orbit: 0.27, radius: 0.026, metal: "pearl", teeth: [18, 46] },
  { orbit: 0.42, radius: 0.04, metal: "gilt", teeth: [24, 40] },
  { orbit: 0.59, radius: 0.052, metal: "blued", teeth: [30, 34], has: "moon" },
  { orbit: 0.77, radius: 0.034, metal: "ruby", teeth: [38, 26] },
  { orbit: 1, radius: 0.074, metal: "gilt", teeth: [46, 18], has: "ring" },
];
/** Where the pens meet the sheet. */
const SHEET = -1.16;
/** How far a line stops short of the globe that rides it. */
const CLEAR = 0.022;
/** Between the column and the lay shaft. */
const BETWEEN = 0.36;
/** The lay shaft's turn (radians a second). */
const WORK = TAU / 64;

/** Where a planet's wheel and arm stand on the column, under the orbits' plane. */
const level = (i: number) => -0.16 - 0.072 * i;
const FOOT = -0.66;

/** The home planet's moon, on a ring of its own. */
const moon = (vary: Variation): Part =>
  group(
    [
      {
        shape: line({ kind: "ring", radius: 0.115, clear: 0.03 }, "steel", { weight: 0.6 }),
        at: [0, 0, 0],
      },
      { shape: body(0.018, "pearl"), at: [0.115, 0, 0] },
    ],
    {
      spin: vary.phase("orrery.moon"),
      drive: { kind: "turn", rate: WORK * 7, ratio: 7 },
    },
  );

/** The outermost's ring. */
const outerRing: Part = {
  shape: ring(0.135, 0.1, "ivory", { thickness: 0.002, weight: 0.7 }),
  at: [0, 0, 0],
  tilt: [0.42, 0.16, 0],
};

/** A planet and what it is: its globe, its pen and the line that carries its height to the sheet. */
const globe = ({ radius, metal, has }: Planet, moonOf: Part): Part[] => [
  { shape: body(radius, metal), at: [0, 0, 0] },
  { shape: { kind: "pen", metal, alpha: has === "moon" ? 0.95 : 0.6 }, at: [0, 0, 0] },
  {
    shape: line({ kind: "across", station: SHEET }, metal, {
      style: "dot",
      weight: 0.7,
      alpha: 0.42,
    }),
    at: [0, 0, 0],
  },
  ...(has === undefined ? [] : [{ moon: moonOf, ring: outerRing }[has]]),
];

/** The `i`th planet from `start` on its orbit: its wheel on the column, the lay shaft's (at `aside`) that drives it, and its arm. */
function geared(planet: Planet, i: number, aside: number, start: number, moonOf: Part): Part {
  const { orbit, radius } = planet;
  const [own, lay] = planet.teeth;
  const module = BETWEEN / (own + lay);
  const tube = { at: [0, 0, level(i)] as const, radius: own * module, teeth: own, spin: 0 };
  const layWheel = meshed(tube, 1, { radius: lay * module, teeth: lay }, aside);
  const ratio = lay / own;
  const drive = { kind: "turn", rate: WORK * ratio, ratio } as const;
  const foot = level(i) + 0.03;
  return group([
    {
      shape: wheel(tube.radius, i % 2 === 0 ? "gilt" : "ivory", {
        teeth: own,
        thickness: 0.03,
        weight: 0.85,
        engravings: [{ kind: "rings", radii: [tube.radius * 0.62] }],
      }),
      at: tube.at,
      drive,
    },
    {
      shape: wheel(lay * module, "steel", { teeth: lay, thickness: 0.03, weight: 0.85 }),
      at: layWheel.at,
      spin: layWheel.spin,
      drive: { kind: "turn", rate: -WORK, ratio: -1 },
    },
    group(
      [
        {
          // Its orbit goes round with it, so it breaks where the planet is.
          shape: line({ kind: "ring", radius: orbit, clear: radius + CLEAR }, "ivory", {
            weight: 0.95,
          }),
          at: [0, 0, 0],
        },
        { shape: arm(orbit, 0.02, "gilt", { thickness: 0.012 }), at: [0, 0, foot] },
        // Up to the planet's underside.
        { shape: rod(-foot - radius * 0.6, 0.006, "gilt"), at: [orbit, 0, foot] },
        group(globe(planet, moonOf), { at: [orbit, 0, 0] }),
      ],
      {
        spin: start,
        drive,
        bearing: { kind: "coast", ratio, drag: 2.1, gain: 1.15, kick: 0.9 },
        grip: { radius: orbit, on: "rim" },
      },
    ),
  ]);
}

export function orrery(vary: Variation): Mechanism {
  const aside = vary.range("orrery.aside", -0.9, -0.35);
  const places = vary.stream("orrery.places");
  // Planets begin well apart, and none behind another.
  const first = places.range(0, TAU);
  const [lx, ly] = polar(BETWEEN, aside);
  return {
    variant: "orrery",
    unit: 0.5,
    panel: { x: 0.2, y: 0.3, scale: 0.6 },
    wide: { x: 0.74, y: 0.335, scale: 1 },
    lean: [
      -Math.PI / 2 + vary.range("orrery.above", 0.36, 0.44),
      0,
      vary.range("orrery.turn", -0.05, 0.05),
    ],
    drift: { yaw: 0, pitch: 0.035, period: 80, follow: 0.07 },
    recede: { from: 0.05, over: 1.1, by: 0.55 },
    pool: { at: [-0.12, -0.03], across: 1.25, up: 0.48 },
    beside: 0.45,
    ephemeris: {
      station: SHEET,
      length: 3.6,
      roller: 0.53,
      drive: { kind: "turn", rate: WORK, ratio: 1 },
    },
    parts: [
      // The base: the year's ring, and the two shafts standing in it.
      {
        shape: ring(0.62, 0.47, "ivory", {
          thickness: 0.03,
          weight: 1.1,
          engravings: [
            { kind: "scale", from: 0.6, to: 0.565, ticks: 120, major: 10 },
            { kind: "rings", radii: [0.6, 0.565] },
          ],
        }),
        at: [0, 0, FOOT],
        spin: vary.phase("orrery.year"),
        children: [{ shape: ink("ivory", figuresOn(SIGNS, 0.517, 0.06)), at: [0, 0, 0.016] }],
      },
      { shape: rod(-FOOT, 0.014, "ivory"), at: [0, 0, FOOT] },
      { shape: rod(-FOOT - 0.06, 0.011, "steel"), at: [lx, ly, FOOT] },
      {
        shape: line({ kind: "to", to: [0, 0, 1.12] }, "steel", { style: "axis", alpha: 0.8 }),
        at: [0, 0, FOOT - 0.12],
      },
      ...PLANETS.map((planet, i) =>
        geared(planet, i, aside, first + i * TAU * 0.382 + places.range(-0.25, 0.25), moon(vary)),
      ),
      { shape: hoop(0.034, 0.05, "gilt", { weight: 0.8 }), at: [0, 0, -0.07] },
      { shape: star(0.2, "ivory", { hub: true, across: 0.66 }), at: [0, 0, 0] },
      // The line the sheet is ruled on: the sun's own height.
      {
        shape: line({ kind: "across", station: SHEET - 3.4 }, "steel", {
          style: "axis",
          weight: 0.7,
          alpha: 0.5,
        }),
        at: [0, 0, 0],
      },
    ],
  };
}
