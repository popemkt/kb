/**
 * The station: a deck on piles, a shelter with a bent roof, a bench, a
 * machine, a lamp at either end, and what somebody left. It stands still;
 * only what is on it depends on the hour it is seen at.
 */
import type { Mesh } from "three/webgpu";
import {
  If,
  abs,
  cos,
  exp,
  float,
  floor,
  fract,
  length,
  max,
  mix,
  sin,
  smoothstep,
  step,
  vec2,
  vec3,
} from "three/tsl";
import { hash } from "../gpu/noise";
import type { Hand } from "../open-sky/hand";
import type { OpenSky } from "../open-sky/open-sky";
import type { F, Later, Show, V2, V3 } from "./air";
import { CASE, SPOTS } from "./clock";
import { mould, type Mould, type Stuff, type Vec } from "./mould";
import { STATION } from "./plan";
import { isKind, on, shines, solid, type Paint, type Spot } from "./solid";
import { besideTrain, windowLight } from "./train";

const TAU = Math.PI * 2;
const { deck: DECK, z: MID, deep: DEEP, from: LEFT, to: RIGHT } = STATION;

/** What is drawn on a face. */
const ON = {
  planks: 1,
  boards: 2,
  slats: 3,
  wares: 4,
  dial: 5,
  lit: 6,
  name: 7,
  print: 8,
  cat: 9,
  hers: 10,
} as const;

const PALE: Stuff = { ink: "f3eee9" };
const TIMBER: Stuff = { ink: "8a5f58" };
const DARK: Stuff = { ink: "54405e" };
const IRON: Stuff = { ink: "3d4a6b" };
const PILE: Stuff = { ink: "6a5a72" };
const RED: Stuff = { ink: "d8404a" };
const WOOD: Stuff = { ink: "d59a6c" };
const LIT: Stuff = { ink: "fff2cf", kind: ON.lit };

/** The roof, seen from the front: an arc that lifts toward the way out. */
const ROOF = { from: 3, to: 10.4, z: -15.25, deep: 2.15 } as const;
const roofAt = (x: number) => {
  const t = (x - ROOF.from) / (ROOF.to - ROOF.from);
  return DECK + 2.62 + Math.sin(t * 2.35 + 0.18) * 0.72;
};
const along = (from: number, to: number, steps: number) =>
  Array.from({ length: steps + 1 }, (_, i) => from + ((to - from) * i) / steps);

/** An arc through the air: from one point to another, bulging by way of a third. */
const arc = (a: Vec, by: Vec, b: Vec, steps = 7): readonly Vec[] =>
  along(0, 1, steps).map((t) => {
    const at = (i: 0 | 1 | 2) => a[i] * (1 - t) ** 2 + by[i] * 2 * t * (1 - t) + b[i] * t * t;
    return [at(0), at(1), at(2)];
  });

function deck(m: Mould) {
  const middle = (LEFT + RIGHT) / 2;
  const half = (RIGHT - LEFT) / 2;
  // Boards, laid end to end, each of them its own: where the ring stands in them they let go.
  const across = Math.round((RIGHT - LEFT) / 0.38);
  const w = (RIGHT - LEFT) / across / 2;
  for (let i = 0; i < across; i++) {
    // Each row is sawn somewhere else, so no joint runs on.
    const sawn = [0.62, 0.3, 0.86, 0.46][i % 4] ?? 0.62;
    const ends = [0, sawn, sawn + 1.05, sawn + 2.1, sawn + 3.15, DEEP * 2];
    for (const [j, end] of ends.entries()) {
      const before = ends[j - 1];
      if (before === undefined) continue;
      const d = (end - before) / 2;
      const at: Vec = [LEFT + w * (i * 2 + 1), DECK - 0.045, MID - DEEP + before + d];
      m.loose(at, () =>
        m.box(at, [w, 0.045, d], WOOD, {
          top: { ink: "e6c9ae", kind: ON.planks },
          front: { ink: "c48f68" },
        }),
      );
    }
  }
  for (const z of [MID + DEEP - 0.22, MID, MID - DEEP + 0.22]) {
    m.box([middle, DECK - 0.24, z], [half - 0.1, 0.09, 0.08], TIMBER);
  }
  for (const x of along(LEFT + 0.35, RIGHT - 0.35, 17)) {
    m.box([x, DECK - 0.14, MID], [0.05, 0.055, DEEP - 0.04], DARK);
  }
  const posts = along(LEFT + 0.5, RIGHT - 0.5, 6);
  for (const [i, x] of posts.entries()) {
    for (const z of [MID + DEEP - 0.3, MID - DEEP + 0.3]) {
      m.rod([x, -0.7, z], [x, DECK - 0.15, z], 0.115, PILE);
    }
    const next = posts[i + 1];
    if (next !== undefined && i % 2 === 1) {
      m.rod([x, 0.2, MID + DEEP - 0.3], [next, DECK - 0.3, MID + DEEP - 0.3], 0.035, DARK);
      m.rod([x, DECK - 0.3, MID + DEEP - 0.3], [next, 0.2, MID + DEEP - 0.3], 0.035, DARK);
    }
  }
}

