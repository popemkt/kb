/**
 * Astral's compositions as data (`astral.ts` says what a part is): each
 * returns the parts of its instrument, composed anew from the load's
 * variation, within what its picture allows. Movement, Orrery and
 * Armillary are made for a dark page, Planisphere for a light one; each is
 * drawn in either look (`astral-shader.ts`).
 */
import { TAU } from "../scene/math";
import type { Variation } from "../scene/seed";
import {
  TICK_PERIOD,
  meshed,
  type ArmShape,
  type AstralVariant,
  type Constellation,
  type Drive,
  type GroupShape,
  type Mechanism,
  type Metal,
  type Part,
  type StarShape,
  type StarTone,
  type Train,
  type Vec3,
  type WheelShape,
} from "./astral.ts";

const wheel = (
  radius: number,
  metal: Metal,
  rest: Partial<Omit<WheelShape, "kind" | "radius" | "metal">> = {},
): WheelShape => ({
  kind: "wheel",
  radius,
  inner: 0,
  teeth: 0,
  spokes: 0,
  thickness: 0.04,
  metal,
  engravings: [],
  ...rest,
});

const star = (
  size: number,
  tone: StarTone,
  rest: Partial<Omit<StarShape, "kind" | "size" | "tone">> = {},
): StarShape => ({ kind: "star", size, tone, across: 0.6, angle: 0, ...rest });

const arm = (
  length: number,
  width: number,
  metal: Metal,
  rest: Partial<Omit<ArmShape, "kind" | "length" | "width" | "metal">> = {},
): ArmShape => ({ kind: "arm", length, width, metal, tail: 0, thickness: 0.016, ...rest });

const tick = (ratio: number, every = 1, train: Train = "main"): Drive => ({
  kind: "tick",
  train,
  ratio,
  every,
});

const GROUP: GroupShape = { kind: "group" };

const polar = (r: number, angle: number, z = 0): Vec3 => [
  r * Math.cos(angle),
  r * Math.sin(angle),
  z,
];

/**
 * Constellation figures, a unit across with y up: each star x y and its
 * long spike, and the links between them. The net is Movement's concept
 * picture's own.
 */
const FIGURES = {
  net: {
    stars: [
      [-0.5, 0.12, 0.057],
      [-0.185, 0.25, 0.039],
      [0.13, 0.093, 0.074],
      [0.391, 0.207, 0.035],
      [0.5, -0.12, 0.048],
      [0.174, -0.25, 0.033],
      [-0.152, -0.196, 0.043],
    ],
    links: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
      [5, 6],
      [6, 2],
    ],
  },
  dipper: {
    stars: [
      [-0.5, 0.16, 0.04],
      [-0.3, 0.2, 0.035],
      [-0.12, 0.13, 0.05],
      [0.04, 0.06, 0.04],
      [0.08, -0.15, 0.05],
      [0.45, -0.2, 0.065],
      [0.5, 0.04, 0.045],
    ],
    links: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
      [5, 6],
      [6, 3],
    ],
  },
  swan: {
    stars: [
      [0, 0.3, 0.065],
      [0, 0.08, 0.045],
      [-0.04, -0.12, 0.035],
      [0.02, -0.32, 0.05],
      [-0.42, 0.16, 0.04],
      [0.4, -0.02, 0.045],
    ],
    links: [
      [0, 1],
      [1, 2],
      [2, 3],
      [4, 1],
      [1, 5],
    ],
  },
  lyre: {
    stars: [
      [-0.38, 0.27, 0.08],
      [-0.19, 0.18, 0.036],
      [-0.22, -0.1, 0.042],
      [0.24, -0.28, 0.045],
      [0.31, 0.02, 0.05],
      [-0.04, 0.31, 0.03],
    ],
    links: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 1],
      [1, 5],
      [5, 0],
    ],
  },
  hunter: {
    stars: [
      [-0.33, 0.315, 0.06],
      [0.19, 0.34, 0.048],
      [-0.14, -0.02, 0.037],
      [0, 0.03, 0.043],
      [0.132, 0.072, 0.034],
      [-0.26, -0.32, 0.048],
      [0.31, -0.27, 0.066],
      [-0.13, 0.416, 0.023],
    ],
    links: [
      [0, 7],
      [7, 1],
      [1, 4],
      [4, 3],
      [3, 2],
      [2, 0],
      [2, 5],
      [5, 6],
      [6, 4],
    ],
  },
  crown: {
    stars: [
      [-0.5, 0.12, 0.045],
      [-0.25, -0.1, 0.04],
      [0, 0.06, 0.065],
      [0.24, -0.12, 0.04],
      [0.5, 0.14, 0.05],
    ],
    links: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
    ],
  },
} as const satisfies Record<string, Constellation>;

