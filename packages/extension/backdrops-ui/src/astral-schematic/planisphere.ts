/**
 * #3 Planisphere: an astrolabe, driven as an astronomical clock drives one.
 * The plate is a latitude's own sky (its horizon, and the lines of altitude
 * and azimuth over it), the rete turning over it the year's stars where
 * they stand, on the zodiac's ring; a star lights as it rises over the
 * horizon and goes out as it sets. Beside it the same instrument seen edge
 * on, its layers a little apart, each at the height the lines from the face
 * carry over. A tap brings the next sign round.
 */
import { TAU } from "../scene/math";
import type { Variation } from "../scene/seed";
import { meshed } from "../astral-shared/clockwork";
import type { Mechanism, Part } from "./schematic";
import { SIGNS, figureAt, hourFigure, figuresOn } from "./figures";
import { ECLIPTIC, almucantar, chart, sunAt } from "./heavens";
import { arm, body, group, ink, line, ring, star, tick, wheel } from "./parts";

/** The plate's edge, the tropic of Capricorn, on the instrument (its limb is 1). */
const PLATE = 0.84;
/** The zodiac's ring on the rete, from its circle in. */
const ZODIAC = 0.1;

/** How large a star is drawn, by its magnitude. */
const starSize = (magnitude: number) => 0.018 + 0.0115 * Math.max(0, 3.4 - magnitude) ** 1.15;

const scaled = ([x, y]: readonly [number, number]): readonly [number, number] => [
  x * PLATE,
  y * PLATE,
];

/** The rete's sky: the figures' lines, and the stars at their ends. */
function sky(): Part[] {
  const { stars, links } = chart();
  return [
    ...links.map(([from, to]): Part => {
      const [[x0, y0], [x1, y1]] = [scaled(from), scaled(to)];
      return {
        shape: line({ kind: "to", to: [x1 - x0, y1 - y0, 0] }, "ivory", {
          weight: 0.75,
          alpha: 0.7,
        }),
        at: [x0, y0, 0],
        sky: true,
      };
    }),
    ...stars.map(({ at, magnitude }): Part => {
      const [x, y] = scaled(at);
      return {
        shape: star(starSize(magnitude), magnitude < 0.6 ? "ice" : "ivory", { across: 0.8 }),
        at: [x, y, 0.004],
        sky: true,
      };
    }),
  ];
}

/** The zodiac's ring, divided along the sun's own road, so its signs crowd toward Cancer as the sky's do. */
function zodiac(): Part {
  const [cx, cy] = scaled(ECLIPTIC.at);
  const radius = ECLIPTIC.radius * PLATE;
  /** The ring at the sun's `longitude`: its direction from the ring's centre. */
  const toward = (longitude: number) => {
    const [x, y] = scaled(sunAt(longitude));
    return Math.atan2(y - cy, x - cx);
  };
  const cut = (longitude: number, from: number, to: number, width: number) => {
    const t = toward(longitude);
    return {
      width,
      points: [from, to].map((r) => [r * Math.cos(t), r * Math.sin(t)] as const),
    };
  };
  const strokes = [
    ...Array.from({ length: 72 }, (_, i) =>
      cut(
        (i / 72) * TAU,
        radius,
        radius - (i % 6 === 0 ? ZODIAC : 0.02),
        i % 6 === 0 ? 0.008 : 0.005,
      ),
    ),
    ...SIGNS.flatMap((sign, i) => {
      const t = toward(((i + 0.5) / 12) * TAU);
      const r = radius - ZODIAC * 0.6;
      return figureAt(sign, [r * Math.cos(t), r * Math.sin(t)], 0.056, t);
    }),
  ];
  return {
    shape: ring(radius, radius - ZODIAC, "gilt", {
      weight: 1.1,
      engravings: [{ kind: "rings", radii: [radius - 0.022] }],
    }),
    at: [cx, cy, 0],
    children: [{ shape: ink("gilt", strokes), at: [0, 0, 0.007] }],
  };
}

/** A layer of the edge view: a disc of `radius` about its part, or a rule to `to`, seen at `station`. */
const edge = (
  station: number,
  radius: number,
  metal: "ivory" | "steel" | "gilt",
  rest: { weight?: number; to?: readonly [number, number, number] } = {},
): Part => ({
  shape: line({ kind: "edge", station, radius, to: rest.to }, metal, { weight: rest.weight ?? 1 }),
  at: [0, 0, 0],
});
const across = (station: number, alpha: number): Part => ({
  shape: line({ kind: "across", station }, "steel", { style: "dot", weight: 0.7, alpha }),
  at: [0, 0, 0],
});

/** The edge view's layers, from the wheel at the back to the rule at the front. */
const VIEW = {
  wheel: -1.5,
  limb: -1.54,
  plate: -1.59,
  rete: -1.65,
  rule: -1.71,
  nose: -1.78,
} as const;

const HOURS = Array.from({ length: 24 }, (_, i) => hourFigure((i % 12) + 1));