function shelter(m: Mould) {
  const line = along(ROOF.from, ROOF.to, 18).map((x) => [x, roofAt(x)] as const);
  m.bent(
    line,
    ROOF.z,
    { thick: 0.055, deep: ROOF.deep },
    { ink: "3f7d98" },
    {
      top: { ink: "4f93ab" },
      under: { ink: "e0a878", kind: ON.slats },
    },
  );
  // Ribs under it, bent with it.
  for (const z of [-13.5, -15.25, -17]) {
    m.bent(
      along(ROOF.from + 0.3, ROOF.to - 0.3, 14).map((x) => [x, roofAt(x) - 0.15] as const),
      z,
      { thick: 0.085, deep: 0.055 },
      TIMBER,
    );
  }
  for (const x of [4.1, 9.35]) {
    for (const z of [-13.5, -17]) {
      m.box(
        [x, (DECK + roofAt(x) - 0.2) / 2, z],
        [0.065, (roofAt(x) - 0.2 - DECK) / 2, 0.065],
        TIMBER,
      );
      const way = x < 6 ? 1 : -1;
      m.pipe(
        arc(
          [x, roofAt(x) - 1.15, z],
          [x + way * 0.1, roofAt(x) - 0.3, z],
          [x + way * 1.05, roofAt(x + way) - 0.24, z],
        ),
        0.032,
        TIMBER,
      );
    }
  }
  // The wall behind: plaster where things are pinned up, and a wide opening with the sea in it.
  const back = -17;
  m.box([6.72, DECK + 0.42, back], [2.56, 0.42, 0.04], { ink: "6f8fa8", kind: ON.boards });
  m.box([6.72, DECK + 0.87, back], [2.6, 0.035, 0.08], TIMBER);
  m.box([4.75, DECK + 1.66, back], [0.58, 0.78, 0.04], PALE);
  m.box([6.72, DECK + 2.47, back], [2.6, 0.05, 0.06], TIMBER);
  for (const x of [5.36, 6.7, 8.02]) m.box([x, DECK + 1.67, back], [0.028, 0.78, 0.028], TIMBER);
  m.box([7.36, DECK + 2.06, back], [2, 0.018, 0.02], TIMBER);
  const pinned = [
    [4.5, 1.86, 0.16, 0.24, "f08058"],
    [4.92, 1.98, 0.17, 0.12, "fff4de"],
    [4.92, 1.64, 0.17, 0.14, "66b3bd"],
    [4.48, 1.42, 0.14, 0.1, "f7d56e"],
  ] as const;
  for (const [x, y, w, h, ink] of pinned) {
    m.quad([x, DECK + y, back + 0.05], [w, 0, 0], [0, h, 0], { ink, kind: ON.print });
  }
  // The bench: slats on two hoops.
  const [x, z] = [SPOTS.bench, -15.9];
  for (const d of [-0.17, 0, 0.17]) m.box([x, DECK + 0.45, z + d], [1.25, 0.022, 0.07], WOOD);
  for (const y of [0.66, 0.84]) m.box([x, DECK + y, z - 0.29], [1.25, 0.06, 0.018], WOOD);
  for (const d of [-0.95, 0.95]) {
    m.pipe(
      arc([x + d, DECK, z + 0.24], [x + d, DECK + 0.86, z], [x + d, DECK, z - 0.24], 8),
      0.026,
      IRON,
    );
    m.rod([x + d, DECK + 0.4, z - 0.22], [x + d, DECK + 0.92, z - 0.32], 0.024, IRON);
  }
  // The clock on its bracket, out over the deck where the train comes in.
  const dialX = 3.3;
  m.pipe(
    arc([4.1, DECK + 2.05, -13.5], [3.5, DECK + 2.5, -13.5], [dialX, DECK + 2.02, -13.5]),
    0.024,
    IRON,
  );
  m.rod([dialX, DECK + 1.74, -13.57], [dialX, DECK + 1.74, -13.43], 0.29, IRON, {
    sides: 24,
    caps: IRON,
  });
  m.rod([dialX, DECK + 1.74, -13.44], [dialX, DECK + 1.74, -13.425], 0.25, PALE, {
    sides: 24,
    caps: { ink: "fffaf0", kind: ON.dial },
  });
  // The lamp under the ridge.
  m.rod([6.9, roofAt(6.9) - 0.1, -15.2], [6.9, roofAt(6.9) - 0.5, -15.2], 0.012, IRON);
  m.ball([6.9, roofAt(6.9) - 0.56, -15.2], [0.2, 0.07, 0.2], IRON, 6);
  m.ball([6.9, roofAt(6.9) - 0.63, -15.2], [0.1, 0.08, 0.1], LIT, 6);
}

