import type { Variation } from "../scene/seed";
import { smoothstep } from "../scene/math";
import type { Air, Cord, Sample, Thread } from "./silk";

export const SHORE = 228;
export const TOUCH = 249;
export const HORIZON_DEPTH = 0.16;
export const DEPTH_RATE = 0.012;
export const depthAt = (height: number) => HORIZON_DEPTH + (height - SHORE) * DEPTH_RATE;
export const TOUCH_DEPTH = depthAt(TOUCH);
const SWEEPS: [number, number][][] = [
  [
    [-544, -40],
    [-466, 61],
    [-391, 113],
    [-280, 169],
    [-114, 235],
  ],
  [
    [-521, -40],
    [-456, 69],
    [-396, 122],
    [-285, 170],
    [-114, 233],
  ],
  [
    [-536, -40],
    [-431, 89],
    [-372, 138],
    [-249, 186],
    [-115, 236],
  ],
  [
    [-395, -40],
    [-352, 65],
    [-317, 132],
    [-244, 192],
    [-104, 238],
  ],
  [
    [-390, -40],
    [-366, 42],
    [-314, 135],
    [-243, 195],
    [-104, 237],
  ],
  [
    [-315, -40],
    [-255, 57],
    [-199, 132],
    [-143, 190],
    [-97, 225],
    [-68, 240],
  ],
];

function hangingEnds(cords: Cord[], vary: Variation) {
  // A separate row of suspended ends. Their binding catches the light,
  // but unlike a moored thread they have no pool or reflected tail.
  const drops = vary.stream("cut-ends");
  for (const [x, y, depth, finish] of [
    [-1380, 92, 0.38, "cut"],
    [-1015, 174, 0.61, "bead"],
    [-887, 111, 0.48, "knot"],
    [-625, 133, 0.46, "knot"],
    [-469, 164, 0.78, "tassel"],
    [-325, 192, 0.6, "bead"],
    [-211, 97, 0.48, "cut"],
    [42, 130, 0.65, "knot"],
    [278, 165, 0.51, "bead"],
    [532, 164, 0.79, "tassel"],
    [748, 131, 0.49, "cut"],
    [965, 202, 0.67, "knot"],
  ] as const) {
    const z = depth * 84;
    const end = y + drops.range(-8, 8);
    const cut = drops.range(-1.8, 1.8);
    const lean = drops.range(-6, 6);
    cords.push({
      points: [
        [x + lean, -38, z],
        [x + lean * 0.37, end * 0.55, z],
        [x, end - 10, z],
        [x, end - 5, z],
        [x + cut, end, z],
      ],
      layer: "filament",
      drop: { depth, finish },
      phase: drops.range(0, 6.28),
      radius: 0.22 + depth * 0.56,
      light: depth * depth * 0.94,
      blur: depth > 0.75 ? 0.77 : 0,
      flight: [drops.range(0.06, 0.31), drops.range(0.62, 0.9)],
    });
  }
}

