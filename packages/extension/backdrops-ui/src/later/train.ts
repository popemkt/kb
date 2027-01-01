/**
 * The train: three cars with a rounded nose. Its glass shows what it faces,
 * the sky and the water, and after dark that a light is on behind it; nobody
 * is ever seen in there. It is wherever its hour has it (`trainAt`), so it is
 * drawn once for every hour the line is seen at, and each shows only where
 * that hour is.
 */
import type { Mesh } from "three/webgpu";
import {
  If,
  abs,
  exp,
  float,
  floor,
  fract,
  instanceIndex,
  length,
  max,
  min,
  mix,
  pow,
  reflect,
  select,
  smoothstep,
  step,
  vec2,
  vec3,
} from "three/tsl";
import { hash } from "../gpu/noise";
import type { OpenSky } from "../open-sky/open-sky";
import type { F, Later, Show, V2, V3 } from "./air";
import { sinceIn, TRAIN, trainAt } from "./clock";
import { mould, type Mould, type Stuff, type Vec } from "./mould";
import { LINE } from "./plan";
import { on, shines, solid, type Paint, type Spot } from "./solid";

const ON = { side: 1, front: 2, roof: 3 } as const;

const CREAM: Stuff = { ink: "f7f1ec" };
const ROOF: Stuff = { ink: "b9bfcc", kind: ON.roof };
const UNDER: Stuff = { ink: "2b2a40" };
const RED = vec3(0.79, 0.16, 0.22);
const DARK = vec3(0.15, 0.14, 0.25);

const CARS = 3;
const CAR = TRAIN.long / CARS;
/** From one door's middle to the next: three to a car. */
const DOORS = CAR / 3;
/** How long the nose is, and the blank side behind it where the driver sits. */
const NOSE = 1.9;
const CAB = 2.45;
/** Half a car's width, and its sill, shoulder and crown over the water. */
const WIDE = 1.42;
const SILL = 1.42;
const SHOULDER = 3.72;
const CROWN = 4.5;

/** Its near side's skin: from the skirt up to the shoulder it is flat, and carries the windows. */
const FLAT = { y: (SILL + SHOULDER) / 2, half: (SHOULDER - SILL) / 2 } as const;
/** From the shoulder over the crown, as half the roof: how far out, and how high. */
const OVER = Array.from({ length: 9 }, (_, i) => {
  const t = (i / 8) * (Math.PI / 2);
  return [WIDE * Math.cos(t) ** 0.55, SHOULDER + (CROWN - SHOULDER) * Math.sin(t) ** 0.9] as const;
});

