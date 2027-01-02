/**
 * Cumulus as an animator builds it: billows on billows on billows. A cloud
 * is a few columns of great billows; each great billow carries the same
 * cluster of smaller ones, mirrored, turned and scaled, so a whole sky is
 * one cluster (`cluster`) drawn once for each great billow (`heap`).
 *
 * Measured in a cloud's own half widths, its foot at y 0. Every ball has a
 * depth (z, toward the eye), so the painter that draws them as shaded discs
 * sorts them by what is nearest at each pixel.
 */
import type { Rng } from "../scene/rng";
import { lerp, TAU } from "../scene/math";

/**
 * A ball: its centre, its radius, the way the billow it grew on faces, and
 * how much of that it takes for its own. The smaller the ball the more, so a
 * cloud is round masses with a crisp, billowing outline, never gravel.
 */
interface Ball {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly r: number;
  readonly outX: number;
  readonly outY: number;
  readonly lent: number;
}

/** How many smaller billows one carries, from the greatest down. */
const CARRIES = [15, 9, 6] as const;
/** How much of its parent's facing a ball of each order takes. */
const LENT = [0.2, 0.34, 0.66, 0.86] as const;

/** About how large a billow is against the one that carries it. */
const TYPICAL = 0.38;

/** A unit billow and all it carries, order by order from the greatest: most on its upper side, turned to the eye. */
export function cluster(rng: Rng): readonly (readonly Ball[])[] {
  const orders: Ball[][] = LENT.map(() => []);
  const grow = (ball: Ball, order: number) => {
    orders[order]?.push(ball);
    const count = CARRIES[order];
    if (count === undefined) return;
    for (let i = 0; i < count; i++) {
      const angle = rng.next() * TAU;
      const near = rng.range(-0.25, 1);
      const side = Math.sqrt(1 - near * near);
      const dx = Math.cos(angle) * side;
      const dy = Math.abs(Math.sin(angle) * side) * 1.15 - 0.3;
      const r = ball.r * lerp(0.26, 0.56, rng.next() ** 1.4);
      const out = ball.r * rng.range(0.8, 0.98);
      grow(
        {
          x: ball.x + dx * out,
          y: ball.y + dy * out,
          z: ball.z + near * out * 0.9,
          r,
          // Of its own way out and its parent's: what it carries in turn faces as it does.
          outX: lerp(dx, ball.outX, order === 0 ? 0 : 0.55),
          outY: lerp(dy, ball.outY, order === 0 ? 0 : 0.55),
          lent: LENT[order + 1] ?? 1,
        },
        order + 1,
      );
    }
  };
  grow({ x: 0, y: 0, z: 0, r: 1, outX: 0, outY: 0.3, lent: LENT[0] }, 0);
  return orders;
}

/** How many orders of a great billow `size` texels across its half can be told apart in a picture: a ball much under a texel is not worth drawing. */
export function ordersSeen(size: number): number {
  const finest = Math.floor(Math.log(0.5 / size) / Math.log(TYPICAL));
  return Math.min(LENT.length, Math.max(1, finest + 1));
}

/** A great billow of a cloud. */
export interface Billow {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly r: number;
}

export type CloudKind = "tower" | "bank";

/** How tall each kind stands in its picture against its width, its crown and its foot kept inside. */
const SHAPES = {
  tower: { columns: [4, 6], spread: 0.6, fat: [0.17, 0.25], tall: 1.84 },
  bank: { columns: [7, 9], spread: 0.78, fat: [0.1, 0.17], tall: 0.92 },
} as const;

/** One cloud: columns of great billows, a tower's highest in the middle, a bank's all low. */
export function heap(kind: CloudKind, rng: Rng): readonly Billow[] {
  const { columns, spread, fat: fats } = SHAPES[kind];
  const count = rng.int(columns[0], columns[1]);
  const crown = Math.floor(count / 2);
  const billows: Billow[] = [];
  for (let column = 0; column < count; column++) {
    const x = ((column / (count - 1)) * 2 - 1) * spread + rng.range(-0.07, 0.07);
    const middle = 1 - Math.abs(x) ** 1.6;
    const top =
      kind === "bank"
        ? rng.range(0.14, 0.46) * (0.4 + 0.6 * middle)
        : column === crown
          ? 1.42
          : rng.range(0.3, 1.12) * (0.35 + 0.65 * middle);
    const fat = rng.range(fats[0], fats[1]);
    const steps = Math.ceil(top / (fat * 0.5)) + 2;
    for (let step = 0; step < steps; step++) {
      const v = step / (steps - 1);
      const r = fat * lerp(1.12, 0.62, v) * rng.range(0.85, 1.15);
      billows.push({
        x: x + rng.range(-0.55, 0.55) * fat * (1 - v * 0.4) + Math.sin(v * 3 + column) * 0.05,
        y: v * Math.max(0.02, top - r * 0.4),
        z: rng.range(-0.15, 0.15),
        r,
      });
    }
  }
  return billows;
}