/** Where its lamps stand: the foot of each post, and which way its neck bends. */
const LAMPS = [
  { x: -3, z: -16.9, way: 1 },
  { x: 16.9, z: -16.9, way: -1 },
] as const;

function furniture(m: Mould) {
  const machine = SPOTS.machine + 0.75;
  m.box([machine, DECK + 0.95, -16.7], [0.52, 0.91, 0.38], RED);
  m.box([machine, DECK + 0.02, -16.7], [0.48, 0.02, 0.34], DARK);
  m.quad([machine - 0.02, DECK + 1.28, -16.315], [0.43, 0, 0], [0, 0.46, 0], {
    ink: "eef6ff",
    kind: ON.wares,
  });
  m.box([machine - 0.14, DECK + 0.36, -16.32], [0.28, 0.1, 0.02], DARK);
  m.box([machine + 0.34, DECK + 0.58, -16.32], [0.07, 0.15, 0.015], { ink: "f6e4c4" });
  m.rod(
    [machine + 0.95, DECK, -16.75],
    [machine + 0.95, DECK + 0.72, -16.75],
    0.19,
    { ink: "7fa6b8" },
    { sides: 14 },
  );
  m.ball([machine + 0.95, DECK + 0.72, -16.75], [0.2, 0.09, 0.2], { ink: "9cc0cc" }, 6);

  // The name of the place, and a letter box.
  const name = 0.35;
  for (const x of [name - 0.95, name + 0.95]) {
    m.rod([x, DECK, -16.95], [x, DECK + 2.02, -16.95], 0.035, IRON);
    m.ball([x, DECK + 2.05, -16.95], [0.055, 0.055, 0.055], IRON, 5);
  }
  m.box([name, DECK + 1.52, -16.95], [0.94, 0.36, 0.03], PALE, {
    front: { ink: "fbfaf6", kind: ON.name },
  });
  const box = 2.3;
  m.rod([box, DECK, -16.8], [box, DECK + 1.02, -16.8], 0.17, RED, { sides: 16 });
  m.rod([box, DECK + 1.0, -16.8], [box, DECK + 1.07, -16.8], 0.225, RED, { sides: 16, caps: RED });
  m.ball([box, DECK + 1.07, -16.8], [0.19, 0.13, 0.19], RED, 7);
  m.box([box, DECK + 0.84, -16.635], [0.09, 0.016, 0.02], DARK);

  for (const { x, z, way } of LAMPS) {
    m.rod([x, DECK, z], [x, DECK + 3.1, z], 0.045, IRON);
    m.rod([x, DECK, z], [x, DECK + 0.3, z], 0.08, IRON);
    m.pipe(
      arc([x, DECK + 3.1, z], [x + way * 0.05, DECK + 3.95, z], [x + way * 0.85, DECK + 3.72, z]),
      0.035,
      IRON,
    );
    m.ball([x + way * 0.88, DECK + 3.66, z], [0.27, 0.11, 0.27], IRON, 7);
    m.ball([x + way * 0.88, DECK + 3.57, z], [0.14, 0.1, 0.14], LIT, 7);
  }

  const back = MID - DEEP + 0.1;
  const rail = (from: Vec, to: Vec) => {
    for (const y of [0.52, 0.98]) {
      m.rod([from[0], DECK + y, from[2]], [to[0], DECK + y, to[2]], 0.026, { ink: "e9edf6" });
    }
    const count = Math.round(Math.hypot(to[0] - from[0], to[2] - from[2]) / 1.5);
    for (const t of along(0, 1, count)) {
      const [x, z] = [from[0] + (to[0] - from[0]) * t, from[2] + (to[2] - from[2]) * t];
      m.rod([x, DECK, z], [x, DECK + 0.98, z], 0.03, { ink: "e9edf6" });
    }
  };
  rail([LEFT + 0.5, 0, back], [3.6, 0, back]);
  rail([9.8, 0, back], [RIGHT - 0.1, 0, back]);
  rail([RIGHT - 0.1, 0, back], [RIGHT - 0.1, 0, MID + DEEP - 0.1]);
}