function car(m: Mould, from: number, leading: boolean) {
  const gap = 0.28;
  const [near, far] = [from + (leading ? NOSE : gap), from + CAR - gap];
  const middle = -(near + far) / 2;
  const half = (far - near) / 2;
  for (const side of [1, -1] as const) {
    m.quad([side * WIDE, FLAT.y, middle], [0, 0, -side * half], [0, FLAT.half, 0], {
      ink: CREAM.ink,
      kind: ON.side,
    });
    m.quad([side * (WIDE - 0.05), SILL - 0.2, middle], [0, 0, -side * half], [0, 0.21, 0], {
      ink: "8f2338",
    });
    for (const [i, [x, y]] of OVER.entries()) {
      const next = OVER[i + 1];
      if (!next) continue;
      m.quad(
        [(side * (x + next[0])) / 2, (y + next[1]) / 2, middle],
        [0, 0, -side * half],
        [(side * (next[0] - x)) / 2, (next[1] - y) / 2, 0],
        { ...ROOF, ink: i < 2 ? CREAM.ink : ROOF.ink },
      );
    }
  }
  // Ends: a wall, and the bellows between two cars.
  for (const end of leading ? [far] : [near, far]) {
    m.box(
      [0, (SILL + CROWN) / 2 - 0.16, -end],
      [WIDE - 0.05, (CROWN - SILL) / 2 - 0.18, 0.03],
      CREAM,
    );
    m.box([0, 2.55, -end], [0.5, 1.05, gap + 0.04], UNDER);
  }
  // On the roof: its cooling, and by the nose the arm that reaches for the wire.
  m.box([0, CROWN + 0.13, middle], [0.72, 0.16, 1.7], { ink: "d5d8e0" });
  m.box([0, CROWN + 0.1, middle - 5.4], [0.6, 0.12, 0.9], { ink: "c5c9d4" });
  if (leading) {
    const z = -(near + 4.2);
    m.pipe(
      [
        [-0.55, CROWN + 0.05, z - 0.5],
        [0, CROWN + 0.72, z + 0.75],
        [0, 6.28, z - 0.35],
      ],
      0.032,
      UNDER,
    );
    m.pipe(
      [
        [0.55, CROWN + 0.05, z - 0.5],
        [0, CROWN + 0.72, z + 0.75],
      ],
      0.032,
      UNDER,
    );
    m.rod([-0.85, 6.3, z - 0.35], [0.85, 6.3, z - 0.35], 0.03, UNDER);
  }
  // Under it: what it carries, and two bogies.
  m.box([0, 0.86, middle], [1.15, 0.24, 2.7], UNDER);
  for (const at of [near + 2.9, far - 2.9]) {
    m.box([0, 0.82, -at], [1.12, 0.13, 1.45], UNDER);
    for (const d of [-0.85, 0.85]) {
      m.rod(
        [-0.86, LINE.rail + 0.36, -at + d],
        [0.86, LINE.rail + 0.36, -at + d],
        0.36,
        { ink: "4a4860" },
        { sides: 14, caps: { ink: "6d6c86" } },
      );
    }
  }
}

/** The near end: the car's own section drawn in to a rounded nose, its brow leaning back. */
function nose(m: Mould) {
  const half: (readonly [number, number])[] = [
    [WIDE - 0.16, SILL - 0.66],
    [WIDE - 0.05, SILL - 0.3],
    [WIDE, SILL],
    [WIDE, 1.9],
    [WIDE, 2.4],
    [WIDE, 2.9],
    [WIDE, 3.3],
    ...OVER,
  ];
  const whole = [
    ...half,
    ...half
      .slice(0, -1)
      .map(([x, y]) => [-x, y] as const)
      .toReversed(),
  ];
  const steps = 14;
  const rows = Array.from({ length: steps + 1 }, (_, i) => {
    const a = (i / steps) * (Math.PI / 2);
    const broad = Math.sin(a) ** 0.52;
    const high = Math.max(Math.sin(a), 1e-4) ** 0.6;
    const back = 1 - Math.cos(a) ** 0.86;
    return whole.map(([x, y]): Vec => {
      const at = 2.05 + (y - 2.05) * (y > 2.05 ? high : 0.3 * high + 0.7);
      const brow = Math.max(0, (at - 2.1) / 2.4) ** 1.5 * 0.85;
      return [x * broad, at, -(back + brow * (1 - back)) * NOSE];
    });
  });
  m.skin(rows, { ink: CREAM.ink, kind: ON.front });
  m.box([0, 1.02, -0.02], [0.2, 0.1, 0.16], UNDER);
}

/** How far inside a box with rounded corners a point is: less than 0, outside. */
const within = (p: V2, [w, h, r]: readonly [F, number, number]): F => {
  const d = abs(p)
    .sub(vec2(w.sub(r), h - r))
    .toVar();
  return length(max(d, vec2(0, 0)))
    .add(min(max(d.x, d.y), 0))
    .sub(r)
    .negate();
};