/**
 * A figure in the sky, centred `at` from the hero and `span` across (the
 * instrument's units), facing either way by the load's variation.
 */
function skyConstellation(
  vary: Variation,
  variant: AstralVariant,
  figure: Constellation,
  at: readonly [number, number],
  span: number,
): Constellation {
  const facing = vary.sign(`${variant}.constellation`);
  return {
    stars: figure.stars.map(
      ([x, y, size]): Vec3 => [at[0] + facing * x * span, at[1] + y * span, size * span],
    ),
    links: figure.links,
  };
}

/**
 * A far train, deep behind the instrument and lost in its haze: three
 * wheels that rest, and now and then engage and turn a while.
 */
function farTrain(vary: Variation, at: Vec3): Part[] {
  const a = { at, radius: 0.62, teeth: 64, spin: vary.phase("far.spin") };
  const b = meshed(a, 1, { radius: 0.28, teeth: 29 }, vary.range("far.b", 0.2, 1.1));
  const c = meshed(
    { at: b.at, radius: 0.28, teeth: 29, spin: b.spin },
    b.ratio,
    { radius: 0.4, teeth: 41 },
    vary.range("far.c", 1.9, 2.7),
  );
  const far = (radius: number, teeth: number, spokes: number) =>
    wheel(radius, "champagne", { teeth, spokes, inner: 0, thickness: 0.05 });
  return [
    {
      shape: far(a.radius, a.teeth, 5),
      at: a.at,
      spin: a.spin,
      drive: tick(1, 1, "far"),
    },
    { shape: far(0.28, 29, 4), at: b.at, spin: b.spin, drive: tick(b.ratio, 1, "far") },
    { shape: far(0.4, 41, 5), at: c.at, spin: c.spin, drive: tick(c.ratio, 1, "far") },
  ];
}

/** The dial: an engraved plate, its rings and scale, twelve star indices. */
function setting(at: Vec3, radius: number, stone: Metal): Part {
  return {
    shape: wheel(radius, "gilt", {
      thickness: 0.018,
      engravings: [{ kind: "rings", radii: [radius * 0.82] }],
    }),
    at,
    children: [
      {
        shape: wheel(radius * 0.62, stone, {
          thickness: 0.012,
          engravings: [{ kind: "phase", radius: radius * 0.62 }],
        }),
        at: [0, 0, 0.017],
      },
    ],
  };
}

function dial(vary: Variation): Part {
  const rings = vary.pick("movement.rings", [1, 2, 3] as const);
  const dialRings = Array.from({ length: rings }, (_, i) => 0.74 - i * (0.3 / rings));
  return {
    grip: { kind: "wind", radius: 1 },
    shape: wheel(1, "plate", {
      thickness: 0.05,
      engravings: [
        {
          kind: "guilloche",
          from: 0.12,
          to: 0.62,
          lines: 10,
          petals: vary.pick("movement.petals", [72, 96, 120] as const),
        },
        { kind: "scale", from: 0.89, to: 0.98, ticks: 180, major: 5 },
        { kind: "rings", radii: [0.98, 0.96, 0.89, 0.85, ...dialRings] },
        { kind: "lozenges", radius: 0.8, count: 60, size: 0.024 },
      ],
    }),
    at: [0, 0, 0],
    children: Array.from({ length: 12 }, (_, i): Part => {
      const t = Math.PI / 2 - (i * TAU) / 12;
      const big = i % 3 === 0;
      return {
        shape: star(big ? 0.07 : 0.04, "champagne", { angle: t - Math.PI / 2, across: 0.45 }),
        at: polar(0.8, t, 0.03),
      };
    }),
  };
}

/** The ecliptic: an eccentric ring with its own fine scale, turning back by quarter ticks. */
function ecliptic(vary: Variation): Part {
  return {
    shape: wheel(0.555, "champagne", {
      inner: 0.51,
      thickness: 0.018,
      engravings: [{ kind: "scale", from: 0.52, to: 0.55, ticks: 144, major: 12 }],
    }),
    at: polar(
      vary.range("movement.ecc", 0.13, 0.2),
      vary.range("movement.eccAngle", 0.5, 1.4),
      0.04,
    ),
    drive: tick(-0.25, 4),
  };
}