/** Who has the end of the bench, and what she brings. */
function left(m: Mould) {
  const fur: Stuff = { ink: "f0a04c", kind: ON.cat };
  const [x, y, z] = [SPOTS.bench + 0.92, DECK + 0.47, -15.82];
  m.ball([x, y + 0.13, z], [0.23, 0.14, 0.15], fur, 7);
  m.ball([x + 0.2, y + 0.27, z + 0.05], [0.1, 0.092, 0.095], fur, 7);
  for (const d of [-0.05, 0.055]) {
    m.rod([x + 0.2 + d, y + 0.33, z + 0.04], [x + 0.2 + d * 1.25, y + 0.41, z + 0.04], 0.028, fur, {
      sides: 5,
    });
  }
  m.pipe(
    arc(
      [x - 0.2, y + 0.08, z + 0.06],
      [x - 0.42, y + 0.02, z + 0.1],
      [x - 0.33, y - 0.26, z + 0.16],
    ),
    0.03,
    fur,
  );

  const hers = (ink: string): Stuff => ({ ink, kind: ON.hers });
  const [at, near] = CASE;
  m.box([at, DECK + 0.27, near], [0.3, 0.2, 0.1], hers("b5663f"));
  m.box([at, DECK + 0.27, near], [0.045, 0.206, 0.106], hers("f4d6a0"));
  m.pipe(
    arc([at - 0.1, DECK + 0.47, near], [at, DECK + 0.66, near], [at + 0.1, DECK + 0.47, near]),
    0.016,
    hers("5a3848"),
  );
}

/** How far the lamps are lit at a clock's hour: they come on as the sun goes down. */
const lampsOn = (u: Later, clock: F): F =>
  smoothstep(17.15, 17.9, clock)
    .add(smoothstep(6.1, 5.1, clock))
    .min(1)
    .mul(u.lamps);

/** What the station's lamps, and the train's windows, throw on a point that faces `normal`. */
export function lampLight(u: Later, spot: Pick<Spot, "at" | "normal" | "clock" | "nth">): V3 {
  const { at, normal, clock } = spot;
  const warm = vec3(1, 0.66, 0.34);
  const lamp = (from: Vec, reach: number, strong: number) => {
    const way = vec3(...from)
      .sub(at)
      .toVar();
    const far = length(way).toVar();
    const fall = far.div(reach).pow(2).add(1).pow(2);
    return max(normal.dot(way.div(far)).mul(0.8).add(0.2), 0)
      .div(fall)
      .mul(strong);
  };
  const sum = vec3(0, 0, 0).toVar();
  const lit = lampsOn(u, clock).toVar();
  If(lit.greaterThan(0.002), () => {
    sum.addAssign(warm.mul(lamp([6.9, roofAt(6.9) - 0.7, -15.2], 2.7, 4.2)));
    for (const { x, z, way } of LAMPS) {
      sum.addAssign(warm.mul(lamp([x + way * 0.88, DECK + 3.45, z], 2.6, 3.4)));
    }
    sum.addAssign(
      vec3(0.86, 0.95, 1).mul(lamp([SPOTS.machine + 0.75, DECK + 1.3, -16.05], 1.2, 2.2)),
    );
    sum.mulAssign(lit);
  });
  return sum.add(windowLight(u, spot));
}

