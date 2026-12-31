/**
 * The sky the Planisphere shows, as it is: the brighter stars by their
 * places on the celestial sphere (J2000: right ascension in hours,
 * declination in degrees, magnitude) and the figures joining them, and the
 * projection an astrolabe is drawn in.
 *
 * The projection is stereographic, from the south pole onto the equator's
 * plane (Hipparchus'): the north pole is the centre, every circle of the
 * sky is a circle on the plate, and the plate ends at the tropic of
 * Capricorn, radius 1. South is up, as an astrolabe is hung, so the sky
 * turns as a clock's hands do, east on the left.
 */
import { TAU } from "../scene/math";
import type { Point } from "./schematic";

const RADIAN = Math.PI / 180;
/** The ecliptic's lean from the equator. */
export const OBLIQUITY = 23.44 * RADIAN;

/** How far from the pole a declination (radians) falls, the equator 1. */
const project = (declination: number) => Math.tan((Math.PI / 2 - declination) / 2);
/** The tropic of Capricorn against the equator: the plate's edge. */
export const CAPRICORN = project(-OBLIQUITY);

/** Where the plate shows a right ascension (radians) and a declination, the rete at rest: 0h up, the hours on to the left. */
function onPlate(ascension: number, declination: number): Point {
  const r = project(declination) / CAPRICORN;
  const t = Math.PI / 2 + ascension;
  return [r * Math.cos(t), r * Math.sin(t)];
}

/** The circle at `altitude` over the horizon of `latitude` (radians) on the plate: the horizon itself at 0. */
export function almucantar(latitude: number, altitude: number) {
  const down = Math.sin(latitude) + Math.sin(altitude);
  return {
    at: [0, Math.cos(latitude) / down / CAPRICORN] as const,
    radius: Math.cos(altitude) / down / CAPRICORN,
  };
}

/** The ecliptic on the rete at rest: a circle set off toward 18h, touching both tropics. */
export const ECLIPTIC = {
  at: [Math.tan(OBLIQUITY) / CAPRICORN, 0] as const,
  radius: 1 / Math.cos(OBLIQUITY) / CAPRICORN,
};

/** Where the sun stands on the rete at `longitude` along the ecliptic (radians, 0 the ram's first point). */
export function sunAt(longitude: number): Point {
  const declination = Math.asin(Math.sin(OBLIQUITY) * Math.sin(longitude));
  const ascension = Math.atan2(Math.cos(OBLIQUITY) * Math.sin(longitude), Math.cos(longitude));
  return onPlate(ascension, declination);
}

type Entry = readonly [hours: number, degrees: number, magnitude: number];
interface Asterism {
  readonly stars: readonly Entry[];
  readonly links: readonly (readonly [number, number])[];
}
const chain = (...ends: readonly number[]) =>
  ends.slice(1).map((to, i) => [ends[i] ?? 0, to] as const);

