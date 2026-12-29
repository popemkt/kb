/**
 * The trails of the Light trails backdrop, as data: the paths light took
 * while the shutter was open, after the owner's reference tile 09, in the
 * hero's own units (frame heights from the burn, y up, at the hero's
 * scale). What a trail is made of and drawn with is `trails.ts`.
 */

/** Points of a curve, left to right: a place along it and a value there. */
export type Pairs = readonly (readonly [x: number, value: number])[];

/** `x, value, x, value, …` as pairs. */
const pairs = (flat: readonly number[]): Pairs =>
  flat.flatMap((x, i) => (i % 2 === 0 ? [[x, flat[i + 1] ?? 0] as const] : []));

/** Where a trail's strands run together: how far either side they gather, how close, and how hot they burn. */
interface Throat {
  readonly x: number;
  readonly reach: number;
  readonly waist: number;
  readonly heat: number;
}

export interface Trail {
  /** The control points of its B-spline: x, y. */
  readonly path: Pairs;
  /** Along its x: how far its strands stand apart, */
  readonly open: Pairs;
  /** its colour, 0 indigo, through cobalt and azure to 0.5 white, then gold to 1 ember, */
  readonly tone: Pairs;
  /** and how brightly it is lit. */
  readonly lit: Pairs;
  readonly throats: readonly Throat[];
  /** Radians its strands turn about the path over a hero unit. */
  readonly twist: number;
  /** How far behind the plane in focus it lies; negative, in front of it. */
  readonly depth: number;
}

export const TRAIL_NAMES = [
  "main",
  "second",
  "silver",
  "indigo",
  "lance",
  "arc",
  "crown",
  "arch",
  "crest",
] as const;
export type TrailName = (typeof TRAIL_NAMES)[number];

