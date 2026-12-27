import type { Rng } from "../scene/rng";
import type { Variation } from "../scene/seed";
import { armature, type Rig } from "./rig";
import type { Cord, Point } from "./silk";

type Tie = (radius: number, points: Point[], options?: Partial<Cord>) => void;

function wings(tie: Tie) {
  // Four wings. The return of each large bight passes behind its smaller neighbour.
  tie(
    6.3,
    [
      [-4, 113, 16],
      [-38, 86, 19],
      [-76, 73, 15],
      [-103, 77, 11],
      [-117, 98, 7],
      [-108, 127, -2],
      [-79, 148, -7],
      [-43, 157, -13],
      [-12, 145, -8],
      [2, 121, 0],
    ],
    { flight: [0.32, 0.97] },
  );
  tie(
    5.4,
    [
      [2, 106, -9],
      [17, 89, -6],
      [39, 79, -2],
      [55, 85, -2],
      [61, 102, -4],
      [53, 119, -8],
      [20, 131, -13],
      [-4, 131, -5],
    ],
    { flight: [0.35, 0.81] },
  );
  tie(
    6,
    [
      [-7, 117, 12],
      [-30, 110, 21],
      [-57, 113, 22],
      [-73, 128, 18],
      [-77, 150, 14],
      [-68, 166, 10],
      [-51, 170, 9],
      [-29, 159, 12],
      [-9, 130, 9],
      [3, 116, -2],
    ],
    { flight: [0.42, 0.98] },
  );
  tie(
    5.6,
    [
      [2, 144, 9],
      [28, 126, 14],
      [55, 120, 10],
      [91, 130, 5],
      [109, 147, 2],
      [112, 168, -4],
      [96, 181, -6],
      [69, 185, -9],
      [28, 171, -11],
      [1, 155, -8],
    ],
    { flight: [0.44, 1.12] },
  );
  tie(
    5.2,
    [
      [2, 117, -7],
      [31, 130, 1],
      [59, 154, 8],
      [68, 179, 13],
      [60, 194, 16],
      [43, 196, 14],
      [25, 184, 12],
      [12, 153, 13],
      [2, 146, 6],
    ],
    { flight: [0.54, 1.05] },
  );
}

function tails(tie: Tie, drift: number, rig: Rig, body: number) {
  const long: Point = [-5, 122, -2];
  const root: Point = [-14, 136, 14];
  const end: Point = [-280, 263 + drift, 3];

  const hanging: Point[] = [long, [-10, 144, 4], [-32, 188, 8], [-55, 243, 3], [-97, 383, -7]];
  tie(5.4, hanging, {
    ...rig.chain("hanging", hanging, body),
    flight: [0.44, 1.2],
  });
  const loose: Point[] = [
    root,
    [-39, 175, 8],
    [-76, 192, 10],
    [-147, 196, 12],
    [-187, 213 + drift * 0.5, 7],
    [-226, 248 + drift * 0.85, 3],
    [-254, 260 + drift, 0],
    end,
  ];
  const braid = rig.chain("tip", loose, body);
  tie(3.7, loose, { ...braid, taper: 0.56, flight: [0.45, 1.1] });
  const tip = braid.joint + braid.links - 1;
  const ends: Point[][] = [
    [
      [-308, 257, 0],
      [-334, 254, -3],
      [-351, 261, 0],
      [-366, 274, 2],
    ],
    [
      [-312, 264, 1],
      [-342, 272, 4],
      [-355, 287, 2],
      [-354, 296, 0],
    ],
    [
      [-311, 252, 2],
      [-330, 252, 4],
      [-350, 261, 6],
      [-364, 270, 0],
      [-381, 273, 1],
      [-387, 268, -2],
    ],
    [
      [-306, 270, -4],
      [-333, 266, -5],
      [-352, 278, 2],
    ],
    [
      [-308, 261, -3],
      [-338, 261, -1],
      [-355, 267, 0],
      [-365, 278, 0],
    ],
    [
      [-305, 265, 3],
      [-331, 261, 6],
      [-352, 259, 5],
      [-366, 263, 1],
    ],
  ];
  ends.forEach((fibres, i) => {
    const points: Point[] = [end, ...fibres.map(([x, y, z]): Point => [x, y + drift, z])];
    tie(0.49 + (i % 3) * 0.16, points, {
      layer: "floss",
      plies: 1,
      ...rig.chain("fibre", points, tip, i * 1.15),
      taper: 0.9,
      flight: [1, 1.38],
    });
  });
}