/** The rete: open-work pointers carrying star tips, jumping every fourth tick. */
function rete(vary: Variation): Part {
  const pointers = vary.pick("movement.pointers", [5, 6, 7, 8] as const);
  const draw = vary.stream("movement.rete");
  const children: Part[] = [
    { shape: wheel(0.3, "champagne", { inner: 0.27, thickness: 0.02 }), at: [0, 0, 0] },
  ];
  const iceAt = draw.int(0, pointers - 1);
  for (let i = 0; i < pointers; i++) {
    const a = (i / pointers) * TAU + draw.range(-0.25, 0.25);
    const r = draw.range(0.52, 0.76);
    children.push({
      shape: arm(r - 0.27, 0.018, "champagne", { thickness: 0.012 }),
      at: polar(0.27, a, 0),
      spin: a,
      children: [
        {
          shape: star(draw.range(0.05, 0.085), i === iceAt ? "ice" : "champagne", { across: 0.55 }),
          at: [r - 0.27, 0, 0.01],
        },
      ],
    });
  }
  return {
    shape: GROUP,
    at: [0, 0, 0.07],
    spin: vary.phase("movement.reteSpin"),
    drive: tick(1, 4),
    children,
  };
}

/** A sub-dial with its own hand, ticking every tick. */
function subDial(vary: Variation): Part {
  return {
    shape: wheel(0.195, "plate", {
      thickness: 0.03,
      engravings: [
        { kind: "scale", from: 0.15, to: 0.185, ticks: 60, major: 5 },
        { kind: "rings", radii: [0.19, 0.12] },
      ],
    }),
    at: polar(0.7, vary.range("movement.sub", -1.35, -0.75), 0.06),
    children: [
      {
        shape: arm(0.16, 0.021, "silver", { tail: 0.04 }),
        at: [0, 0, 0.025],
        spin: vary.phase("movement.subHand"),
        drive: tick(-1),
      },
      { shape: star(0.03, "champagne"), at: [0, 0, 0.04] },
    ],
  };
}

/** The train behind: a great crown wheel low left, a wheel meshing above it, a third deeper. */
function crownTrain(vary: Variation): Part[] {
  const teeth = vary.pick("movement.crown", [84, 96, 108] as const);
  const radius = 1.09;
  const crown = {
    at: polar(
      vary.range("movement.crownR", 1.31, 1.52),
      vary.range("movement.crownA", 3.29, 3.47),
      -0.127,
    ),
    radius,
    teeth,
    spin: vary.phase("movement.crownSpin"),
  };
  const ratio = 0.44;
  const second = { radius: (radius * 48) / teeth, teeth: 48 };
  const two = meshed(crown, ratio, second, vary.range("movement.two", 1.48, 1.58));
  const third = { radius: (radius * 36) / teeth, teeth: 36 };
  const three = meshed(crown, ratio, third, vary.range("movement.three", 2.33, 2.47));
  return [
    {
      shape: wheel(radius, "gilt", {
        teeth,
        spokes: 5,
        thickness: 0.05,
        engravings: [{ kind: "cotes" }, { kind: "rings", radii: [0.99, 1.033] }],
      }),
      grip: { kind: "wind", radius: crown.radius },
      at: crown.at,
      spin: crown.spin,
      drive: tick(ratio),
      children: [setting([0, 0, 0.04], 0.104, "ruby")],
    },
    {
      shape: wheel(second.radius, "champagne", { teeth: 48, spokes: 5, thickness: 0.05 }),
      at: two.at,
      spin: two.spin,
      drive: tick(two.ratio),
      children: [{ shape: star(0.05, "ice"), at: [0, 0, 0.05] }],
    },
    {
      shape: wheel(third.radius, "champagne", { teeth: 36, spokes: 4, thickness: 0.05 }),
      at: three.at,
      spin: three.spin,
      drive: tick(three.ratio),
    },
  ];
}

/** The balance and its hairspring, swinging a little slower than two ticks, so they drift in and out of phase. */
function balance(vary: Variation): Part {
  const swing = TICK_PERIOD * 2 * vary.range("movement.beat", 1.04, 1.09);
  return {
    shape: GROUP,
    at: [
      vary.range("movement.balX", -1.17, -1.07),
      vary.range("movement.balY", -0.66, -0.52),
      0.16,
    ],
    children: [
      {
        shape: wheel(0.46, "gilt", {
          spokes: 3,
          thickness: 0.035,
          engravings: [{ kind: "rings", radii: [0.443] }],
        }),
        at: [0, 0, 0],
        drive: { kind: "swing", amplitude: 1.1, period: swing },
      },
      {
        shape: wheel(0.419, "blued", {
          thickness: 0.012,
          engravings: [{ kind: "spiral", from: 0.09, to: 0.4, coils: 10 }],
        }),
        at: [0, 0, -0.035],
        drive: { kind: "swing", amplitude: 0.35, period: swing },
      },
      {
        shape: arm(0.68, 0.128, "champagne", { tail: 0.53, thickness: 0.025 }),
        at: [0, 0, 0.037],
        spin: 2.875,
        children: [
          setting([0.64, 0, 0.017], 0.054, "blued"),
          setting([-0.48, 0, 0.017], 0.047, "blued"),
        ],
      },
      setting([0, 0, 0.064], 0.1, "ruby"),
    ],
  };
}