/** The trails, by name: the hero that burns, and the paths that meet it, leave it and pass by. */
export const TRAILS: Readonly<Record<TrailName, Trail>> = {
  /** The hero: gold from the upper left, white-hot at the burn, falling away gold to the lower right. */
  main: {
    path: pairs([
      -9.5, 0.2, -8, 0.27, -6.6, 0.22, -5.3, 0.15, -4.1, 0.17, -3.1, 0.225, -2.2, 0.235, -1.45, 0.2,
      -0.85, 0.145, -0.38, 0.074, 0, 0, 0.34, -0.085, 0.66, -0.19, 0.97, -0.315, 1.28, -0.475, 1.6,
      -0.68, 1.95, -0.95, 2.4, -1.35, 3, -1.95,
    ]),
    open: pairs([-7, 0.06, -3.6, 0.03, -2.2, 0.05, -0.7, 0.036, 0.45, 0.03, 0.9, 0.022, 1.6, 0.03]),
    tone: pairs([
      -7, 0.3, -4.4, 0.42, -2.9, 0.72, -0.95, 0.74, -0.3, 0.52, 0, 0.46, 0.36, 0.5, 0.85, 0.74, 1.6,
      0.86,
    ]),
    lit: pairs([-9, 0.4, -4, 0.5, -1.6, 0.62, -0.4, 0.9, 0.1, 1, 2, 0.9]),
    throats: [
      { x: 0, reach: 0.4, waist: 0.1, heat: 1 },
      { x: -3.75, reach: 0.5, waist: 0.25, heat: 0.2 },
    ],
    twist: 0.7,
    depth: 0,
  },
  /** Blue from above, flattening as it runs right, turning gold where the silver one joins it. */
  second: {
    path: pairs([
      -4.2, 1.7, -3, 1.33, -2.1, 1, -1.4, 0.72, -0.88, 0.495, -0.45, 0.31, -0.08, 0.145, 0.24,
      0.005, 0.52, -0.105, 0.8, -0.2, 1.1, -0.28, 1.45, -0.345, 1.9, -0.385, 2.45, -0.375, 3.1,
      -0.315, 3.9, -0.25, 4.8, -0.26, 5.8, -0.33, 7, -0.38, 8.5, -0.33,
    ]),
    open: pairs([-1, 0.05, 0.1, 0.036, 1.3, 0.024, 2.4, 0.04, 5, 0.05]),
    tone: pairs([
      -1.2, 0.2, 0.1, 0.3, 0.5, 0.38, 0.74, 0.52, 0.98, 0.7, 1.6, 0.8, 2.6, 0.66, 3.6, 0.4, 5, 0.24,
    ]),
    lit: pairs([-1.4, 0.4, -0.2, 0.8, 0.7, 1, 2, 0.8, 6, 0.55]),
    throats: [
      { x: 0.86, reach: 0.34, waist: 0.12, heat: 0.62 },
      { x: 3.4, reach: 0.6, waist: 0.2, heat: 0.3 },
    ],
    twist: 0.9,
    depth: 0.12,
  },
  /** One silver line that falls through the wedge between them and leaves under the second. */
  silver: {
    path: pairs([
      -1.7, 1.45, -1.15, 1.03, -0.68, 0.7, -0.27, 0.43, 0.06, 0.225, 0.36, 0.045, 0.62, -0.1, 0.86,
      -0.215, 1.12, -0.315, 1.45, -0.42, 1.9, -0.53, 2.6, -0.66, 3.6, -0.8,
    ]),
    open: pairs([-1, 0.02, 0.2, 0.016, 1.6, 0.03]),
    tone: pairs([-0.6, 0.42, 0.4, 0.46, 0.8, 0.56, 1.1, 0.76, 2, 0.9]),
    lit: pairs([-0.7, 0.3, 0.2, 0.75, 0.8, 1, 1.7, 0.6]),
    throats: [{ x: 0.86, reach: 0.3, waist: 0.2, heat: 0.12 }],
    twist: 1.2,
    depth: 0.05,
  },
  /** Leaves the burn low, joins to white, and falls off steep into violet and ultramarine. */
  indigo: {
    path: pairs([
      -1.6, -0.02, -1.05, -0.005, -0.6, -0.02, -0.25, -0.055, 0.03, -0.11, 0.28, -0.195, 0.5, -0.31,
      0.71, -0.45, 0.92, -0.62, 1.14, -0.83, 1.4, -1.12, 1.8, -1.6,
    ]),
    open: pairs([-0.6, 0.05, 0, 0.036, 0.9, 0.03, 1.3, 0.05]),
    tone: pairs([-0.6, 0.26, 0.2, 0.32, 0.42, 0.5, 0.62, 0.12, 1.1, 0.02]),
    lit: pairs([-0.5, 0, -0.05, 0.4, 0.35, 1, 1.4, 0.8]),
    throats: [{ x: 0.44, reach: 0.3, waist: 0.14, heat: 0.26 }],
    twist: -0.9,
    depth: -0.08,
  },
  /** A gold lance, steep from the top, that turns to run with the rest. */
  lance: {
    path: pairs([
      0.22, 1.7, 0.34, 1.25, 0.44, 0.9, 0.535, 0.62, 0.635, 0.385, 0.755, 0.175, 0.91, -0.005, 1.12,
      -0.13, 1.4, -0.21, 1.8, -0.25, 2.4, -0.235, 3.2, -0.16, 4.2, -0.1, 5.4, -0.13, 6.8, -0.2, 8.4,
      -0.16,
    ]),
    open: pairs([0.5, 0.02, 1.2, 0.03, 3, 0.05]),
    tone: pairs([0.5, 0.74, 0.8, 0.8, 1.6, 0.86, 3, 0.7]),
    lit: pairs([0.4, 0.8, 0.72, 0.65, 0.95, 0.35, 1.35, 0.7, 3, 0.5]),
    throats: [],
    twist: 0.8,
    depth: 0.25,
  },
  /** The counter curve: blue, down from the top right and away again, holding the dark open under it. */
  arc: {
    path: pairs([
      0.72, 1.6, 0.745, 1.2, 0.785, 0.87, 0.85, 0.59, 0.955, 0.365, 1.11, 0.2, 1.33, 0.095, 1.62,
      0.045, 2, 0.045, 2.6, 0.1, 3.3, 0.165, 4.2, 0.18, 5.2, 0.12, 6.4, 0.06, 8, 0.1,
    ]),
    open: pairs([0.8, 0.04, 1.2, 0.035, 2, 0.06, 4, 0.08]),
    tone: pairs([0.8, 0.22, 1.2, 0.26, 2, 0.2, 4, 0.3]),
    lit: pairs([0.75, 0.5, 1, 0.9, 1.5, 0.8, 3, 0.7, 7, 0.5]),
    throats: [],
    twist: 1.1,
    depth: 0.3,
  },
  /** Higher and farther, tipped with gold. */
  crown: {
    path: pairs([
      0.9, 1.3, 0.935, 1, 0.99, 0.745, 1.08, 0.525, 1.225, 0.365, 1.43, 0.275, 1.72, 0.25, 2.1,
      0.285, 2.6, 0.36, 3.3, 0.45, 4.2, 0.5, 5.4, 0.44, 7, 0.4,
    ]),
    open: pairs([0.9, 0.03, 1.3, 0.03, 2.5, 0.07]),
    tone: pairs([1, 0.3, 1.25, 0.42, 1.55, 0.72, 2.1, 0.76, 3.2, 0.46, 4.4, 0.3]),
    lit: pairs([0.9, 0.3, 1.2, 0.7, 1.5, 1, 2.2, 0.6, 5, 0.5]),
    throats: [{ x: 1.46, reach: 0.3, waist: 0.25, heat: 0.12 }],
    twist: 1.3,
    depth: 0.42,
  },
  /** A low arch under the burn, quiet, its crest catching one glint. */
  arch: {
    path: pairs([
      -1.5, -0.5, -1.05, -0.36, -0.66, -0.275, -0.32, -0.24, 0, -0.255, 0.28, -0.32, 0.55, -0.43,
      0.8, -0.575, 1.05, -0.76, 1.4, -1.08,
    ]),
    open: pairs([-0.6, 0.02, 0.3, 0.04, 1, 0.06]),
    tone: pairs([-0.4, 0.3, 0, 0.34, 0.5, 0.24, 1, 0.14]),
    lit: pairs([-0.42, 0, -0.1, 0.7, 0.3, 0.7, 0.9, 0.35]),
    throats: [],
    twist: 1.5,
    depth: 0.35,
  },
  /** Far blue sheets that travel with the hero from the left and pass over the burn. */
  crest: {
    path: pairs([
      -9, 0.3, -7.4, 0.24, -6, 0.29, -4.8, 0.34, -3.7, 0.3, -2.7, 0.31, -1.9, 0.35, -1.2, 0.335,
      -0.65, 0.245, -0.2, 0.135, 0.2, 0.02, 0.6, -0.1, 1, -0.215, 1.5, -0.33, 2.1, -0.42, 3, -0.48,
      4.2, -0.46, 6, -0.4,
    ]),
    open: pairs([-7, 0.1, -3, 0.07, -1, 0.09, 0.2, 0.05, 1.4, 0.08, 4, 0.12]),
    tone: pairs([-7, 0.2, -2, 0.26, 0, 0.3, 0.8, 0.26, 2, 0.2]),
    lit: pairs([-8, 0.5, -3, 0.55, -1.2, 0.8, 0.2, 1, 1.2, 0.6, 4, 0.5]),
    throats: [{ x: 0.1, reach: 0.6, waist: 0.35, heat: 0 }],
    twist: 0.8,
    depth: 0.5,
  },
};