function pendants(cords: Cord[], rng: Rng, rig: Rig) {
  function pendant(
    [x, y, z]: Point,
    r: number,
    blur: number,
    lean: number,
    [light, petals = 1 + (Math.floor(Math.abs(x)) % 4)]: [number, number?],
  ) {
    const phase = rng.range(0, 6.28);
    const joint = rig.attach("pendant", [x + lean, -65, z], undefined, phase);
    const hang = (radius: number, points: Point[], eye?: Point) =>
      cords.push({ points, radius, layer: "mist", blur, light, phase, joint, eye });
    hang(r, [
      [x + lean, -150, z],
      [x + lean * 0.24, y * 0.58, z],
      [x, y, z],
    ]);
    // A wrapped spindle, single eye, paired wings or interlaced petals.
    if (petals === 0) {
      hang(r * 1.33, [
        [x, y - 6 * r, z],
        [x, y, z],
      ]);
      for (const band of [-6, -2.5]) {
        hang(r * 2, [
          [x, y + band * r, z],
          [x, y + (band + 1.7) * r, z],
        ]);
      }
    }
    const size = r * (petals === 1 ? 2.45 : petals === 2 ? 1.82 : 1.64);
    for (let n = 0; n < petals; n++) {
      const angle =
        (n * 2 * Math.PI) / petals + (petals === 1 ? -Math.PI / 2 : petals === 2 ? -0.16 : -0.62);
      const eye: Point[] = [];
      for (let i = 0; i <= 14; i++) {
        const t = (i * Math.PI) / 7;
        const u = size * (1 - Math.cos(t)),
          v = size * 0.75 * Math.sin(t);
        eye.push([
          x + u * Math.cos(angle) - v * Math.sin(angle),
          y + v * Math.cos(angle) + u * Math.sin(angle),
          z + Math.sin(t) * r,
        ]);
      }
      hang(r * 0.67, eye, [x + size * Math.cos(angle), y + size * Math.sin(angle), z]);
    }
    hang(r * 1.46, [
      [x, y - r * 1.8, z],
      [x, y + 5.3 * r, z],
    ]);
    hang(r * 1.97, [
      [x, y + 2.1 * r, z],
      [x, y + 5.2 * r, z],
    ]);
    const length = 16 + phase * 2.6;
    for (let i = -2; i <= 2; i++)
      hang(r * 0.46, [
        [x + i * 0.6, y + 3 * r, z],
        [x + i * r * 0.96 - lean * 0.22, y + 13 * r, z],
        [x + i * r * 1.65 - lean * 0.34, y + (length + rng.range(-2, 2)) * r, z],
      ]);
  }
  pendant([-182, 80, -63], 4.6, 2.45, 6, [0.85, 4]);
  pendant([-230, 109, -100], 2.7, 3.1, 14, [0.45, 1]);
  pendant([145, 61, -77], 4.8, 2.93, 1, [1, 2]);
  pendant([216, 247, -58], 3.9, 2.67, -9, [0.86, 0]);
  pendant([-372, 196, 78], 5, 5, 18, [0.34]);
  for (let i = 0; i < 15; i++) {
    const x = (i % 2 ? -1 : 1) * (270 + Math.floor(i / 2) * 153 + rng.range(-46, 46));
    if (x < -180 && x > -604) continue;
    pendant(
      [x, rng.range(45, 278), -80 - i],
      rng.range(2, 5),
      rng.range(2, 5),
      rng.range(-13, 16),
      [rng.range(0.32, 0.8)],
    );
  }
  const near = (x: number, lean: number, radius: number, blur: number) =>
    cords.push({
      points: [
        [x, -45, 123],
        [x + lean * 0.57, 133, 125],
        [x + lean, 389, 120],
      ],
      layer: "mist",
      radius,
      blur,
      light: 0.29,
      joint: rig.attach("veil", [x, -45, 123], undefined, rng.range(0, 6.28)),
      phase: rng.range(0, 6.28),
    });
  near(-434 + rng.range(-33, 33), rng.range(-227, -155), 49, 24);
  near(-318, rng.range(-220, -160), 12, 11);
  near(202 + rng.range(-16, 28), rng.range(-76, -33), 12, 14);
  near(-540, -170, 9, 12);
  near(452, -96, 25, 22);
}

