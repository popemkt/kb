/**
 * The train: three cars, a rounded nose at either end. At the stop its first
 * door opens on a lit entry. It is wherever its hour has it (`lineAt`), so it
 * is drawn once for every hour the line is seen at, and each shows only where
 * that hour is. What is painted on it is `livery.ts`'s.
 */
import type { Mesh } from "three/webgpu";
import { abs, exp, float, fract, instanceIndex, max, smoothstep, step, vec3 } from "three/tsl";
import { hoursAbout } from "./almanac";
import type { Show } from "../open-sky/easel";
import type { OpenSky } from "../open-sky/open-sky";
import type { F, Later, V3 } from "./air";
import { CAR, CREAM, lightsOn, NOSE, ON, painted, SHOULDER, SILL, WIDE } from "./livery";
import { mould, type Mould, type Stuff, type Vec } from "./mould";
import { LINE } from "./plan";
import { solid, type Spot } from "./solid";
import { DOORS, TRAIN } from "./timetable";

/** The top of its roof, over the water. */
const CROWN = 4.5;
const ROOF: Stuff = { ink: "b9bfcc", kind: ON.roof };
const UNDER: Stuff = { ink: "2b2a40" };

/** What joins two cars, and how far each stops short of the other. */
const FOLD: Stuff = { ink: "55526e", kind: ON.fold };
const GAP = 0.28;
/** Its near side's skin: from the skirt up to the shoulder it is flat, and carries the windows. */
const FLAT = { y: (SILL + SHOULDER) / 2, half: (SHOULDER - SILL) / 2 } as const;
/** From the shoulder over the crown, as half the roof: how far out, and how high. */
const OVER = Array.from({ length: 9 }, (_, i) => {
  const t = (i / 8) * (Math.PI / 2);
  return [WIDE * Math.cos(t) ** 0.55, SHOULDER + (CROWN - SHOULDER) * Math.sin(t) ** 0.9] as const;
});

/** All the way round it, from one side's skirt over the crown to the other's. */
const SECTION = (() => {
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
  const back = half
    .slice(0, -1)
    .map(([x, y]) => [-x, y] as const)
    .toReversed();
  return [...half, ...back];
})();
/** That section drawn in to so much of itself, so far along. */
const drawnIn = (much: number, along: number): Vec[] =>
  SECTION.map(([x, y]) => [x * much, FLAT.y + (y - FLAT.y) * much, -along]);