/** How much of the sun's light the shelter lets by to a point, `towards` the sun. */
export function underRoof(at: V3, towards: V3): { readonly sun: F; readonly open: F } {
  const steep = max(towards.y, 0.02);
  const up = float(DECK + 3.1)
    .sub(at.y)
    .toVar();
  const hit = at.add(towards.mul(up.div(steep))).toVar();
  const within = (x: F, z: F, soft: number) =>
    smoothstep(ROOF.from - soft, ROOF.from + soft, x)
      .mul(smoothstep(ROOF.to + soft, ROOF.to - soft, x))
      .mul(smoothstep(ROOF.z - ROOF.deep - soft, ROOF.z - ROOF.deep + soft, z))
      .mul(smoothstep(ROOF.z + ROOF.deep + soft, ROOF.z + ROOF.deep - soft, z));
  const under = smoothstep(-0.05, 0.05, up);
  // The wall's low boards, and the plaster.
  const back = float(-16.96).sub(at.z).div(towards.z.min(-0.02)).toVar();
  const through = at.add(towards.mul(back)).toVar();
  const ahead = step(0.03, back).mul(step(towards.z, -0.02));
  const boards = smoothstep(4.1, 4.18, through.x)
    .mul(smoothstep(9.32, 9.26, through.x))
    .mul(
      max(
        smoothstep(DECK + 0.95, DECK + 0.9, through.y),
        smoothstep(5.36, 5.3, through.x).mul(smoothstep(DECK + 2.5, DECK + 2.44, through.y)),
      ),
    )
    .mul(ahead);
  return {
    sun: max(under.mul(within(hit.x, hit.z, 0.04)), boards).oneMinus(),
    open: under
      .mul(within(at.x, at.z, 0.5))
      .mul(-0.5)
      .add(1),
  };
}

/** What is left of the sun at a point on the deck that somebody stands before, and of everything else close about their feet. */
function shadowOf(
  u: Later,
  { at, nth, light: { towards } }: Spot,
): { readonly sun: F; readonly about: F } {
  const level = towards.xz.div(max(length(towards.xz), 0.05)).toVar();
  const rise = towards.y.div(max(length(towards.xz), 0.05)).toVar();
  let sun: F = float(1);
  let about: F = float(1);
  for (const [i, tall] of [1.62, 1.76].entries()) {
    const spot = u.almanac.row(nth, i, "spot").toVar();
    const { z: here, w: sit } = spot;
    const from = spot.xy.sub(at.xz).toVar();
    const ahead = from.dot(level).toVar();
    const aside = abs(from.x.mul(level.y).sub(from.y.mul(level.x)));
    const high = ahead.mul(rise).add(at.y.sub(DECK));
    const top = mix(float(tall), float(1.25), sit);
    const wide = mix(0.2, 0.1, smoothstep(top.mul(0.3), top, high));
    const soft = max(ahead.mul(0.02), 0.02);
    const hidden = smoothstep(wide.add(soft), wide.sub(soft), aside)
      .mul(smoothstep(-0.15, 0.05, ahead))
      .mul(smoothstep(top, top.sub(0.15), high))
      .mul(here);
    sun = sun.mul(hidden.oneMinus());
    const close = length(from.mul(vec2(1, 1.25))).div(0.3);
    about = about.mul(exp(close.mul(close).negate()).mul(here).mul(-0.62).add(1));
  }
  return { sun, about };
}

