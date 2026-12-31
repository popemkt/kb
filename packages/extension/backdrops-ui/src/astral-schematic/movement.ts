/**
 * #1 Movement: a watch drawn apart along its arbor, as a drawing office
 * shows how one goes together. Everything on the arbor is one line of work:
 * the barrel's spring drives the lay shaft beside it, which turns the centre
 * wheel and its hands at the front and the escape wheel at the back, and
 * between them the plate that holds it all and the balance that times it.
 * It parts where the pointer is, and a tap closes it.
 */
import { polar, TICK_PERIOD, meshed } from "../astral-shared/clockwork";
import type { Variation } from "../scene/seed";
import type { Mechanism, Part } from "./schematic";
import { hourFigure, figuresOn } from "./figures";
import { arm, body, group, ink, line, ring, rod, star, tick, wheel } from "./parts";

/** Where each layer stands along the arbor, drawn apart and closed (the plate at 0, the eye's side up). */
const LAYERS = {
  tip: { open: 2.6, closed: 0.62 },
  seconds: { open: 2.2, closed: 0.56 },
  minutes: { open: 2.0, closed: 0.48 },
  hours: { open: 1.84, closed: 0.42 },
  dial: { open: 1.42, closed: 0.32 },
  centre: { open: 0.68, closed: 0.18 },
  plate: { open: 0, closed: 0 },
  balance: { open: -0.72, closed: -0.18 },
  escape: { open: -1.34, closed: -0.34 },
  barrel: { open: -2.02, closed: -0.5 },
  foot: { open: -2.5, closed: -0.62 },
} as const;
type Layer = keyof typeof LAYERS;

const on = (layer: Layer, x = 0, y = 0): Pick<Part, "at" | "closed"> => ({
  at: [x, y, LAYERS[layer].open],
  closed: { z: LAYERS[layer].closed },
});

/** A rod between two layers, at `x y`. */
const arbor = (from: Layer, to: Layer, radius: number, x = 0, y = 0): Part => ({
  shape: rod(LAYERS[to].open - LAYERS[from].open, radius, "steel"),
  at: [x, y, LAYERS[from].open],
  closed: { z: LAYERS[from].closed, length: LAYERS[to].closed - LAYERS[from].closed },
});

/** A jewel in its gilt setting, on whatever it is set in. */
const jewel = (radius: number, x = 0, y = 0): Part =>
  group(
    [
      { shape: ring(radius * 1.75, radius * 1.1, "gilt", { weight: 0.8 }), at: [0, 0, 0] },
      { shape: wheel(radius, "ruby", { thickness: 0.01, weight: 0.8 }), at: [0, 0, 0.004] },
    ],
    { at: [x, y, 0.034] },
  );

const HOURS = Array.from({ length: 12 }, (_, i) => hourFigure(i + 1));

/** The dial: a chapter ring, its middle open to the work behind it. */
const dial: Part = {
  ...on("dial"),
  grip: { radius: 1, on: "face" },
  shape: ring(1, 0.665, "ivory", {
    thickness: 0.035,
    weight: 1.25,
    engravings: [
      { kind: "scale", from: 0.975, to: 0.925, ticks: 60, major: 5 },
      { kind: "rings", radii: [0.975, 0.925, 0.7] },
    ],
  }),
  children: [{ shape: ink("ivory", figuresOn(HOURS, 0.812, 0.15)), at: [0, 0, 0.0185] }],
};

/** Where a hand points for a share of its turn: noon is up, and a clock's hands go the other way round from an angle. */
const clockwise = (turn: number) => Math.PI / 2 - turn * 2 * Math.PI;

/** The hands: hours and minutes in blued steel, a gilt needle for the seconds. */
function hands(vary: Variation): Part[] {
  const hour = vary.range("movement.hour", 0, 12);
  const hand = { ridged: true, tip: 0.08, thickness: 0.014 } as const;
  return [
    {
      ...on("hours"),
      shape: arm(0.56, 0.12, "blued", { ...hand, tail: 0.13 }),
      spin: clockwise(hour / 12),
    },
    {
      ...on("minutes"),
      shape: arm(0.88, 0.09, "blued", { ...hand, tail: 0.17 }),
      spin: clockwise(hour % 1),
    },
    {
      ...on("seconds"),
      shape: arm(0.93, 0.03, "gilt", { tail: 0.3, tip: 0.4, thickness: 0.01 }),
      spin: clockwise(vary.range("movement.second", 0, 1)),
      drive: tick(-1),
      children: [{ shape: ring(0.055, 0.03, "gilt", { weight: 0.8 }), at: [-0.24, 0, 0.004] }],
    },
  ];
}

/** Any wheel of the train is worked as its crown would be: it winds the spring. */
const WOUND = { kind: "wind" } as const;