/** #1 Movement: an astrolabe dial before a great crown wheel and its train, an exposed balance under a ruby bearing. */
function movement(vary: Variation): Mechanism {
  return {
    variant: "movement",
    unit: 0.47,
    panel: { x: 0.268, y: 0.29, scale: 0.51 },
    wide: { x: 0.705, y: 0.35, scale: 1 },
    lean: [0.05, -0.08, 0],
    drift: { yaw: 0.03, pitch: 0.015, period: 70 },
    arc: { at: [-2.1, -8.5], radius: 9.45 },
    constellation: skyConstellation(vary, "movement", FIGURES.net, [-3.12, 0.25], 1.14),
    // The dial and the great crown wheel behind it in focus; the far train soft.
    focus: { at: 0.06, depth: 0.48, falloff: 0.7, radius: 1.25 },
    parts: [
      ...crownTrain(vary),
      ...farTrain(vary, [
        vary.range("movement.farX", 1.9, 2.5),
        vary.range("movement.farY", 0, 0.4),
        -1.6,
      ]),
      dial(vary),
      ecliptic(vary),
      rete(vary),
      subDial(vary),
      balance(vary),
      { shape: wheel(0.076, "gilt", { inner: 0.06, thickness: 0.018 }), at: [0, 0, 0.155] },
      {
        shape: arm(0.9, 0.047, "blued", { tail: 0.186 }),
        at: [0, 0, 0.133],
        drive: tick(-1),
        spin: vary.phase("movement.hand"),
        children: [{ shape: star(0.08, "ice"), at: [0.88, 0, 0.023] }],
      },
      { shape: star(0.51, "ivory", { hub: true, across: 0.58 }), at: [0, 0, 0.18] },
    ],
  };
}

/** An enamel disc in elevation at the head of each orbit's rod. The moon's
 * arm turns in the orbital plane, so its disc can pass in front and behind. */
function planet(at: Vec3, radius: number, metal: Metal): Part {
  return {
    at,
    facing: "page",
    shape: wheel(radius, metal, {
      thickness: 0.009,
      engravings: [
        { kind: "phase", radius },
        { kind: "rings", radii: [radius * 0.92] },
      ],
    }),
  };
}

function satellite(radius: number, angle: number): Part {
  return {
    shape: GROUP,
    at: [radius, 0, 0],
    spin: angle,
    drive: { kind: "turn", rate: 0.24 },
    children: [
      { shape: wheel(0.221, "champagne", { inner: 0.216, thickness: 0.003 }), at: [0, 0, 0] },
      planet([0.219, 0, 0], 0.035, "pearl"),
    ],
  };
}

/** Stagger the enamel bodies on either side of the spindle at rest.
 * The blue planet gets clear sky above the spindle and space for its moon. */