/** The side's windows and doors about a point so far along and so high: how far inside the nearest pane it is, which pane, and how near a door's edge. */
function panes(s: F, y: F) {
  const cell = floor(s.div(DOORS)).toVar();
  const x = s.sub(cell.add(0.5).mul(DOORS)).toVar();
  const near = abs(x).toVar();
  const side = step(0, x).toVar();
  const carriage = floor(cell.div(3)).toVar();
  const nth = cell.sub(carriage.mul(3)).toVar();
  // At a car's ends the window is a short one.
  const last = max(step(nth, 0.5).mul(side.oneMinus()), step(1.5, nth).mul(side)).toVar();
  const half = mix(float(0.95), 0.6, last).toVar();
  const wide = within(vec2(near.sub(1).sub(half), y.sub(2.86)), [half, 0.5, 0.14]);
  const shut = within(vec2(near.sub(0.36), y.sub(2.78)), [float(0.24), 0.58, 0.1]);
  // Where the driver sits there is only the side.
  const cab = step(s, CAB).toVar();
  return {
    pane: mix(max(wide, shut), float(-1), cab).toVar(),
    which: cell.mul(4).add(side.mul(2)).add(step(near, 0.8)).toVar(),
    door: abs(max(near.sub(0.7), abs(y.sub(2.5)).sub(1.08))).add(cab),
    leaf: near.add(cab),
  };
}

/** How much of the light is on in there at an hour of the clock. */
const lightsOn = (clock: F): F =>
  smoothstep(16.4, 18, clock)
    .mul(step(clock, 21.5))
    .add(step(21.5, clock))
    .add(step(clock, 5))
    .min(1);

/**
 * What a pane shows: the sky and the water it faces, strongest along it, and
 * through it only how light it is in there, `within`.
 */
function glazed(
  u: Later,
  sky: OpenSky,
  { look, hour }: Pick<Spot, "look" | "hour">,
  { normal, behind, lit }: { readonly normal: V3; readonly behind: V3; readonly lit: F },
): V3 {
  const way = reflect(look, normal).toVar();
  const mirrored = vec3(way.x, abs(way.y).max(0.006), way.z).normalize();
  const seen = sky.toward(mirrored, hour, u.pixel, float(0)).toVar();
  // Under the horizon it is the water it faces: the same sky, deeper.
  const under = smoothstep(0.004, -0.004, way.y);
  seen.assign(mix(seen, seen.mul(vec3(0.7, 0.76, 0.9)), under));
  const along = pow(abs(look.dot(normal)).oneMinus().clamp(0, 1), 2.2);
  return mix(behind, seen, mix(along.mul(0.4).add(0.56), along.mul(0.5).add(0.14), lit));
}