/** One car, `from` so far along: an end that is the train's own gives way to its nose. */
function car(m: Mould, from: number) {
  const leading = from === 0;
  const last = from + CAR > TRAIN.long - 1;
  const [near, far] = [from + (leading ? NOSE : GAP), from + CAR - (last ? NOSE : GAP)];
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
  // Ends: a wall, its edge turned in, and the folds between two cars.
  for (const [end, out] of [
    ...(leading ? [] : [[near, -1] as const]),
    ...(last ? [] : [[far, 1] as const]),
  ]) {
    const rows = [drawnIn(1, end), drawnIn(0.975, end + out * 0.05), drawnIn(0, end + out * 0.05)];
    m.skin(out > 0 ? rows : rows.toReversed(), { ink: CREAM.ink, kind: ON.end });
  }
  if (!last) {
    m.skin(
      [0, 1].map((t) => drawnIn(0.9, far + t * GAP * 2)),
      FOLD,
    );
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

/** What stands behind the first door: a floor, a ceiling with its light, the far door, and the partition before the seats with a rail to hold. */
function entry(m: Mould) {
  const z = -DOORS / 2;
  const wall: Stuff = { ink: "efd9bd", kind: ON.entry };
  const steel: Stuff = { ink: "d9dce6", kind: ON.entry };
  m.box([0, 1.31, z], [WIDE - 0.03, 0.02, 1.2], { ink: "8d6f6a", kind: ON.entry });
  m.box([0, 3.66, z], [WIDE - 0.03, 0.02, 1.2], wall);
  m.box([0, 3.62, z], [0.16, 0.02, 1], { ink: "fff3d6", kind: ON.light });
  m.box([-WIDE + 0.06, 2.48, z], [0.02, 1.16, 1.2], wall);
  m.box([0, 2.48, z - 1.2], [WIDE - 0.03, 1.16, 0.03], wall);
  m.box([0.35, 1.9, z - 1.16], [0.5, 0.5, 0.02], { ink: "3f6f94", kind: ON.entry });
  for (const x of [WIDE - 0.3, -0.35])
    m.rod([x, 1.33, z - 1.06], [x, 3.64, z - 1.06], 0.022, steel);
}

/** An end of the train: the car's own section drawn in to a rounded nose, its brow leaning back. */
function nose(m: Mould, end: "near" | "far") {
  const steps = 14;
  const rows = Array.from({ length: steps + 1 }, (_, i) => {
    const a = (i / steps) * (Math.PI / 2);
    const broad = Math.sin(a) ** 0.52;
    const high = Math.max(Math.sin(a), 1e-4) ** 0.6;
    const back = 1 - Math.cos(a) ** 0.86;
    return SECTION.map(([x, y]): Vec => {
      const at = 2.05 + (y - 2.05) * (y > 2.05 ? high : 0.3 * high + 0.7);
      const brow = Math.max(0, (at - 2.1) / 2.4) ** 1.5 * 0.85;
      return [x * broad, at, -(back + brow * (1 - back)) * NOSE];
    });
  });
  // The far end is the near one turned about.
  const turned = rows.map((row) =>
    row.map(([x, y, z]): Vec => (end === "near" ? [x, y, z] : [-x, y, -TRAIN.long - z])),
  );
  m.skin(turned, { ink: CREAM.ink, kind: ON.front });
  m.box([0, 1.02, end === "near" ? -0.02 : 0.02 - TRAIN.long], [0.2, 0.1, 0.16], UNDER);
}

/** How far a point is along the train from its near end and off its side, and whether it is beside it at all. */
function besideIt(at: V3, near: F) {
  const s = at.z.negate().sub(near).toVar();
  const off = at.x.sub(LINE.x + WIDE).toVar();
  const beside = smoothstep(0, 1.2, s)
    .mul(smoothstep(TRAIN.long, TRAIN.long - 1.2, s))
    .mul(step(-0.2, off))
    .toVar();
  return { s, off, beside };
}

/** How much of the sky it leaves to a point low beside it. */
export function besideTrain(u: Later, { at, nth }: Pick<Spot, "at" | "nth">): F {
  const { off, beside } = besideIt(at, u.almanac.lineAt(nth).near);
  return beside
    .mul(exp(off.max(0).mul(-0.9)))
    .mul(-0.45)
    .add(1);
}

/** What its windows throw on a point beside it: bars of light that run over the deck as it comes in. */
export function windowLight(
  u: Later,
  { at, normal, clock, nth }: Pick<Spot, "at" | "normal" | "clock" | "nth">,
): V3 {
  const { near, open } = u.almanac.lineAt(nth);
  const { s, off, beside } = besideIt(at, near);
  const x = abs(
    abs(fract(s.div(DOORS)).sub(0.5))
      .mul(DOORS)
      .sub(1.95),
  ).toVar();
  const blur = off.mul(0.09).add(0.06);
  const bars = smoothstep(float(0.95).add(blur), float(0.95).sub(blur), x).mul(0.75).add(0.25);
  const facing = max(normal.x.negate().mul(0.75).add(normal.y.mul(0.35)).add(0.12), 0);
  const fall = exp(off.mul(-0.16)).mul(facing);
  // What the open door lets out lies wider and brighter than all of them.
  const doorway = exp(
    s
      .sub(DOORS / 2)
      .div(off.mul(0.35).add(0.75))
      .pow(2)
      .negate(),
  ).mul(open);
  return vec3(1, 0.74, 0.42)
    .mul(max(bars, doorway.mul(2)))
    .mul(beside)
    .mul(fall)
    .mul(lightsOn(clock))
    .mul(u.lamps)
    .mul(1.5);
}

/** The hours the line can be seen at from the eye: an hour back where a ring hangs turned, then on through ring after ring. */
const SEEN = { back: 1, on: 5 } as const;

export function train(u: Later, sky: OpenSky, show: Show): Mesh {
  const m = mould();
  for (let i = 0; i < TRAIN.cars; i++) car(m, i * CAR);
  nose(m, "near");
  nose(m, "far");
  entry(m);
  const hours = hoursAbout(SEEN.back, SEEN.on);
  const nth = hours.nth(float(instanceIndex));
  return solid(u, sky, show, m.geometry(), {
    seenAt: { nth, count: hours.count },
    place: (own) => own.add(vec3(LINE.x, 0, u.almanac.lineAt(nth).near.negate())),
    detail: (spot, paint) => painted(u, sky, spot, paint),
  });
}