function orbitsOf(vary: Variation) {
  const side = vary.sign("orrery.facing");
  const count = vary.pick("orrery.planets", [4, 5] as const);
  const arc = [
    [-0.49, 0.43],
    [-0.88, -0.33],
    ...(count === 5 ? [[0.54, 0.96] as const] : []),
    [0.31, 0.76],
    [-0.18, 0.21],
  ] as const;
  const draw = vary.stream("orrery.orbits");
  const radii: number[] = [];
  let r = draw.range(0.36, 0.48);
  for (let i = 0; i < count; i++) {
    radii.push(r);
    r += draw.range(0.28, 0.42);
  }
  const ice = count - 2;
  const orbits: Part[] = [];
  radii.forEach((radius, i) => {
    const scaled = i % 2 === 1;
    orbits.push({
      // An orbit is a wire, every other one with a scale standing out of it.
      shape: scaled
        ? wheel(radius * 1.033, "champagne", {
            inner: radius - 0.004,
            thickness: 0.003,
            engravings: [{ kind: "scale", from: radius, to: radius * 1.033, ticks: 96, major: 10 }],
          })
        : wheel(radius + 0.007, "gilt", { inner: radius - 0.004, thickness: 0.003 }),
      at: [0, 0, 0],
    });
    // Kepler, nearly: the inner ones step further each tick.
    const ratio = (0.9 * (radii[0] ?? radius) ** 1.5) / radius ** 1.5;
    const size = i === ice ? 0.137 : draw.range(0.05, 0.081);
    const right = side * ((i - ice) % 2 === 0 ? 1 : -1);
    const [low, high] = arc[i] ?? arc[0];
    const angle = draw.range(low, high);
    const collar = -0.09 - i * 0.064;
    orbits.push({
      shape: GROUP,
      grip: { kind: "free", radius, drag: 1.58 + i * 0.12, gain: 1.12, kick: 0.82 },
      at: [0, 0, 0],
      spin: right > 0 ? angle : Math.PI - angle,
      drive: tick(ratio),
      children: [
        {
          shape: GROUP,
          at: [0, 0, collar],
          children: [
            { shape: wheel(0.045, "silver", { inner: 0.02, thickness: 0.03 }), at: [0, 0, 0] },
            { shape: arm(radius, 0.019, "gilt", { tail: 0.16, thickness: 0.01 }), at: [0, 0, 0] },
            { shape: wheel(0.035, "silver", { thickness: 0.03 }), at: [-0.16, 0, 0] },
            {
              shape: { kind: "rod", length: -collar, radius: 0.009, metal: "gilt" },
              at: [radius, 0, 0],
              tilt: [Math.PI / 2, 0, 0],
            },
          ],
        },
        planet([radius, 0, 0], size, i === ice ? "lapis" : i % 2 === 0 ? "gilt" : "pearl"),
        {
          shape: star(i === ice ? 0.094 : 0.046, i === ice ? "ice" : "ivory"),
          at: [radius, 0, 0.014],
        },
        ...(i === ice ? [satellite(radius, vary.phase("orrery.satellite"))] : []),
      ],
    });
  });
  const plane: Part = {
    shape: GROUP,
    at: [0, 0, 0],
    // The orbital plane seen a little from above, leaning.
    tilt: [-Math.PI / 2 + vary.range("orrery.view", 0.34, 0.45), 0, 0],
    children: orbits,
  };
  return { plane, collarRadius: (radii[0] ?? 0.4) * 0.34 };
}

/** #2 Orrery: graduated tracks and enamel planets around a fixed column. */
function orrery(vary: Variation): Mechanism {
  const { plane, collarRadius } = orbitsOf(vary);
  // The drive stands a little behind the orbits' plane: dimmer and finer, as the concept's.
  const drive = {
    at: [0, -0.71, -0.095] as Vec3,
    radius: 0.3,
    teeth: 40,
    spin: vary.phase("orrery.drive"),
  };
  const pinion = meshed(
    drive,
    1.5,
    { radius: 0.15, teeth: 20 },
    vary.range("orrery.pinion", -0.4, 0.3),
  );
  return {
    variant: "orrery",
    unit: 0.402,
    panel: { x: 0.186, y: 0.387, scale: 0.55 },
    wide: { x: 0.485, y: 0.385, scale: 1 },
    lean: [0, 0, vary.range("orrery.lean", -0.18, -0.08)],
    drift: { yaw: 0.06, pitch: 0.02, period: 90 },
    sky: { night: [0.0018, 0.0024, 0.0045], glow: [0.03, 0.034, 0.046] },
    constellation: skyConstellation(vary, "orrery", FIGURES.dipper, [-2.8, 0.42], 1.36),
    parts: [
      {
        shape: { kind: "rod", length: 1, radius: 0.027, metal: "gilt" },
        at: [0, -1, 0],
      },
      {
        shape: wheel(drive.radius, "silver", { teeth: drive.teeth, spokes: 5, thickness: 0.04 }),
        at: drive.at,
        spin: drive.spin,
        drive: tick(1.5),
      },
      {
        shape: wheel(0.15, "silver", { teeth: 20, spokes: 0, thickness: 0.04 }),
        at: pinion.at,
        spin: pinion.spin,
        drive: tick(pinion.ratio),
      },
      {
        shape: GROUP,
        at: [0, -0.62, 0],
        tilt: [-1.22, 0, 0],
        children: [
          {
            shape: wheel(0.77, "champagne", {
              inner: 0.7,
              thickness: 0.024,
              engravings: [{ kind: "scale", from: 0.71, to: 0.77, ticks: 120, major: 5 }],
            }),
            at: [0, 0, 0],
          },
          {
            shape: wheel(0.42, "champagne", { teeth: 48, spokes: 5, thickness: 0.032 }),
            at: [0, 0, 0.05],
            drive: tick(-0.5),
          },
        ],
      },
      {
        shape: GROUP,
        at: [0, -0.378, 0],
        tilt: [-1.22, 0, 0],
        children: [
          {
            shape: wheel(0.182, "gilt", { teeth: 24, thickness: 0.037 }),
            at: [0, 0, 0],
            drive: tick(1.25),
          },
          { shape: wheel(0.142, "plate", { inner: 0.09, thickness: 0.028 }), at: [0, 0, 0.033] },
        ],
      },
      plane,
      // A fine graduated collar about the sun, square to the eye.
      {
        shape: wheel(collarRadius, "silver", {
          inner: collarRadius - 0.003,
          thickness: 0.003,
          engravings: [
            { kind: "scale", from: collarRadius * 0.9, to: collarRadius, ticks: 72, major: 6 },
          ],
        }),
        at: [0, 0, 0.01],
      },
      { shape: star(0.5, "ivory", { hub: true, across: 0.7 }), at: [0, 0, 0.02] },
    ],
  };
}