/** In pattern units, y down from the hook, z toward the viewer. */
export function knot(vary: Variation) {
  const rig = armature();
  const body = rig.attach("body", [0, -41, 0]);
  const cords: Cord[] = [];
  function tie(radius: number, points: Point[], options: Partial<Cord> = {}) {
    cords.push({
      points,
      radius,
      layer: "plait",
      joint: body,
      plies: 3,
      phase: cords.length * 3.71,
      ...options,
    });
  }
  // Standing part, an eye and a doubled spine.
  for (const side of [-1, 1]) {
    tie(5.3, [
      [side * 6, -140, -4],
      [side * 5, 28, -3],
      [side * 4, 66, -2],
      [side * 8, 106, 0],
      [side * 5, 165, 0],
      [side * 4, 231, -1],
    ]);
    tie(5, [
      [0, 54, -5],
      [side * 15, 62, 1],
      [side * 14, 76, 12],
      [side * 8, 85, 9],
      [0, 90, 1],
    ]);
  }
  wings(tie);
  // Interwoven herringbone binding. Alternate the high side of the crossing.
  for (let i = 0; i < 6; i++) {
    const s = i % 2 ? -1 : 1;
    const y = 57 + i * 17.5;
    const w = [14, 21, 24, 25, 21, 14][i] ?? 18;
    const turn = (w - 6) * 0.79;
    for (const offset of [0, 6.6]) {
      tie(3.55, [
        [s * 6, y + 5, -10],
        [s * w, y + offset + 6, -4],
        [s * (w - 3), y + offset + 13, 9],
        [s * 7, y + offset + 19, 19],
        [s * -5, y + offset + 28, 25],
        [-s * turn, y + offset + 32, 18],
        [-s * (turn + 0.8), y + offset + 33, 11],
        [-s * (turn - 3), y + offset + 31, 3],
        [0, y + 26, -10],
      ]);
    }
  }
  tie(4.4, [
    [1, 78, -10],
    [-18, 87, -8],
    [-23, 103, 1],
    [-18, 122, 19],
    [0, 135, 28],
    [9, 146, 23],
    [2, 163, 14],
    [-5, 169, 6],
    [-2, 171, -4],
  ]);
  tails(tie, vary.range("cut-tip", -18, 18), rig, body);
  const rng = vary.stream("fringe");
  for (let i = -3; i <= 3; i++) {
    tie(
      2.85,
      [
        [i * 2, 223, -3],
        [i * 3, 249, (i % 2) * 3],
        [i * 4, 291, (i % 2) * 4],
        [i * 6 + rng.range(-5, 5), 419, (i % 2) * 7],
      ],
      { joint: rig.attach("fringe", [i * 2, 223, -3], body, i * 0.17), flight: [0.67, 1.28] },
    );
  }
  for (let i = 0; i < 4; i++) {
    const s = i % 2 ? 1 : -1;
    const y = 214 + i * 4.7;
    tie(4.65, [
      [-3, y, -10],
      [s * 12, y + 3, -2],
      [s * 12, y + 5, 7],
      [s * 6, y + 6, 15],
      [-s * 8, y + 9, 14],
      [-s * 12, y + 8, 2],
      [-4, y + 4, -7],
    ]);
  }

  pendants(cords, rng, rig);
  return { cords, rig };
}
