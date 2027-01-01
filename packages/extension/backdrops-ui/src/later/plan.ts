/**
 * Later's law and its clock. Looking through a ring shows the world an hour
 * on; through two, two hours on; through a ring seen from behind, an hour
 * back. Everything in the picture keeps the hour it is seen at: the sky, the
 * tide of light, the train, who is on the platform.
 *
 * The picture itself stays in the hours its page is made for, daylight on a
 * light page and night on a dark one. What ends a day is the law again: now
 * and then one great ring comes up the line, all the hours of the other half
 * of the day across, and passes over the eye. Seen through it the next day
 * has begun, and once it has passed, it has (`keeper`).
 *
 * World units are metres: x right, y up from the water, the line running
 * away along -z. The eye stands over the water at the origin.
 */
import { clamp01, lerp, smoothstep, TAU } from "../scene/math";

/** A ring that stands in the picture. */
export interface RingPlan {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly radius: number;
  /** The band's width; its depth goes with it. */
  readonly band: number;
  readonly yaw: number;
  readonly pitch: number;
  /** How fast it sways on its own. */
  readonly drift: number;
}

const ring = (
  [x, y, z]: readonly [number, number, number],
  [radius, band]: readonly [number, number],
  [yaw, pitch, drift]: readonly [number, number, number],
): RingPlan => ({ x, y, z, radius, band, yaw, pitch, drift });

/**
 * The rings. The first two stand where people are: one sweeps past the
 * reader, seen almost edge on, and one is set in the deck, across the way
 * out, so that whoever walks along it walks an hour on. Then the line's own,
 * one inside another to the horizon, and a few far out on the water.
 */
export const RINGS: readonly RingPlan[] = [
  ring([-19.5, 9, -14], [15, 0.78], [1.16, 0.06, 0.04]),
  ring([11.7, 4.6, -15.1], [4.1, 0.32], [-1.12, 0.02, 0.05]),
  ring([-4.6, 8.4, -38], [11, 0.56], [0.14, 0.02, 0.05]),
  ring([-4.2, 9, -60], [13, 0.66], [-0.2, 0, 0.05]),
  ring([-5.6, 10, -94], [15, 0.74], [0.16, 0, 0.05]),
  ring([-4.2, 12, -140], [18, 0.84], [-0.12, 0, 0.04]),
  ring([-5.2, 16, -210], [23, 1.05], [0.1, 0, 0.04]),
  ring([-4.2, 22, -320], [30, 1.35], [0, 0, 0.03]),
  ring([-5.2, 30, -500], [42, 1.9], [0, 0, 0.03]),
  ring([132, 17, -112], [25, 1.1], [-0.5, 0.05, 0.05]),
  ring([30, 50, -124], [30, 1], [0.3, 1.24, 0.03]),
  ring([-250, 30, -330], [40, 1.6], [0.5, 0, 0.03]),
  ring([150, 32, -420], [46, 1.9], [-0.3, 0, 0.02]),
];

/** The station: how high its deck is over the water, and how far off its middle, how deep to either side, and how far it runs. */
export const STATION = { deck: 1.3, z: -15.1, deep: 2.5, from: -3.95, to: 18.6 } as const;

/** The line beside it, laid in the water: where its middle runs, and how high its rails are. */
export const LINE = { x: -5.6, rail: 0.24 } as const;

/** Which way a ring turned by `yaw` and `pitch` faces: toward the eye at rest. */
export const facing = (yaw: number, pitch: number): readonly [number, number, number] => [
  Math.sin(yaw) * Math.cos(pitch),
  -Math.sin(pitch),
  Math.cos(yaw) * Math.cos(pitch),
];

/**
 * The hours a page's picture keeps to, each at its part of the stretch: a
 * light page's day runs from the cat on the bench to the sun on the water,
 * and is long in the late afternoon; a dark page's from there, long at dusk
 * while they stand on the deck, to the last dark before dawn.
 */
const KEPT = {
  light: [
    [0, 13.1],
    [0.14, 15.6],
    [0.28, 16.45],
    [0.6, 16.98],
    [0.9, 17.75],
    [1, 18.2],
  ],
  dark: [
    [0, 18.15],
    [0.5, 19.9],
    [0.68, 20.5],
    [0.84, 24.4],
    [1, 28.6],
  ],
} as const satisfies Record<string, readonly (readonly [part: number, hour: number])[]>;