/** The light the water throws up under a roof: a few bright lines that waver and break, never still. */
function thrown(q: V2, time: F, turn: Hand["turn"]): F {
  const t = time.mul(0.8);
  const wavering = (rows: number, across: number, drift: number) => {
    const lifted = sin(q.x.mul(across).add(t))
      .mul(0.9)
      .add(sin(q.x.mul(across * 2.7).sub(t)).mul(0.4));
    const line = float(1).sub(abs(sin(q.y.mul(rows).add(lifted).add(t.mul(drift)))));
    return line.mul(
      sin(
        q.x
          .mul(across * 0.9)
          .sub(t.mul(0.6))
          .add(q.y.mul(1.7)),
      )
        .mul(0.3)
        .add(0.7),
    );
  };
  return turn(0.7, 0.96, max(wavering(4.2, 1.9, 0.3), wavering(6.1, 1.3, -0.2).mul(0.96)));
}

/** A groove every `every` metres, `wide` metres across, never finer than a pixel sees. */
const groove = (at: F, every: number, wide: number, pixel: F): F => {
  const off = abs(fract(at.div(every)).sub(0.5))
    .sub(0.5)
    .abs()
    .mul(every);
  const soft = max(pixel, wide * 0.5);
  return smoothstep(soft.add(wide), float(wide * 0.3), off).mul(
    smoothstep(every * 0.7, every * 0.25, pixel),
  );
};

/** Where things stand on the deck, and how wide: it is dark about their feet. */
const FEET = [
  [SPOTS.bench, -15.9, 1.15, 0.22],
  [SPOTS.machine + 0.75, -16.7, 0.5, 0.36],
  [SPOTS.machine + 1.7, -16.75, 0.16, 0.16],
  [6.72, -17, 2.6, 0.03],
  [2.3, -16.8, 0.15, 0.15],
  [4.1, -13.5, 0.05, 0.05],
  [9.35, -13.5, 0.05, 0.05],
] as const;

/** The deck: boards, a yellow line along the train's edge, and every foot on it. */
function planks(u: Later, spot: Spot, paint: Paint) {
  const { at } = spot;
  const board = floor(at.x.sub(LEFT).div(0.381)).add(floor(at.z.div(1.05)).mul(17));
  paint.ink.mulAssign(hash(vec2(board, 3)).mul(0.1).add(0.93));
  paint.ink.assign(
    mix(paint.ink, vec3(0.99, 0.79, 0.24), smoothstep(0.17, 0.14, abs(at.x.sub(LEFT + 0.62)))),
  );
  paint.ink.assign(
    mix(paint.ink, vec3(0.98, 0.97, 0.95), smoothstep(0.06, 0.04, abs(at.x.sub(LEFT + 0.12)))),
  );
  let foot: F = float(0);
  for (const [x, z, w, d] of FEET) {
    const off = length(max(abs(at.xz.sub(vec2(x, z))).sub(vec2(w, d)), vec2(0, 0)));
    foot = max(foot, exp(off.mul(-5)));
  }
  const { sun, about } = shadowOf(u, spot);
  paint.ink.mulAssign(foot.mul(-0.55).add(1).mul(about));
  paint.reached.mulAssign(sun);
  paint.open.mulAssign(besideTrain(u, spot));
  // Worn smooth, and a little wet: it has the sky in it.
  paint.gloss.assign(0.5);
}

/** What is for sale, every can its own colour. */
function wares({ face }: Spot, paint: Paint, lamps: F) {
  const shelf = face.xy.add(face.zw).div(vec2(0.143, 0.307)).toVar();
  const can = cos(
    hash(floor(shelf))
      .add(vec3(0, 0.33, 0.67))
      .mul(TAU),
  )
    .mul(0.55)
    .add(0.5);
  const full = step(abs(fract(shelf.x).sub(0.5)), 0.3).mul(
    step(abs(fract(shelf.y).sub(0.45)), 0.32),
  );
  paint.ink.assign(mix(vec3(0.84, 0.92, 1), can, full));
  shines(paint, paint.ink.mul(1.05), lamps);
}