export function loom(vary: Variation) {
  const cords: Cord[] = [];
  const rng = vary.stream("constellation");
  function reflection(x: number, y: number, strength: number, blur: number) {
    const pool = { x, y, at: -Infinity, strength: 0 };
    cords.push({
      points: [
        [x, Math.max(SHORE, y - 24), -2],
        [x, y, -2],
        [x, y + 144, -2],
      ],
      radius: 65,
      light: strength,
      blur,
      layer: "mirror",
      phase: rng.range(0, 20),
      pool,
    });
    return pool;
  }
  for (const [index, x] of [
    -563, -527, -513, -483, -435, -391, -382, -354, -298, -242, -159, -81, 88, 120, 143, 220, 296,
    327, 488, 607, 702, 881, 1093, -674, -751, -828, -958, -1024, -1250, -1337, -1510,
  ].entries()) {
    const light = index === 6 ? 0.91 : rng.range(0.11, 0.68) * (index % 3 === 1 ? 1 : 0.45);
    const z = index === 0 ? -32 : rng.range(-80, 10);
    const y = index === 6 ? 277 : SHORE + 4 + Math.round(53 * ((z + 80) / 90) ** 1.65);
    const depth = (y - SHORE) / 44;
    const blur = 0;
    const dx = rng.range(-3, 3);
    const radius = index === 6 ? 0.93 : index === 0 ? 0.34 : rng.range(0.28, 0.56);
    cords.push({
      points: [
        [x + dx, -45, z],
        [x + dx * 0.52, 73, z],
        [x, y, z],
      ],
      layer: "filament",
      radius: radius * (0.78 + depth * 0.54),
      blur,
      light,
      phase: rng.range(0, 7),
      flight: [rng.range(0, 0.34), rng.range(0.84, 1.53)],
      pool: reflection(x, y, light * (index === 6 ? 1.9 : 1), blur),
    });
  }
  hangingEnds(cords, vary);
  // Near silk crosses in front of the shore. It has no contact there.
  for (const [i, x] of [-566, -517].entries()) {
    const lean = i === 0 ? -4 : -52;
    cords.push({
      points: [
        [x, -40, 101],
        [x + lean * 0.27, 147, 99],
        [x + lean, 407, 92],
      ],
      radius: i === 0 ? 5.3 : 3.7,
      blur: 5.8,
      light: i === 0 ? 0.22 : 0.11,
      layer: "filament",
    });
  }
  const focus = reflection(0, TOUCH, 2.5, 0);
  // Slack falls from different heights. Only the final span lies on the lake.
  for (const [i, points] of SWEEPS.entries()) {
    const z = 4 + i;
    cords.push({
      layer: "filament",
      points: [
        ...points.map(([x, y]): [number, number, number] => [x, y, z]),
        [-48, 246, z],
        [-19, 248.54, z],
        [0, TOUCH, z],
      ],
      radius: [0.39, 0.55, 0.36, 0.76, 0.43, 0.32][i] ?? 0.5,
      light: 0.93,
      phase: i * 1.84,
      taper: 0.7,
      give: 1,
      pool: focus,
      flight: [i * 0.045, 1.04],
    });
  }

  // One continuous return leaves the water tangentially. It shares the
  // same pin and light as the gathering bundle and runs up out of shot.
  cords.push({
    points: [
      [0, TOUCH, 4],
      [17, 248.9, 4],
      [37, 248.2, 4],
      [57, 246, 4],
      [79, 241, 4],
      [100, 232, 4],
      [119, 218, 4],
      [136, 196, 4],
      [150, 164, 4],
      [160, 123, 4],
      [168, 70, 4],
      [177, -50, 4],
    ],
    layer: "filament",
    pool: focus,
    radius: 0.64,
    light: 0.86,
    taper: 0.74,
    flight: [1.04, 1.54],
    give: 1,
  });
  return cords;
}

export function poseLoom(thread: Thread, s: Sample, air: Air, amplitude: number) {
  const {
    origin: { x, y, z },
    phase,
    p,
    t,
  } = s;
  const time = air.wind;
  const drop = thread.cord.drop;
  if (drop !== undefined) {
    const drift =
      air.force * (2.6 * Math.sin(time * 1.1 + phase) + 1.2 * Math.sin(time * 0.63 - phase));
    const lean = drift + amplitude * (5 + drop.depth * 4);
    const bow = (thread.flex + drift * 0.14) * 4 * t * (1 - t);
    const swing = lean * t + bow;
    const rise = (swing * swing) / (2 * Math.max(s.distance, 1));
    p.set(x + air.camera * drop.depth + swing, y - rise, z);
    return;
  }
  const slack = thread.cord.give ?? 0;
  const pool = thread.cord.pool;
  const depth = pool ? depthAt(pool.y) : z > 0 ? 1.08 : 0.13;
  const pin = pool ? 1 - smoothstep(pool.y - 81, pool.y, y) : 1;
  const slackness = slack ? 1 : 0.45;
  const drift =
    slackness *
    air.force *
    (2.2 * Math.sin(time * 0.93 + phase - y * 0.007) +
      0.86 * Math.sin(time * 1.33 + phase * 2.1 + t * 3));
  const bow = pin * Math.sin(Math.PI * t) * (drift + amplitude * (slack ? 6 : 10));
  p.set(x + air.camera * depth + bow * (1 - slack * 0.72), y + bow * slack, z);
}