/** The hour `part` of the way through a page's stretch. */
function hourOf(kept: (typeof KEPT)[keyof typeof KEPT], part: number): number {
  const next = kept.findIndex(([at]) => at > part);
  const [from, to] = [kept[next - 1] ?? kept[0], kept[next] ?? kept[kept.length - 1]];
  if (!to || to[0] === from[0]) return to?.[1] ?? 12;
  return lerp(from[1], to[1], (part - from[0]) / (to[0] - from[0]));
}

/** A page's stretch of the day, in seconds of the scene's own time. */
export const STRETCH = 156;
/** How far off the keeper is first seen, how far behind the eye it is let go, and how long it takes between. */
const FAR = 760;
const BEHIND = 14;
const CROSSING = 46;

/** The great ring that ends a page's stretch of the day. */
export const KEEPER = { x: -1.2, y: 9, radius: 32, band: 0.95 } as const;

export interface Now {
  /** The hour at the eye. */
  readonly hour: number;
  /** How far along the line the keeper stands, and how many hours are across it. */
  readonly keeper: { readonly z: number; readonly hours: number };
}

/**
 * Where the picture is in its day after `elapsed` seconds: the hour at the
 * eye runs on, and the keeper's hours are what is left of the day, so
 * the moment it passes the eye nothing changes but what it stood before.
 */
export function nowAt(elapsed: number, dark: boolean): Now {
  const kept = dark ? KEPT.dark : KEPT.light;
  const t = ((elapsed % STRETCH) + STRETCH) % STRETCH;
  // It passes the eye as the stretch ends, and is let go behind it as the next begins.
  const left = STRETCH - t;
  const speed = (FAR + BEHIND) / CROSSING;
  const coming = clamp01(1 - left / CROSSING);
  const passing = t * speed * 0.35;
  const z = passing < BEHIND ? passing : lerp(-FAR, 0, coming === 0 ? 0 : approach(coming));
  const hours = hourOf(kept, 1) - hourOf(kept, 0);
  return { hour: hourOf(kept, t / STRETCH), keeper: { z, hours: 24 - hours } };
}

/** The keeper comes fast out of the distance and slowly over the eye. */
const approach = (t: number) => 1 - (1 - t) ** 2.2;

/** A ring as it stands now: where it is, how it is turned, and how many hours are across it. */
export interface Standing {
  readonly plan: RingPlan;
  /** How far the pointer has turned it, and how fast it still turns (radians). */
  turn: number;
  spin: number;
}

/** Turn a ring that was pushed: it swings on, and comes back to how it stood. */
export function settle(standing: Standing, dt: number): void {
  standing.spin -= standing.turn * dt * 0.9;
  standing.spin *= Math.exp(-dt * 0.85);
  standing.turn += standing.spin * dt;
}

/** How a ring sways on its own after `elapsed` seconds, one unlike another. */
export function sway({ drift }: RingPlan, index: number, elapsed: number) {
  return {
    yaw: Math.sin(elapsed * drift * 2 + index * 2.1) * 0.16,
    pitch: Math.sin(elapsed * drift * 1.7 + index) * 0.05,
  };
}

/** A pulse of light that runs out along the rings, nearest first: how lit ring `index` is, `since` seconds after. */
export const chime = (index: number, since: number): number => {
  const t = since - index * 0.16;
  return t <= 0 ? 0 : smoothstep(0, 0.16, t) * Math.exp(-Math.max(0, t - 0.16) * 1.7);
};

/** A ring pressed goes right over once: it is as it was, and a whole turn behind. */
export function goOver(standing: Standing): void {
  standing.turn -= TAU;
}

/** A line from the eye: where it starts, and its way (not unit; z is -1). */
export interface Ray {
  readonly from: { readonly x: number; readonly y: number; readonly z: number };
  readonly x: number;
  readonly y: number;
}

/** How near a ray passes to a ring's middle against its radius (0 through it, 1 along its band). */
export function missOf({ plan }: Standing, { from, x, y }: Ray): number {
  const [qx, qy, qz] = [plan.x - from.x, plan.y - from.y, plan.z - from.z];
  const along = (qx * x + qy * y - qz) / (x * x + y * y + 1);
  return Math.hypot(qx - x * along, qy - y * along, qz + along) / plan.radius;
}

/** Where a ray meets the water, if it does within `reach` metres. */
export function waterUnder({ from, x, y }: Ray, reach: number) {
  const along = y < 0 ? -from.y / y : Infinity;
  return along < reach ? { x: from.x + x * along, z: from.z - along } : null;
}