/** The going train, back to front: the barrel, the lay shaft beside the arbor (`beside`, its angle), the wheel that lets the escape wheel on and the one that carries the hands. */
function train(vary: Variation, beside: number): Part[] {
  // The centre wheel and the barrel are alike, and each drives or is driven by the lay shaft's pinion.
  const centre = {
    at: on("centre").at,
    radius: 0.66,
    teeth: 72,
    spin: vary.phase("movement.centre"),
  };
  const pinion = meshed(centre, -0.5, { radius: 0.165, teeth: 18 }, beside);
  const [x, y] = pinion.at;
  // The lay shaft's wheel lets the escape wheel on by a tooth a tick.
  const lay = { at: on("escape", x, y).at, radius: 0.495, teeth: 54, spin: pinion.spin };
  const escape = meshed(lay, pinion.ratio, { radius: 0.33, teeth: 36 }, beside + Math.PI);
  return [
    {
      ...on("barrel"),
      shape: wheel(0.66, "gilt", {
        teeth: 72,
        thickness: 0.17,
        weight: 1.1,
        engravings: [
          { kind: "spiral", from: 0.16, to: 0.5, coils: 7 },
          { kind: "rings", radii: [0.56, 0.12] },
        ],
      }),
      spin: centre.spin,
      drive: tick(-0.5),
      bearing: WOUND,
      grip: { radius: 0.66, on: "face" },
      hidden: true,
    },
    {
      ...on("barrel", x, y),
      shape: wheel(0.165, "steel", { teeth: 18, thickness: 0.12 }),
      spin: pinion.spin,
      drive: tick(pinion.ratio),
    },
    {
      ...on("escape", x, y),
      shape: wheel(lay.radius, "steel", { teeth: 54, spokes: 5, spoke: 0.08 }),
      spin: lay.spin,
      drive: tick(pinion.ratio),
      bearing: WOUND,
      grip: { radius: lay.radius, on: "rim" },
      hidden: true,
    },
    {
      ...on("escape"),
      shape: wheel(0.33, "steel", { teeth: 36 }),
      spin: escape.spin,
      drive: tick(escape.ratio),
      children: [
        {
          shape: wheel(0.3, "gilt", {
            teeth: 20,
            hooked: true,
            spokes: 4,
            rim: 0.8,
            thickness: 0.03,
          }),
          at: [0, 0, 0.13],
        },
      ],
    },
    arbor("barrel", "centre", 0.022, x, y),
    {
      ...on("centre"),
      shape: wheel(centre.radius, "gilt", { teeth: 72, spokes: 5, weight: 1.1 }),
      spin: centre.spin,
      drive: tick(-0.5),
      bearing: WOUND,
      grip: { radius: centre.radius, on: "rim" },
      hidden: true,
    },
    {
      ...on("centre", x, y),
      shape: wheel(0.165, "steel", { teeth: 18, thickness: 0.12 }),
      spin: pinion.spin,
      drive: tick(pinion.ratio),
    },
  ];
}

/** The balance and its blued hairspring, swinging a little off the tick. */
function balance(vary: Variation): Part {
  const swing = TICK_PERIOD * 2 * vary.range("movement.beat", 1.04, 1.09);

  return {
    ...on("balance"),
    shape: { kind: "group" },
    children: [
      {
        shape: wheel(0.6, "gilt", {
          spokes: 3,
          rim: 0.88,
          spoke: 0.055,
          weight: 1.1,
          thickness: 0.045,
        }),
        at: [0, 0, 0],
        drive: { kind: "swing", amplitude: 1.15, period: swing },
        hidden: true,
      },
      {
        shape: ring(0.37, 0.05, "blued", {
          weight: 0.01,
          engravings: [{ kind: "spiral", from: 0.07, to: 0.36, coils: 7 }],
        }),
        at: [0, 0, 0.07],
        drive: { kind: "swing", amplitude: 0.36, period: swing },
      },
      jewel(0.05),
    ],
  };
}

/** The plate that holds it, a bearing for the arbor and one for the lay shaft (at `beside`) set in it. */
const plate = (beside: number): Part => ({
  ...on("plate"),
  shape: wheel(0.99, "ivory", {
    spokes: 3,
    hub: 0.34,
    rim: 0.7,
    spoke: 0.2,
    thickness: 0.06,
    engravings: [
      { kind: "rings", radii: [0.955, 0.72, 0.3] },
      { kind: "stripes", to: 0.955, pitch: 0.085, angle: -beside },
    ],
  }),
  spin: beside,
  children: [
    jewel(0.055),
    jewel(0.048, 0.825),
    ...[2, 4].map(
      (k): Part => ({
        shape: body(0.03, "gilt"),
        at: polar(0.825, (k * Math.PI) / 3, 0.034),
      }),
    ),
  ],
});

export function movement(vary: Variation): Mechanism {
  const beside = vary.range("movement.beside", -1.86, -1.3);
  return {
    variant: "movement",
    unit: 0.292,
    panel: { x: 0.09, y: 0.33, scale: 0.57 },
    wide: { x: 0.8, y: 0.44, scale: 1 },
    // The arbor runs up and away to the right: the near end stands by the page's words, the far one leaves them.
    lean: [0.3, -0.9, 0],
    drift: { yaw: 0.035, pitch: 0.03, period: 70, follow: 0.05 },
    recede: { from: 0.1, over: 1.7, by: 0.55 },
    pool: { at: [0.02, -0.02], across: 1.15, up: 0.5 },
    stack: { part: 0.2, reach: 0.55 },
    parts: [
      // The arbor's own axis, past everything on it.
      {
        at: [0, 0, -2.9],
        shape: line({ kind: "to", to: [0, 0, 5.55] }, "steel", { style: "axis", alpha: 0.75 }),
      },
      arbor("foot", "centre", 0.026),
      arbor("dial", "tip", 0.02),
      ...train(vary, beside),
      balance(vary),
      plate(beside),
      { ...dial, bearing: WOUND },
      ...hands(vary),
      { ...on("tip"), shape: star(0.3, "ivory", { hub: true, across: 0.6 }) },
    ],
  };
}