/** The figures, each its stars and the lines joining them. */
const ASTERISMS: readonly Asterism[] = [
  // The plough: Dubhe, Merak, Phecda, Megrez, Alioth, Mizar, Alkaid.
  {
    stars: [
      [11.062, 61.75, 1.8],
      [11.031, 56.38, 2.4],
      [11.897, 53.69, 2.4],
      [12.257, 57.03, 3.3],
      [12.9, 55.96, 1.8],
      [13.399, 54.93, 2.2],
      [13.792, 49.31, 1.9],
    ],
    links: [...chain(0, 1, 2, 3, 0), ...chain(3, 4, 5, 6)],
  },
  // Cassiopeia: Caph, Schedar, Navi, Ruchbah, Segin.
  {
    stars: [
      [0.153, 59.15, 2.3],
      [0.675, 56.54, 2.2],
      [0.945, 60.72, 2.2],
      [1.43, 60.24, 2.7],
      [1.907, 63.67, 3.4],
    ],
    links: chain(0, 1, 2, 3, 4),
  },
  // The little bear's guards: Kochab, Pherkad.
  {
    stars: [
      [14.845, 74.16, 2.1],
      [15.345, 71.83, 3],
    ],
    links: chain(0, 1),
  },
  // The swan: Deneb, Sadr, Albireo, Gienah, Fawaris.
  {
    stars: [
      [20.69, 45.28, 1.25],
      [20.37, 40.26, 2.2],
      [19.512, 27.96, 3.1],
      [20.77, 33.97, 2.5],
      [19.75, 45.13, 2.9],
    ],
    links: [...chain(0, 1, 2), ...chain(3, 1, 4)],
  },
  // The lyre: Vega, Sheliak, Sulafat.
  {
    stars: [
      [18.616, 38.78, 0],
      [18.835, 33.36, 3.5],
      [18.982, 32.69, 3.2],
    ],
    links: chain(0, 1, 2, 0),
  },
  // The eagle: Altair, Tarazed, Alshain, Okab, Delta.
  {
    stars: [
      [19.846, 8.87, 0.8],
      [19.771, 10.61, 2.7],
      [19.922, 6.41, 3.7],
      [19.09, 13.86, 3],
      [19.425, 3.11, 3.4],
    ],
    links: [...chain(1, 0, 2), ...chain(3, 4, 0)],
  },
  // Orion: Betelgeuse, Rigel, Bellatrix, Mintaka, Alnilam, Alnitak, Saiph.
  {
    stars: [
      [5.919, 7.41, 0.5],
      [5.242, -8.2, 0.1],
      [5.418, 6.35, 1.6],
      [5.533, -0.3, 2.2],
      [5.604, -1.2, 1.7],
      [5.679, -1.94, 1.8],
      [5.796, -9.67, 2.1],
    ],
    links: chain(0, 2, 3, 4, 5, 0).concat(chain(5, 6, 1, 3)),
  },
  // The dogs: Sirius, Mirzam; Procyon, Gomeisa.
  {
    stars: [
      [6.752, -16.72, -1.4],
      [6.378, -17.96, 2],
    ],
    links: chain(0, 1),
  },
  {
    stars: [
      [7.655, 5.22, 0.4],
      [7.453, 8.29, 2.9],
    ],
    links: chain(0, 1),
  },
  // The twins: Castor, Pollux, Alhena, Mebsuta, Wasat, Tejat.
  {
    stars: [
      [7.577, 31.89, 1.6],
      [7.755, 28.03, 1.1],
      [6.629, 16.4, 1.9],
      [6.732, 25.13, 3],
      [7.335, 21.98, 3.5],
      [6.383, 22.51, 2.9],
    ],
    links: [...chain(5, 3, 0, 1, 4, 2)],
  },
  // The bull: Aldebaran, Elnath, Tianguan, Alcyone.
  {
    stars: [
      [4.599, 16.51, 0.9],
      [5.438, 28.61, 1.65],
      [5.627, 21.14, 3],
      [3.791, 24.11, 2.9],
    ],
    links: [...chain(1, 0, 2), ...chain(0, 3)],
  },
  // The charioteer: Capella, Menkalinan, Mahasim, Hassaleh.
  {
    stars: [
      [5.278, 46, 0.1],
      [5.992, 44.95, 1.9],
      [5.995, 37.21, 2.6],
      [4.95, 33.17, 2.7],
    ],
    links: chain(0, 1, 2, 3, 0),
  },
  // The lion: Regulus, Algieba, Zosma, Denebola, Chertan, Adhafera, Ras Elased.
  {
    stars: [
      [10.14, 11.97, 1.4],
      [10.333, 19.84, 2],
      [11.235, 20.52, 2.6],
      [11.818, 14.57, 2.1],
      [11.237, 15.43, 3.3],
      [10.278, 23.42, 3.4],
      [9.764, 23.77, 3],
    ],
    links: [...chain(0, 1, 2, 3, 4, 0), ...chain(1, 5, 6)],
  },
  // The herdsman: Arcturus, Izar, Seginus, Nekkar, Princeps.
  {
    stars: [
      [14.261, 19.18, 0],
      [14.75, 27.07, 2.4],
      [14.535, 38.31, 3],
      [15.032, 40.39, 3.5],
      [15.258, 33.31, 3.5],
    ],
    links: chain(0, 1, 4, 3, 2, 0),
  },
  // Alphecca, in the crown; Rasalhague; Diphda.
  {
    stars: [
      [15.578, 26.71, 2.2],
      [17.582, 12.56, 2.1],
      [0.726, -17.99, 2],
    ],
    links: [],
  },
  // The keystone of Hercules.
  {
    stars: [
      [16.688, 31.6, 2.8],
      [16.715, 38.92, 3.5],
      [17.251, 36.81, 3.2],
      [17.005, 30.93, 3.9],
    ],
    links: chain(0, 1, 2, 3, 0),
  },
  // The maiden: Spica, Porrima, Vindemiatrix.
  {
    stars: [
      [13.42, -11.16, 1],
      [12.694, -1.45, 2.7],
      [13.036, 10.96, 2.8],
    ],
    links: chain(0, 1, 2),
  },
  // Pegasus and Andromeda: Markab, Scheat, Alpheratz, Algenib, Mirach, Almach, Enif.
  {
    stars: [
      [23.079, 15.21, 2.5],
      [23.063, 28.08, 2.4],
      [0.14, 29.09, 2.1],
      [0.22, 15.18, 2.8],
      [1.162, 35.62, 2.1],
      [2.065, 42.33, 2.1],
      [21.736, 9.87, 2.4],
    ],
    links: [...chain(0, 1, 2, 3, 0), ...chain(2, 4, 5), ...chain(0, 6)],
  },
  // Perseus: Mirfak, Algol; the ram: Hamal, Sheratan; the water-carrier: Sadalsuud, Sadalmelik.
  {
    stars: [
      [3.405, 49.86, 1.8],
      [3.136, 40.96, 2.1],
    ],
    links: chain(0, 1),
  },
  {
    stars: [
      [2.12, 23.46, 2],
      [1.911, 20.81, 2.6],
    ],
    links: chain(0, 1),
  },
  {
    stars: [
      [21.526, -5.57, 2.9],
      [22.096, -0.32, 2.9],
    ],
    links: chain(0, 1),
  },
];

interface ChartStar {
  readonly at: Point;
  readonly magnitude: number;
}

/** Every star of the figures where the rete carries it, and the lines between them. */
export function chart(): {
  readonly stars: readonly ChartStar[];
  readonly links: readonly (readonly [Point, Point])[];
} {
  const stars: ChartStar[] = [];
  const links: (readonly [Point, Point])[] = [];
  for (const asterism of ASTERISMS) {
    const own = asterism.stars.map(([hours, degrees, magnitude]) => ({
      at: onPlate((hours / 24) * TAU, degrees * RADIAN),
      magnitude,
    }));
    stars.push(...own);
    for (const [from, to] of asterism.links) {
      const [a, b] = [own[from], own[to]];
      if (a && b) links.push([a.at, b.at]);
    }
  }
  return { stars, links };
}