/** The six figures ride on one disk. Only the stars under the stationary
 * aperture are visible. Each reticle and connecting line belongs to the
 * same frame as its star, so the edge of the plate clips them together. */
function chartSector(figure: Constellation, angle: number): Part {
  const points = figure.stars.map(([x, y, size]) => ({
    x: x * 0.365,
    y: y * 0.365,
    reach: size * 1.51,
  }));
  const links = figure.links.flatMap(([start, end]): Part[] => {
    const a = points[start],
      b = points[end];
    if (!a || !b) return [];
    return [
      {
        shape: arm(Math.hypot(b.x - a.x, b.y - a.y), 0.013, "gilt", { thickness: 0.002 }),
        at: [a.x, a.y, 0],
        spin: Math.atan2(b.y - a.y, b.x - a.x),
      },
    ];
  });
  return {
    shape: GROUP,
    at: polar(0.445, angle, 0.028),
    spin: angle - Math.PI / 2,
    children: [
      ...links,
      ...points.map(
        ({ x, y, reach }): Part => ({
          shape: star(reach, "pearl", { across: 0.65 }),
          at: [x, y, 0.005],
        }),
      ),
    ],
  };
}

/** #3 Planisphere: a rotating blue chart read through a gilt aperture in a fixed atlas. */
function planisphere(vary: Variation): Mechanism {
  const windowAngle = vary.range("planisphere.window", 0.75, 1.18);
  const windowAt = polar(0.445, windowAngle, 0.1);
  const figures = [
    FIGURES.dipper,
    FIGURES.swan,
    FIGURES.crown,
    FIGURES.net,
    FIGURES.hunter,
    FIGURES.lyre,
  ];
  // Index a complete figure under the aperture before meshing the pinion.
  const sector = TAU / figures.length;
  const first = vary.stream("planisphere.plate").int(0, figures.length - 1);
  const plateTeeth = 180;
  const plate = {
    at: [0, 0, 0] as Vec3,
    radius: 1,
    teeth: plateTeeth,
    spin: windowAngle - first * sector,
  };
  const plateRatio = 1 / 6;
  const pinion = meshed(
    plate,
    plateRatio,
    { radius: 46 / plateTeeth, teeth: 46 },
    vary.range("planisphere.pinion", 2.5, 2.85),
  );
  const plateChildren: Part[] = figures.map((figure, i) => chartSector(figure, sector * i));
  const dust = vary.stream("planisphere.dust");
  for (let i = 0; i < 84; i++) {
    plateChildren.push({
      shape: star(dust.range(0.006, 0.023), "pearl"),
      at: polar(dust.range(0.168, 0.72), dust.range(0, TAU), 0.028),
    });
  }
  const alidade = vary.range("planisphere.alidade", -0.53, -0.23);
  return {
    variant: "planisphere",
    unit: 0.537,
    panel: { x: 0.24, y: 0.316, scale: 0.485 },
    wide: { x: 0.525, y: 0.492, scale: 1 },
    lean: [0.025, -0.021, 0],
    drift: { yaw: 0.02, pitch: 0.012, period: 80 },
    arc: { at: [-1.83, 6.04], radius: 6.38 },
    constellation: skyConstellation(vary, "planisphere", FIGURES.crown, [-2.45, 0.475], 1.09),
    parts: [
      {
        shape: wheel(46 / plateTeeth, "gilt", { teeth: 46, spokes: 6, thickness: 0.04 }),
        at: pinion.at,
        spin: pinion.spin,
        drive: tick(pinion.ratio),
      },
      {
        shape: wheel(1, "lapis", {
          teeth: plateTeeth,
          thickness: 0.045,
          engravings: [{ kind: "rings", radii: [0.968] }],
        }),
        grip: {
          kind: "chart",
          radius: 1,
          drag: 4.7,
          gain: 1.4,
          kick: sector,
          ratio: plateRatio,
        },
        at: plate.at,
        spin: plate.spin,
        drive: tick(plateRatio),
        children: plateChildren,
      },
      {
        shape: wheel(0.952, "plate", {
          inner: 0.282,
          boreAt: [windowAt[0], windowAt[1]],
          thickness: 0.035,
          engravings: [
            { kind: "scale", from: 0.871, to: 0.935, ticks: 240, major: 10 },
            { kind: "lozenges", radius: 0.812, count: 48, size: 0.031 },
            { kind: "rings", radii: [0.943, 0.873, 0.854, 0.768, 0.748] },
            { kind: "chart", radius: 0.748 },
          ],
        }),
        at: [0, 0, 0.066],
      },
      {
        shape: wheel(0.308, "gilt", {
          inner: 0.277,
          thickness: 0.014,
          engravings: [{ kind: "scale", from: 0.285, to: 0.306, ticks: 96, major: 8 }],
        }),
        at: windowAt,
      },
      {
        shape: arm(1.09, 0.06, "gilt", { tail: 1.09, thickness: 0.02 }),
        at: [0, 0, 0.127],
        spin: alidade,

        children: [
          setting([1.043, 0, 0.014], 0.035, "blued"),
          setting([-1.043, 0, 0.014], 0.035, "blued"),
        ],
      },
      setting([0, 0, 0.15], 0.1, "lapis"),
      { shape: star(0.284, "gilt", { hub: true, across: 0.83 }), at: [0, 0, 0.188] },
    ],
  };
}