/** Its side: cream with a red band, the seams of its doors, and the glass. */
function sided(u: Later, sky: OpenSky, spot: Spot, paint: Paint) {
  const { own, normal, look, light, far, clock } = spot;
  const pixel = u.pixel.mul(far).toVar();
  const run = pixel.div(max(abs(look.x), 0.05)).toVar();
  const soft = max(run, pixel).mul(0.7).toVar();
  const [s, y] = [own.z.negate().toVar(), own.y.toVar()];
  const { pane, which, door, leaf } = panes(s, y);
  paint.ink.assign(livery(paint.ink, y, float(1.86), pixel));
  paint.ink.mulAssign(smoothstep(soft.add(0.014), 0.006, door).mul(-0.38).add(1));
  paint.ink.mulAssign(smoothstep(soft.add(0.01), 0.004, leaf).mul(step(y, 3.5)).mul(-0.3).add(1));
  // A rubber round each pane, in its own shade.
  paint.ink.assign(mix(paint.ink, DARK, smoothstep(soft.negate(), soft, pane.add(0.045))));
  const glass = smoothstep(soft.negate(), soft, pane).toVar();
  If(glass.greaterThan(0.002), () => {
    const chance = hash(vec2(which, 3.7)).toVar();
    const lit = max(light.night, lightsOn(clock)).mul(u.lamps.min(1)).toVar();
    // Blinds, each as far down as somebody left it.
    const down = float(3.36).sub(step(0.34, chance).mul(0.2).add(step(0.72, chance).mul(0.26)));
    const blind = smoothstep(soft.negate(), soft, y.sub(down)).toVar();
    const warm = mix(vec3(1.08, 0.64, 0.32), vec3(1.5, 1.16, 0.74), smoothstep(2.3, 3.3, y));
    const cloth = mix(
      vec3(0.86, 0.8, 0.74).mul(light.middle.add(0.35)),
      vec3(1.05, 0.8, 0.52),
      lit,
    );
    const behind = mix(mix(light.zenith.mul(0.34), DARK, 0.4), warm, lit).toVar();
    behind.assign(mix(behind, cloth, blind));
    behind.mulAssign(
      smoothstep(soft.add(0.012), 0.004, abs(y.sub(down)))
        .mul(-0.4)
        .add(1),
    );
    // No two panes hang quite alike, so what they show breaks from one to the next.
    const hung = normal
      .add(vec3(0, chance.sub(0.5).mul(0.05), fract(chance.mul(7.3)).sub(0.5).mul(0.05)))
      .normalize();
    const shown = glazed(u, sky, spot, { normal: hung, behind, lit }).toVar();
    // It is set in: the frame's own shade lies along its top.
    shown.mulAssign(
      smoothstep(0.05, 0, pane)
        .mul(smoothstep(2.8, 3.2, y))
        .mul(-0.45)
        .add(1),
    );
    shines(paint, shown, glass);
  });
}

/** Cream, a red band whose middle is at `band`, a gold line over it and a red one under the roof. */
function livery(ink: V3, y: F, band: F, pixel: F): V3 {
  const soft = max(pixel, 0.008).toVar();
  const painted = mix(
    ink,
    RED,
    max(
      smoothstep(soft, soft.negate(), abs(y.sub(band)).sub(0.25)),
      smoothstep(soft, soft.negate(), abs(y.sub(3.6)).sub(0.045)),
    ),
  );
  return mix(
    painted,
    vec3(0.98, 0.78, 0.5),
    smoothstep(soft, soft.negate(), abs(y.sub(band).sub(0.31)).sub(0.016)),
  );
}

/** Its face: the band swept down across it, one dark pane from side to side, where it is going, and its lamps. */
function faced(u: Later, sky: OpenSky, spot: Spot, paint: Paint) {
  const { own, normal, light, far, clock, hour } = spot;
  const pixel = u.pixel.mul(far).toVar();
  const p = vec2(own.x, own.y).toVar();
  const out = abs(p.x).div(WIDE).clamp(0, 1).toVar();
  const ahead = smoothstep(0.9, 0.25, own.z.negate().div(NOSE)).toVar();
  const swept = out.mul(out).oneMinus().mul(0.16);
  paint.ink.assign(livery(paint.ink, p.y, float(1.86).sub(swept), pixel));
  paint.ink.assign(mix(paint.ink, vec3(0.36, 0.35, 0.46), smoothstep(1.2, 1.17, p.y)));
  const cut = (inside: F) => smoothstep(pixel.negate(), pixel, inside).mul(ahead);
  const visor = within(p.sub(vec2(0, 2.84)), [float(1.3), 0.6, 0.3]).toVar();
  paint.ink.assign(mix(paint.ink, DARK, cut(visor.add(0.05))));
  const lit = max(light.night, lightsOn(clock)).mul(u.lamps.min(1)).toVar();
  const glass = cut(visor).toVar();
  If(glass.greaterThan(0.002), () => {
    const behind = mix(
      light.zenith.mul(0.3).add(0.02),
      mix(vec3(0.62, 0.4, 0.3), vec3(0.16, 0.14, 0.26), smoothstep(2.3, 3, p.y)),
      lit.mul(0.8),
    );
    const shown = glazed(u, sky, spot, { normal, behind, lit: lit.mul(0.5) }).toVar();
    const wiper = abs(p.x.abs().sub(0.3).sub(p.y.sub(2.26).mul(0.9)));
    shown.mulAssign(
      smoothstep(pixel.add(0.012), 0.004, wiper).mul(step(p.y, 2.72)).mul(-0.5).add(1),
    );
    // Where it is going, in lights behind the glass.
    const board = within(p.sub(vec2(0, 3.24)), [float(0.42), 0.095, 0.03]).toVar();
    const letters = step(0.42, hash(vec2(floor(p.x.mul(21)), floor(p.y.mul(28)))))
      .mul(step(abs(p.y.sub(3.24)), 0.055))
      .mul(step(abs(p.x), 0.34));
    shown.assign(
      mix(shown, mix(vec3(0.08, 0.07, 0.13), vec3(1.5, 0.9, 0.34), letters), cut(board)),
    );
    shines(paint, shown, glass);
  });
  // White as it comes, red as it goes.
  const lamp = within(vec2(abs(p.x).sub(0.86), p.y.sub(2.02).sub(abs(p.x).sub(0.86).mul(0.18))), [
    float(0.25),
    0.062,
    0.06,
  ]).toVar();
  paint.ink.assign(mix(paint.ink, DARK, cut(lamp.add(0.035))));
  shines(
    paint,
    select(sinceIn(hour).lessThan(0.4), vec3(2.3, 2.1, 1.7), vec3(1.7, 0.16, 0.14)),
    cut(lamp),
  );
}

