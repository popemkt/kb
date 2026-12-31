/**
 * The figures an instrument maker cuts in a scale: the roman hours and the
 * twelve signs, each a few strokes drawn here, so no font is loaded and a
 * figure is ink like any other (`InkShape`). A figure stands in a box one
 * high about its own centre; `figuresOn` sets a run of them on a ring, their
 * feet to the centre.
 */
import { TAU } from "../scene/math";
import type { Point, Stroke } from "./schematic";

/** The broad and the fine stroke of a figure one high. */
const BROAD = 0.15;
const FINE = 0.065;

const line = (width: number, ...points: readonly Point[]): Stroke => ({ points, width });

/** An arc about `x y`, from `from` to `to` (degrees, either way round). */
function arc(x: number, y: number, r: number, from: number, to: number): Point[] {
  const n = Math.max(3, Math.ceil(Math.abs(to - from) / 20));
  return Array.from({ length: n + 1 }, (_, i): Point => {
    const t = ((from + ((to - from) * i) / n) * Math.PI) / 180;
    return [x + r * Math.cos(t), y + r * Math.sin(t)];
  });
}

/** The letters the hours are cut in: each its strokes from its left edge, and how wide it stands. */
const LETTERS = {
  I: { width: 0.22, strokes: [line(BROAD, [0.11, -0.5], [0.11, 0.5])] },
  V: {
    width: 0.64,
    strokes: [line(BROAD, [0.09, 0.5], [0.33, -0.5]), line(FINE, [0.33, -0.5], [0.56, 0.5])],
  },
  X: {
    width: 0.66,
    strokes: [line(BROAD, [0.09, 0.5], [0.57, -0.5]), line(FINE, [0.56, 0.5], [0.1, -0.5])],
  },
} as const satisfies Record<string, { width: number; strokes: readonly Stroke[] }>;

/** The hours as a clock's face cuts them. */
const HOURS = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"] as const;
const LETTER_GAP = 0.08;

const isLetter = (letter: string): letter is keyof typeof LETTERS => letter in LETTERS;

/** The roman figure for an hour, 1–12. */
export function hourFigure(hour: number): readonly Stroke[] {
  const letters = (HOURS[(((hour - 1) % 12) + 12) % 12] ?? "XII").split("").filter(isLetter);
  const width = letters.reduce((sum, l) => sum + LETTERS[l].width + LETTER_GAP, -LETTER_GAP);
  let x = -width / 2;
  return letters.flatMap((letter) => {
    const left = x;
    x += LETTERS[letter].width + LETTER_GAP;
    return LETTERS[letter].strokes.map((s) => ({
      ...s,
      points: s.points.map(([px, py]): Point => [left + px, py]),
    }));
  });
}

const SIGN = 0.095;
const sign = (...runs: readonly (readonly Point[])[]): readonly Stroke[] =>
  runs.map((points) => ({ points, width: SIGN }));

/** The twelve signs, from the ram, as an almanac draws them. */
export const SIGNS: readonly (readonly Stroke[])[] = [
  sign(
    [[0, -0.5], [0, 0.14], ...arc(-0.2, 0.2, 0.2, -10, 215)],
    [[0, 0.14], ...arc(0.2, 0.2, 0.2, 190, -35)],
  ),
  sign(arc(0, -0.18, 0.28, 90, 450), arc(0, 0.5, 0.4, 195, 345)),
  sign(
    [
      [-0.15, -0.36],
      [-0.15, 0.36],
    ],
    [
      [0.15, -0.36],
      [0.15, 0.36],
    ],
    arc(0, 0.84, 0.54, 236, 304),
    arc(0, -0.84, 0.54, 56, 124),
  ),
  sign(
    arc(-0.25, 0.1, 0.13, 0, 360),
    arc(-0.02, 0.02, 0.38, 162, 35),
    arc(0.25, -0.1, 0.13, 0, 360),
    arc(0.02, -0.02, 0.38, -18, -145),
  ),
  sign(arc(-0.25, -0.12, 0.13, 0, 360), [
    ...arc(-0.02, 0.2, 0.26, 220, -30),
    [0.14, -0.2],
    [0.18, -0.4],
    [0.38, -0.36],
  ]),
  sign(
    [
      [-0.42, 0.38],
      [-0.42, -0.36],
    ],
    [...arc(-0.29, 0.24, 0.13, 180, 0), [-0.16, -0.36]],
    [...arc(-0.03, 0.24, 0.13, 180, 0), [0.1, -0.24], [0.26, -0.48]],
    [[0.1, 0.12], ...arc(0.23, 0.08, 0.14, 120, -60), [0, -0.44]],
  ),
  sign(
    [
      [-0.42, -0.36],
      [0.42, -0.36],
    ],
    [[-0.42, -0.1], [-0.16, -0.1], ...arc(0, 0.12, 0.25, 232, -52), [0.16, -0.1], [0.42, -0.1]],
  ),
  sign(
    [
      [-0.42, 0.38],
      [-0.42, -0.36],
    ],
    [...arc(-0.29, 0.24, 0.13, 180, 0), [-0.16, -0.36]],
    [...arc(-0.03, 0.24, 0.13, 180, 0), [0.1, -0.28], [0.2, -0.42], [0.44, -0.3]],
    [
      [0.32, -0.18],
      [0.45, -0.3],
      [0.33, -0.44],
    ],
  ),
  sign(
    [
      [-0.4, -0.4],
      [0.4, 0.4],
    ],
    [
      [0.06, 0.4],
      [0.4, 0.4],
      [0.4, 0.06],
    ],
    [
      [-0.34, 0],
      [0, -0.34],
    ],
  ),
  sign(
    [
      [-0.44, 0.34],
      [-0.26, 0.2],
      [-0.24, -0.26],
    ],
    [[-0.24, 0.16], ...arc(-0.1, 0.2, 0.14, 150, 0), [0.06, -0.2], [-0.06, -0.48]],
    arc(0.22, -0.16, 0.16, 180, -180),
  ),
  sign(
    [
      [-0.44, 0.06],
      [-0.24, 0.26],
      [-0.1, 0.06],
      [0.1, 0.26],
      [0.24, 0.06],
      [0.44, 0.26],
    ],
    [
      [-0.44, -0.26],
      [-0.24, -0.06],
      [-0.1, -0.26],
      [0.1, -0.06],
      [0.24, -0.26],
      [0.44, -0.06],
    ],
  ),
  sign(arc(-0.68, 0, 0.5, -48, 48), arc(0.68, 0, 0.5, 132, 228), [
    [-0.36, 0],
    [0.36, 0],
  ]),
];

/** `figure` set at `at`, `size` high, its up turned to `up` (radians from +x). */
export function figureAt(
  figure: readonly Stroke[],
  at: Point,
  size: number,
  up: number,
): readonly Stroke[] {
  const [c, s] = [Math.cos(up - Math.PI / 2), Math.sin(up - Math.PI / 2)];
  return figure.map(({ points, width }) => ({
    width: width * size,
    points: points.map(
      ([x, y]): Point => [at[0] + size * (x * c - y * s), at[1] + size * (x * s + y * c)],
    ),
  }));
}

/** `figures` round a ring of `radius`, the last of them at `top` and the rest clockwise to it, `size` high. */
export const figuresOn = (
  figures: readonly (readonly Stroke[])[],
  radius: number,
  size: number,
  top = Math.PI / 2,
): readonly Stroke[] =>
  figures.flatMap((figure, i) => {
    const t = top - ((i + 1) / figures.length) * TAU;
    return figureAt(figure, [radius * Math.cos(t), radius * Math.sin(t)], size, t);
  });