/** The armillary's drive: a pinion at the meridian's foot, a follower off to its left. */
function meridianDrive(
  vary: Variation,
  meridian: {
    readonly at: Vec3;
    readonly radius: number;
    readonly teeth: number;
    readonly spin: number;
  },
): Part[] {
  const pinion = meshed(
    meridian,
    0.5,
    { radius: 0.33, teeth: 46 },
    vary.range("armillary.pinion", -1.5, -1.3),
  );
  const follower = meshed(
    { at: pinion.at, radius: 0.33, teeth: 46, spin: pinion.spin },
    pinion.ratio,
    { radius: 0.15, teeth: 21 },
    vary.range("armillary.follower", 3.2, 3.6),
  );
  return [
    {
      shape: wheel(0.33, "champagne", { teeth: 46, spokes: 5, thickness: 0.04 }),
      at: pinion.at,
      spin: pinion.spin,
      drive: tick(pinion.ratio),
    },
    {
      shape: wheel(0.15, "champagne", { teeth: 21, spokes: 4, thickness: 0.04 }),
      at: follower.at,
      spin: follower.spin,
      drive: tick(follower.ratio),
    },
  ];
}

const band = (radius: number, width: number, rest: Partial<WheelShape> = {}) =>
  wheel(radius, "silver", { inner: radius - width, thickness: 0.008, ...rest });
