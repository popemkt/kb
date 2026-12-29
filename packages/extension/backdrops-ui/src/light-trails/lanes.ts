/**
 * The trails as lanes: each read evenly along its arc length, so what lives
 * on a trail (a ray's string, a mote's home) finds its place by index.
 * Hero units, as `paths.ts`.
 */
import { TRAILS, TRAIL_NAMES, type TrailName } from "./paths";
import { at, openAt, samplePath, turnAt } from "./trails";

/** Nodes along a lane, how far apart they are, and the arc length at the first. */
export const NODES = 400;
export const SPACING = 0.035;
export const FIRST = (-SPACING * (NODES - 1)) / 2;

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** Where a pointer that went from `was` to `now` in a frame stood `t` of the way through it; one that has just come was always there. */
export const alongWay = (was: Point | null, now: Point | null, t: number): Point | null =>
  was && now ? { x: was.x + (now.x - was.x) * t, y: was.y + (now.y - was.y) * t } : now;

export interface Lane {
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly nx: Float32Array;
  readonly ny: Float32Array;
  /** How far the strands stand apart there, and how far they have turned about the path. */
  readonly open: Float32Array;
  readonly turn: Float32Array;
  readonly tone: Float32Array;
  /** How brightly it is lit; nothing past the trail's ends. */
  readonly lit: Float32Array;
}

function laneOf(name: TrailName): Lane {
  const trail = TRAILS[name];
  const samples = samplePath(trail);
  const field = () => new Float32Array(NODES);
  const lane: Lane = {
    x: field(),
    y: field(),
    nx: field(),
    ny: field(),
    open: field(),
    turn: field(),
    tone: field(),
    lit: field(),
  };
  let k = 0;
  for (let i = 0; i < NODES; i++) {
    const s = FIRST + i * SPACING;
    while (k + 2 < samples.length && (samples[k + 1]?.s ?? Infinity) <= s) k++;
    const [a, b] = [samples[k], samples[k + 1]];
    if (a === undefined || b === undefined) throw new Error("a trail has no path");
    const t = Math.min(1, Math.max(0, (s - a.s) / (b.s - a.s)));
    const x = a.x + (b.x - a.x) * t;
    lane.x[i] = x;
    lane.y[i] = a.y + (b.y - a.y) * t;
    lane.nx[i] = a.nx + (b.nx - a.nx) * t;
    lane.ny[i] = a.ny + (b.ny - a.ny) * t;
    lane.open[i] = openAt(trail, x);
    lane.turn[i] = turnAt(trail, x, s);
    lane.tone[i] = at(trail.tone, x);
    lane.lit[i] = s >= a.s && s <= b.s ? at(trail.lit, x) : 0;
  }
  return lane;
}

/** Every trail's lane, in `TRAIL_NAMES`' order. */
export const layoutLanes = (): readonly Lane[] => TRAIL_NAMES.map(laneOf);
