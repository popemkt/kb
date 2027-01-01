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
 * The rings, none higher in the frame than the sky under the breadcrumbs:
 * two that frame the bench, the line's own, one inside another to the
 * horizon, a low arch in the water before the title, some standing about on
 * their own, and two lying on the air.
 */
export const RINGS: readonly RingPlan[] = [
  ring([5.6, 2.95, -13.6], [2.95, 0.13], [-0.3, 0.03, 0.1]),
  ring([8.5, 3.1, -16.2], [3.2, 0.14], [0.3, -0.06, 0.13]),
  ring([-1.7, 5.4, -38], [6.4, 0.3], [0.14, 0.02, 0.05]),
  ring([-1.5, 7.4, -60], [9.2, 0.38], [-0.2, 0, 0.05]),
  ring([-3, 10, -94], [13, 0.52], [0.16, 0, 0.05]),
  ring([-1.4, 14, -140], [18, 0.7], [-0.12, 0, 0.04]),
  ring([-3, 18, -210], [24, 0.95], [0.1, 0, 0.04]),
  ring([-1, 24, -320], [32, 1.3], [0, 0, 0.03]),
  ring([-2, 34, -500], [45, 1.8], [0, 0, 0.03]),
  ring([-2, 48, -800], [66, 2.6], [0, 0, 0.02]),
  ring([-20, -8.9, -15], [15.2, 0.3], [0.34, 0.02, 0.04]),
  ring([39, 7.2, -66], [10.4, 0.44], [-0.5, 0.04, 0.06]),
  ring([74, 10, -98], [13.5, 0.55], [0.35, 0.06, 0.05]),
  ring([-52, 8.6, -98], [14, 0.56], [0.62, 0.05, 0.06]),
  ring([34, 25, -118], [17, 0.6], [0.3, 1.24, 0.03]),
  ring([-62, 38, -170], [24, 0.8], [-0.3, 1.2, 0.03]),
  ring([112, 20, -240], [30, 1.1], [0.5, 0, 0.04]),
  ring([-156, 24, -330], [34, 1.3], [0.3, 0, 0.03]),
  ring([196, 32, -520], [48, 1.9], [-0.3, 0, 0.02]),
  ring([-350, 36, -760], [60, 2.4], [0.4, 0, 0.02]),
];

/** Where the platform stands. */
export const PLATFORM_AT = { x: 7.5, z: -20 } as const;

/** Which way a ring turned by `yaw` and `pitch` faces: toward the eye at rest. */
export const facing = (yaw: number, pitch: number): readonly [number, number, number] => [
  Math.sin(yaw) * Math.cos(pitch),
  -Math.sin(pitch),
  Math.cos(yaw) * Math.cos(pitch),
];

/** The hours a page's picture keeps to: from, and how many. */
const KEPT = {
  /** From the cat on the bench to the sun low over the water. */
  light: { from: 8.9, hours: 8.7 },
  /** From the first lamp to the last dark before dawn. */
  dark: { from: 18.35, hours: 10 },
} as const;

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
 * eye runs on evenly, and the keeper's hours are what is left of the day, so
 * the moment it passes the eye nothing changes but what it stood before.
 */
export function nowAt(elapsed: number, dark: boolean): Now {
  const { from, hours } = dark ? KEPT.dark : KEPT.light;
  const t = ((elapsed % STRETCH) + STRETCH) % STRETCH;
  // It passes the eye as the stretch ends, and is let go behind it as the next begins.
  const left = STRETCH - t;
  const speed = (FAR + BEHIND) / CROSSING;
  const coming = clamp01(1 - left / CROSSING);
  const passing = t * speed * 0.35;
  const z = passing < BEHIND ? passing : lerp(-FAR, 0, coming === 0 ? 0 : approach(coming));
  return { hour: from + (t / STRETCH) * hours, keeper: { z, hours: 24 - hours } };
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