function drawn(u: Later, sky: OpenSky, spot: Spot, paint: Paint) {
  paint.gloss.assign(0.4);
  on(spot.kind, ON.side, () => sided(u, sky, spot, paint));
  on(spot.kind, ON.front, () => faced(u, sky, spot, paint));
}

/** What its windows throw on a point beside it: bars of light that run over the deck as it comes in. */
export function windowLight(u: Later, at: V3, normal: V3, clock: F): V3 {
  const near = trainAt(clock).toVar();
  const s = at.z.negate().sub(near).toVar();
  const off = at.x.sub(LINE.x + WIDE).toVar();
  const beside = smoothstep(0, 1.2, s)
    .mul(smoothstep(TRAIN.long, TRAIN.long - 1.2, s))
    .mul(step(-0.2, off));
  const x = abs(
    abs(fract(s.div(DOORS)).sub(0.5))
      .mul(DOORS)
      .sub(1.95),
  ).toVar();
  const blur = off.mul(0.09).add(0.06);
  const bars = smoothstep(float(0.95).add(blur), float(0.95).sub(blur), x).mul(0.75).add(0.25);
  const facing = max(normal.x.negate().mul(0.75).add(normal.y.mul(0.35)).add(0.12), 0);
  const fall = exp(off.mul(-0.16)).mul(facing);
  return vec3(1, 0.74, 0.42)
    .mul(bars)
    .mul(beside)
    .mul(fall)
    .mul(lightsOn(clock))
    .mul(u.lamps)
    .mul(1.5);
}

/** The hours the line can be seen at from the eye: an hour back where a ring hangs turned, then on through ring after ring, and all of them again past the keeper. */
const SEEN = { back: 1, on: 5 } as const;

export function train(u: Later, sky: OpenSky, show: Show): Mesh {
  const m = mould();
  for (let i = 0; i < CARS; i++) car(m, i * CAR, i === 0);
  nose(m);
  const each = SEEN.back + SEEN.on + 1;
  const index = float(instanceIndex);
  const hours = index
    .mod(each)
    .sub(SEEN.back)
    .mul(u.each)
    .add(floor(index.div(each)).mul(u.day));
  return solid(u, sky, show, m.geometry(), {
    seenAt: { hours, count: each * 2 },
    place: (own) => own.add(vec3(LINE.x, 0, trainAt(u.hour.add(hours)).negate())),
    detail: (spot, paint) => drawn(u, sky, spot, paint),
  });
}