/** The limb: the day's hours, twice twelve. */
const limb: Part = {
  shape: ring(1, PLATE, "ivory", {
    thickness: 0.03,
    weight: 1.3,
    engravings: [
      { kind: "scale", from: 0.985, to: 0.95, ticks: 96, major: 4 },
      { kind: "rings", radii: [0.985, 0.95] },
    ],
  }),
  at: [0, 0, 0],
  children: [
    { shape: ink("ivory", figuresOn(HOURS, 0.895, 0.066)), at: [0, 0, 0.016] },
    edge(VIEW.limb, 1, "ivory", { weight: 1.6 }),
  ],
};

/** How far the rule reaches, either way. */
const RULE = 0.985;
/** The rule, along x: `sun` out from the pole is the sun's place for the date, and its two ends are carried over to the edge view. */
const rule = (sun: number): Part =>
  group(
    [
      {
        shape: arm(RULE, 0.034, "gilt", {
          tail: RULE,
          tip: 1,
          ridged: false,
          thickness: 0.01,
          weight: 0.9,
        }),
        at: [0, 0, 0],
      },
      { shape: body(0.05, "gilt"), at: [sun, 0, 0.02] },
      group(
        [
          across(VIEW.rule, 0.6),
          edge(VIEW.rule, 0, "gilt", { weight: 1.4, to: [-2 * RULE, 0, 0] }),
        ],
        {
          at: [RULE, 0, 0],
        },
      ),
      group([across(VIEW.rule, 0.6)], { at: [-RULE, 0, 0] }),
    ],
    { at: [0, 0, 0.12] },
  );

export function planisphere(vary: Variation): Mechanism {
  const latitude = (vary.range("planisphere.latitude", 43, 52) * Math.PI) / 180;
  const horizon = almucantar(latitude, 0);
  const date = vary.phase("planisphere.date");
  const sun = scaled(sunAt(date));
  const noon = Math.atan2(sun[1], sun[0]);
  // The evening's sky, some hours after noon: the sun is low in the west or under it.
  const hour = vary.range("planisphere.hour", 0.55, 2.2);
  const wheelRound = {
    at: [0, 0, -0.05] as const,
    radius: 1.035,
    teeth: 216,
    spin: Math.PI / 2 - noon - hour,
  };
  // Clockwise, as the sky seen on a plate hung south up: a sixth of a tick's step.
  const ratio = -1 / 6;
  const driver = meshed(
    wheelRound,
    ratio,
    { radius: (1.035 * 40) / 216, teeth: 40 },
    vary.range("planisphere.driver", 2.3, 2.62),
  );
  const turning = { spin: wheelRound.spin, drive: tick(ratio) } as const;
  return {
    variant: "planisphere",
    unit: 0.334,
    panel: { x: 0.24, y: 0.335, scale: 0.68 },
    wide: { x: 0.93, y: 0.405, scale: 1 },
    lean: [0.02, -0.03, 0],
    drift: { yaw: 0.05, pitch: 0.035, period: 80, follow: 0.12 },
    recede: { from: 0.3, over: 1, by: 0 },
    pool: { at: [-0.12, -0.01], across: 1.05, up: 0.5 },
    horizon: { at: scaled(horizon.at), radius: horizon.radius * PLATE },
    parts: [
      {
        shape: wheel(wheelRound.radius, "steel", {
          teeth: wheelRound.teeth,
          thickness: 0.02,
          weight: 0.8,
        }),
        at: wheelRound.at,
        ...turning,
        bearing: { kind: "coast", ratio, drag: 4.4, gain: 1.3, kick: -TAU / 12 },
        grip: { radius: 1.035, on: "face" },
      },
      {
        shape: wheel((1.035 * 40) / 216, "gilt", {
          teeth: 40,
          spokes: 5,
          hub: 0.24,
          thickness: 0.02,
          weight: 0.9,
        }),
        at: driver.at,
        spin: driver.spin,
        drive: tick(driver.ratio),
        children: [edge(VIEW.wheel, (1.035 * 40) / 216, "gilt")],
      },
      limb,
      {
        shape: wheel(PLATE, "lapis", {
          thickness: 0.012,
          engravings: [{ kind: "tympan", latitude, radius: PLATE }],
        }),
        at: [0, 0, 0.004],
        children: [edge(VIEW.plate, PLATE, "steel")],
      },
      group(
        [
          ...sky(),
          zodiac(),
          group([edge(VIEW.rete, ECLIPTIC.radius * PLATE, "gilt")], {
            at: [...scaled(ECLIPTIC.at), 0],
          }),
        ],
        { at: [0, 0, 0.07], ...turning },
      ),
      { ...rule(Math.hypot(...sun)), spin: wheelRound.spin + noon, drive: turning.drive },
      {
        shape: line({ kind: "across", station: VIEW.nose - 0.16 }, "steel", {
          style: "axis",
          weight: 0.8,
          alpha: 0.85,
        }),
        at: [0, 0, 0.05],
      },
      { shape: wheel(0.045, "gilt", { thickness: 0.02 }), at: [0, 0, 0.14] },
      { shape: star(0.115, "ivory", { hub: true, across: 0.8 }), at: [0, 0, 0.17] },
    ],
  };
}