/** Where a cloud stands in the sky: radians right of ahead, and up, by how far it is (0 the farthest, 1 the nearest). */
export interface Cloud {
  readonly kind: CloudKind;
  readonly azimuth: number;
  readonly foot: number;
  readonly width: number;
  readonly near: number;
  readonly mirrored: boolean;
}

/** How much of the sky a picture of it goes round before it repeats (radians). */
export const ROUND = 3.4;

/** What a sky is composed round: where its great cloud stands, and how many of the lesser ones it has (1, all). */
export interface SkyPlan {
  /** Radians right of ahead. */
  readonly great: number;
  readonly cover: number;
}

/**
 * The lowest a sea of cloud is looked down on (the tangent of the fall), how
 * high over the horizon its farthest crests stand, and its strip's height in
 * texels: half the sky's, for its banks lie row over row, and a processor
 * that draws them without a graphics card draws every one.
 */
export const SEA = { from: -0.6, over: 0.03, lines: 328 } as const;

/** How high a tower's crown stands over its foot, against its width. */
export const CROWN = 0.84;

/**
 * A sea of cloud, looked down on from a great height: rows of low banks one
 * before another, each nearer one larger and lower in the sky, as flats stand
 * on a stage. Here and there, most of them far off, a tower stands out of it, no
 * taller than the sea is drawn.
 */
export function cloudSea(rng: Rng): readonly Cloud[] {
  const clouds: Cloud[] = [];
  const rows = 9;
  for (let row = 0; row < rows; row++) {
    const near = row / (rows - 1);
    // As on any level, what is twice as near lies twice as far below the horizon.
    const fall = 0.012 * (-SEA.from / 0.012) ** near;
    const width = lerp(0.3, 1.15, near ** 1.3);
    const count = Math.ceil((ROUND / width) * 1.35);
    const shift = rng.next();
    for (let i = 0; i < count; i++) {
      const at = ((i + shift + rng.range(-0.22, 0.22)) / count - 0.5) * ROUND;
      const tower = rng.chance(0.2 * (1 - near));
      const wide = width * (tower ? rng.range(0.4, 0.62) : rng.range(0.8, 1.25));
      const most = (SEA.over + 0.03 + fall) / CROWN;
      clouds.push({
        kind: tower ? "tower" : "bank",
        azimuth: at,
        width: tower ? Math.min(wide, most) : wide,
        near: near * 0.94,
        foot: -fall - width * 0.1 + rng.range(-0.02, 0.02) * width,
        mirrored: rng.chance(0.5),
      });
    }
  }
  return clouds;
}

/**
 * A sky's clouds, farthest first: a low line all round the horizon, a few
 * towers standing well apart behind, one great cloud with its own low
 * shoulders, and two or three small ones adrift over them. Most of the sky is
 * left open: it is what the rest is seen against.
 */
export function skyful(rng: Rng, { great, cover }: SkyPlan): readonly Cloud[] {
  const clouds: Cloud[] = [];
  const put = (kind: CloudKind, azimuth: number, width: number, near: number, foot = 0) => {
    const turned = ((azimuth / ROUND + 1.5) % 1) - 0.5;
    clouds.push({
      kind,
      azimuth: turned * ROUND,
      width,
      near,
      foot: foot + rng.range(-0.012, 0.004),
      mirrored: rng.chance(0.5),
    });
  };
  const line = Math.round(9 * cover);
  for (let i = 0; i < line; i++) {
    const at = (i / line + rng.range(-0.03, 0.03)) * ROUND;
    put("bank", at, rng.range(0.22, 0.44), (0.3 * i) / line);
  }
  const towers = Math.round(3 * cover);
  for (let i = 0; i < towers; i++) {
    // Spread over what the great cloud leaves, never beside it.
    const at = great + ((i + 1) / (towers + 1) + rng.range(-0.05, 0.05)) * ROUND;
    put("tower", at, rng.range(0.26, 0.4), 0.36 + (i / towers) * 0.24);
  }
  const adrift = Math.round(2 * cover);
  for (let i = 0; i < adrift; i++) {
    const at = great + (0.3 + 0.42 * i + rng.range(-0.06, 0.06)) * ROUND;
    put("bank", at, rng.range(0.14, 0.24), 0.62 + 0.04 * i, rng.range(0.19, 0.31));
  }
  const side = rng.chance(0.5) ? 1 : -1;
  put("bank", great + side * rng.range(0.3, 0.4), rng.range(0.5, 0.62), 0.74);
  put("tower", great, rng.range(0.68, 0.8), 0.9);
  put("bank", great - side * rng.range(0.22, 0.32), rng.range(0.44, 0.6), 1);
  return clouds;
}
