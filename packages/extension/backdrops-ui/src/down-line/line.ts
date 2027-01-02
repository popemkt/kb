/**
 * The line everything lies round, as numbers: where it runs, and which way is
 * up along it. Down is toward it, from every side, so a place in this world is
 * told by how far along the line it is, how far round from up, and how far out.
 */
import { lerp } from "../scene/math";

export type Xyz = readonly [x: number, y: number, z: number];

/** The line at one place: there, the way it runs, up, and the third side. */
export interface Frame {
  readonly at: Xyz;
  readonly along: Xyz;
  readonly up: Xyz;
  readonly side: Xyz;
}

export const plus = (a: Xyz, b: Xyz, by = 1): Xyz => [
  a[0] + b[0] * by,
  a[1] + b[1] * by,
  a[2] + b[2] * by,
];
export const cross = (a: Xyz, b: Xyz): Xyz => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const dot = (a: Xyz, b: Xyz): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const unit = (a: Xyz): Xyz => {
  const size = Math.hypot(...a) || 1;
  return [a[0] / size, a[1] / size, a[2] / size];
};
const between = (a: Xyz, b: Xyz, t: number): Xyz => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];

/** A way through the world in even steps: a place, and which way is up there, six numbers each. */
export function wayOf(rows: Float32Array, step: number, closed: boolean) {
  const count = rows.length / 6;
  const row = (i: number, from: 0 | 3): Xyz => {
    const k = (closed ? ((i % count) + count) % count : Math.min(Math.max(i, 0), count - 1)) * 6;
    return [rows[k + from] ?? 0, rows[k + from + 1] ?? 0, rows[k + from + 2] ?? 0];
  };
  return {
    long: count * step,
    at: (s: number): Frame => {
      const i = Math.floor(s / step);
      const t = s / step - i;
      const along = unit(between(way(i), way(i + 1), t));
      const up = unit(between(row(i, 3), row(i + 1, 3), t));
      return { at: between(row(i, 0), row(i + 1, 0), t), along, up, side: cross(along, up) };
    },
  };
  function way(i: number): Xyz {
    return plus(row(i + 1, 0), row(i - 1, 0), -1);
  }
}
export type Way = ReturnType<typeof wayOf>;

/** The place `out` from the line and turned `round` from up. */
export function placed({ at, up, side }: Frame, round: number, out: number): Xyz {
  const [c, s] = [Math.cos(round) * out, Math.sin(round) * out];
  return [
    at[0] + up[0] * c + side[0] * s,
    at[1] + up[1] * c + side[1] * s,
    at[2] + up[2] * c + side[2] * s,
  ];
}