/** The equator, its parallels, the star belt and their common polar axis. */
function equator(vary: Variation): Part {
  const obliquity = (23.5 * Math.PI) / 180;
  const parallels: readonly [readonly number[], ...(readonly number[])[]] = [
    [32, -32],
    [23.5, -23.5],
    [44, -44],
  ];
  const latitudes = vary.pick("armillary.parallels", parallels);
  const stars = vary.stream("armillary.stars");
  const count = stars.int(5, 8);
  const eclipticStars: Part[] = Array.from({ length: count }, (_, i) => {
    const t = (i / count) * TAU + stars.range(-0.3, 0.3);
    return {
      shape: star(stars.range(0.05, 0.08), i === 2 ? "ice" : "champagne", { across: 0.55 }),
      at: polar(0.82, t, 0.02),
    };
  });
  return {
    shape: GROUP,
    at: [0, 0, 0],
    tilt: [Math.PI / 2 - obliquity, 0, 0],
    children: [
      {
        grip: { kind: "free", radius: 0.94, drag: 1.16, gain: 1.2, kick: 1.04 },
        drive: { kind: "turn", rate: -0.037 },
        children: [setting([0.927, 0, 0.012], 0.047, "pearl")],
        shape: band(0.97, 0.09, {
          metal: "lapis",
          engravings: [{ kind: "scale", from: 0.888, to: 0.96, ticks: 156, major: 10 }],
        }),
        at: [0, 0, 0],
      },
      ...latitudes.map((lat): Part => {
        const phi = (lat * Math.PI) / 180;
        const radius = 0.97 * Math.cos(phi);
        return {
          drive: { kind: "turn", rate: lat * 0.001 },
          grip: { kind: "free", radius, drag: 1.42, gain: 1.37, kick: 1.21 },
          children: [{ shape: star(0.071, "champagne"), at: [radius, 0, 0.01] }],
          shape: band(radius, 0.019, {
            metal: "champagne",
            engravings: [
              { kind: "scale", from: radius - 0.022, to: radius, ticks: 120, major: 10 },
            ],
          }),
          at: [0, 0, 0.97 * Math.sin(phi)],
        };
      }),
      {
        shape: GROUP,
        at: [0, 0, 0],
        tilt: [obliquity + 0.63, 0.81, 0],
        children: [
          {
            shape: band(0.875, 0.111, {
              metal: "lapis",
              engravings: [
                { kind: "scale", from: 0.779, to: 0.862, ticks: 144, major: 12 },
                { kind: "rings", radii: [0.86, 0.78] },
              ],
            }),
            at: [0, 0, 0],
            grip: { kind: "free", radius: 0.82, drag: 0.92, gain: 1.26, kick: 1.22 },
            drive: { kind: "turn", rate: 0.033 },
            children: eclipticStars,
          },
        ],
      },
      {
        shape: { kind: "rod", length: 2.36, radius: 0.012, metal: "gilt" },
        at: [0, 0, -1.18],
        tilt: [Math.PI / 2, 0, 0],
      },
      { ...setting([0, 0, 1.18], 0.06, "lapis"), facing: "page" },
      { ...setting([0, 0, -1.18], 0.06, "lapis"), facing: "page" },
    ],
  };
}

/** #4 Armillary: great graduated rings seen obliquely, a toothed meridian, an ecliptic of stars. */
function armillary(vary: Variation): Mechanism {
  const meridian = { at: [0, 0, 0] as Vec3, radius: 1, teeth: 140, spin: 0 };
  return {
    variant: "armillary",
    unit: 0.392,
    panel: { x: 0.235, y: 0.404, scale: 0.566 },
    wide: { x: 0.508, y: 0.445, scale: 1 },
    lean: [
      vary.range("armillary.elev", -0.165, -0.092),
      vary.range("armillary.az", -0.175, -0.078),
      vary.range("armillary.roll", 0.38, 0.575),
    ],
    drift: { yaw: 0.103, pitch: 0.058, period: 75 },
    sky: { night: [0.0035, 0.008, 0.024], glow: [0.028, 0.048, 0.1] },
    constellation: skyConstellation(vary, "armillary", FIGURES.swan, [-2.83, 0.51], 1.12),
    // The hub in focus; the rings' near and far halves soft, as they leave it.
    focus: { at: 0, depth: 0.62, falloff: 0.6, radius: 0.76 },
    parts: [
      {
        grip: { kind: "free", radius: 1.07, drag: 1.04, gain: 1.33, kick: 1.39 },
        drive: { kind: "turn", rate: 0.025 },
        children: [
          setting([1.07, 0, 0.014], 0.054, "lapis"),
          setting([-1.07, 0, 0.014], 0.054, "lapis"),
        ],
        shape: band(1.115, 0.085, {
          metal: "lapis",
          engravings: [{ kind: "scale", from: 1.038, to: 1.11, ticks: 180, major: 10 }],
        }),
        at: [0, 0, 0],
        tilt: [-0.977, -0.852, 0],
      },
      {
        shape: GROUP,
        at: [0, 0, 0],
        tilt: [-0.34, 0.975, 0],
        children: [
          {
            shape: band(1, 0.057, {
              metal: "gilt",
              teeth: meridian.teeth,
              engravings: [{ kind: "scale", from: 0.934, to: 1, ticks: 180, major: 10 }],
            }),
            at: meridian.at,
            drive: tick(0.5),
            grip: { kind: "train", ratio: 0.5, radius: 0.964, drag: 1.66, gain: 0.84, kick: 0.57 },
          },
          ...meridianDrive(vary, meridian),
        ],
      },
      equator(vary),
      { shape: star(0.51, "ivory", { hub: true, across: 0.62 }), at: [0, 0, 0] },
    ],
  };
}

const COMPOSITIONS: Readonly<Record<AstralVariant, (vary: Variation) => Mechanism>> = {
  movement,
  orrery,
  planisphere,
  armillary,
};

/** The composition `variant` composed for this load (`vary`). */
export const compose = (variant: AstralVariant, vary: Variation): Mechanism =>
  COMPOSITIONS[variant](vary);