/** The dial, and its two hands. */
function dial(
  { face, clock }: Spot,
  paint: Paint,
  { lamps, pixel }: { readonly lamps: F; readonly pixel: F },
) {
  const hand = (turn: F, reach: number, wide: number) => {
    const way = vec2(sin(turn), cos(turn)).toVar();
    const out = face.xy.dot(way);
    const aside = abs(face.x.mul(way.y).sub(face.y.mul(way.x)));
    return smoothstep(max(pixel.mul(0.6), 0.004), 0, aside.sub(wide)).mul(
      step(-0.03, out).mul(step(out, reach)),
    );
  };
  const marks = smoothstep(0.02, 0.012, abs(length(face.xy).sub(0.21))).mul(
    step(0.4, abs(fract(face.y.atan(face.x).div(TAU).mul(12)).sub(0.5))),
  );
  const inked = max(
    max(hand(clock.div(12).mul(TAU), 0.12, 0.012), hand(fract(clock).mul(TAU), 0.19, 0.008)),
    marks,
  ).toVar();
  paint.ink.assign(mix(paint.ink, vec3(0.14, 0.13, 0.28), inked));
  shines(paint, mix(vec3(1.12, 1, 0.78), vec3(0.14, 0.12, 0.22), inked), lamps);
}

/** The sign: a name nobody can read from here, a band of colour, and where the next stop is. */
function signed({ face }: Spot, paint: Paint) {
  const bar = ([x, y]: readonly [number, number], [w, h]: readonly [number, number]) =>
    step(abs(face.x.sub(x)), w).mul(step(abs(face.y.sub(y)), h));
  const words = max(
    max(bar([0, 0.13], [0.3, 0.07]), bar([0, 0.005], [0.2, 0.02])),
    max(bar([-0.62, -0.26], [0.16, 0.025]), bar([0.62, -0.26], [0.16, 0.025])),
  );
  paint.ink.assign(mix(paint.ink, vec3(0.18, 0.44, 0.74), bar([0, -0.13], [1, 0.05])));
  paint.ink.assign(mix(paint.ink, vec3(0.93, 0.32, 0.3), bar([0, -0.13], [0.09, 0.05])));
  paint.ink.assign(mix(paint.ink, vec3(0.2, 0.2, 0.34), words));
}

function drawn(u: Later, spot: Spot, paint: Paint) {
  const { at, face, kind, clock, light, far } = spot;
  const pixel = u.pixel.mul(far).toVar();
  const shade = underRoof(at, light.towards);
  paint.reached.mulAssign(shade.sun);
  paint.open.mulAssign(shade.open);
  const lamps = lampsOn(u, clock).toVar();
  on(kind, ON.planks, () => planks(u, spot, paint));
  on(kind, ON.boards, () => paint.ink.mulAssign(groove(at.x, 0.16, 0.014, pixel).mul(-0.4).add(1)));
  on(kind, ON.slats, () => {
    paint.ink.mulAssign(groove(at.z, 0.22, 0.016, pixel).mul(-0.35).add(1));
    paint.lamp.addAssign(
      mix(light.sunlight, light.middle, 0.3)
        .mul(thrown(at.xz, u.time, light.hand.turn))
        .mul(light.night.mul(-0.85).add(1).mul(0.34)),
    );
  });
  on(kind, ON.wares, () => wares(spot, paint, lamps));
  on(kind, ON.lit, () => shines(paint, vec3(1.7, 1.3, 0.78), lamps));
  on(kind, ON.dial, () => dial(spot, paint, { lamps, pixel }));
  on(kind, ON.name, () => signed(spot, paint));
  on(kind, ON.print, () => {
    const within = abs(face.x.div(face.z));
    const lines = step(within, 0.7)
      .mul(step(0.5, fract(face.y.mul(14))))
      .mul(step(face.y, 0));
    paint.ink.assign(mix(paint.ink, vec3(1, 0.98, 0.94), lines.mul(0.7)));
  });
  paint.lamp.addAssign(lampLight(u, spot));
}

export function station(u: Later, sky: OpenSky, show: Show): Mesh {
  const m = mould();
  deck(m);
  shelter(m);
  furniture(m);
  left(m);
  return solid(u, sky, show, m.geometry(), {
    detail: (spot, paint) => drawn(u, spot, paint),
    there: ({ kind, nth }) =>
      // Her case, while it is not in her hand.
      mix(float(1), u.almanac.row(nth, 0, "facing").w, isKind(kind, ON.hers)),
  });
}
