/**
 * The motes, as bodies: each has a mass and a home that drifts along its
 * trail with the light, and is tied to it only loosely. A stroke that passes
 * near throws them, the light ones far and the heavy ones a little, each off
 * on a curve of its own; then the light takes them up again, over a few
 * seconds. The rays and the veils never feel them, nor they those.
 *
 * Pure: positions are the hero's units and time is seconds.
 */
import { FIRST, NODES, SPACING, alongWay, type Lane, type Point } from "./lanes";
import { TRAIL_NAMES } from "./paths";
import { STREWN, type Mote } from "./trails";

/** How near a stroke throws a mote, and how hard: along the stroke, away from it, and round it. */
const NEAR = 0.17;
const ALONG = 3;
const AWAY = 6.4;
const ROUND = 2.7;
/** The fastest a mote is thrown. */
const FASTEST = 1.8;
/** How the light takes it up again: its pull (1/s²) and its drag (1/s). */
const PULL = 2.7;
const DRAG = 1.9;
/** How far a thrown mote's way curves (rad/s), and the speed at which half of that is left. */
const CURVES = 3.4;
const STRAIGHTENS = 0.35;
/** How far it wanders by itself. */
const WANDER = 0.011;
/** The light a thrown one catches, against its file's, and the speed at which it has half of it. */
const CATCHES = 0.85;
const KINDLED = 0.35;
/** The shutter: how long a mote on the move is drawn out for (s). */
const SHUTTER = 0.035;
const STEP = 1 / 120;
/** How far past the frame's side one is still followed: it may be thrown in. */
const BESIDE = 0.5;

export interface Gust {
  readonly pointer: Point | null;
  readonly strength: number;
  readonly time: number;
  readonly fan: number;
  /** How far either side of the burn the frame shows: a mote whose home is past it is nobody's to see. */
  readonly seen: number;
  /** A write's light by a place: how strong it is there now. */
  readonly passing: (x: number) => number;
}

interface Body {
  readonly mote: Mote;
  readonly n: number;
  readonly lane: number;
  /** Which way its path curves, and how much. */
  readonly curve: number;
  /** Off its home, and how fast. */
  x: number;
  y: number;
  vx: number;
  vy: number;
}

/** A stroke from one point to the next throws those near it, off along it and away from it. */
function toss(
  followed: readonly Body[],
  homes: Float32Array,
  from: Point,
  to: Point,
  strength: number,
) {
  const mx = to.x - from.x;
  const my = to.y - from.y;
  const moved = Math.hypot(mx, my);
  if (moved < 1e-6 || strength <= 0) return;
  for (const body of followed) {
    const x = (homes[body.n * 2] ?? 0) + body.x - from.x;
    const y = (homes[body.n * 2 + 1] ?? 0) + body.y - from.y;
    const t = Math.min(1, Math.max(0, (x * mx + y * my) / (moved * moved)));
    const dx = x - mx * t;
    const dy = y - my * t;
    const away = Math.hypot(dx, dy);
    if (away > NEAR * 2.4) continue;
    const push = (Math.exp(-((away / NEAR) ** 2)) * strength) / body.mote.mass;
    const ox = dx / (away + 0.01);
    const oy = dy / (away + 0.01);
    const round = Math.sign(body.curve) * ROUND;
    body.vx += push * (mx * ALONG + moved * (ox * AWAY - oy * round));
    body.vy += push * (my * ALONG + moved * (oy * AWAY + ox * round));
    const fast = Math.hypot(body.vx, body.vy) / FASTEST;
    if (fast > 1) {
      body.vx /= fast;
      body.vy /= fast;
    }
  }
}

/** What the light and its own speed make of a mote in `dt`. */
function fly(followed: readonly Body[], dt: number) {
  const kept = Math.exp(-DRAG * dt);
  for (const body of followed) {
    const { x, y, vx, vy } = body;
    if (x === 0 && y === 0 && vx === 0 && vy === 0) continue;
    const pace = Math.hypot(vx, vy);
    const turn = (body.curve * dt * pace) / (pace + STRAIGHTENS);
    const pull = (PULL / body.mote.mass) * dt;
    body.vx = (vx - vy * turn - x * pull) * kept;
    body.vy = (vy + vx * turn - y * pull) * kept;
    body.x += body.vx * dt;
    body.y += body.vy * dt;
    if (Math.abs(body.x) + Math.abs(body.y) + Math.abs(body.vx) + Math.abs(body.vy) > 2e-4)
      continue;
    body.x = body.y = body.vx = body.vy = 0;
  }
}

export function lightMotes(motes: readonly Mote[], lanes: readonly Lane[]) {
  const bodies = motes.map(
    (mote, n): Body => ({
      mote,
      n,
      lane: TRAIL_NAMES.indexOf(mote.trail),
      curve: (((mote.phase * 5.77) % 1) * 2 - 1) * CURVES,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
    }),
  );
  /** Four to a mote: where it is, and the way it is drawn out, as long as the shutter saw it move. */
  const place = new Float32Array(motes.length * 4);
  /** Four to a mote: how far back it is, its light, its tone, and a spare. */
  const glow = new Float32Array(motes.length * 4);
  const homes = new Float32Array(motes.length * 2);
  let last: Point | null = null;
  /** Those the frame shows, or nearly: the rest wait where they are. */
  let followed: readonly Body[] = [];

  /** Where every home is now, and what its light is there. */
  const settle = ({ time, fan, seen, passing }: Gust) => {
    followed = bodies.filter(({ mote, lane, n }) => {
      const on = lanes[lane];
      if (on === undefined) return false;
      const s = mote.start + time * mote.pace + STREWN;
      const along = (s - Math.floor(s / (2 * STREWN)) * 2 * STREWN - STREWN - FIRST) / SPACING;
      const i = Math.min(NODES - 2, Math.max(0, Math.floor(along)));
      const o = n * 4;
      if (Math.abs(on.x[i] ?? 0) > seen + BESIDE) {
        glow[o + 1] = 0;
        return false;
      }
      const t = along - i;
      const read = (f: Float32Array) => (f[i] ?? 0) + ((f[i + 1] ?? 0) - (f[i] ?? 0)) * t;
      const angle = mote.theta + read(on.turn) + time * mote.spin;
      const open = read(on.open);
      const off = mote.rho * Math.cos(angle) * open * fan;
      const nx = read(on.nx);
      const ny = read(on.ny);
      const turn = mote.phase * 40;
      const x = read(on.x) + nx * off + WANDER * Math.sin(time * (0.23 + mote.phase * 0.2) + turn);
      const y =
        read(on.y) + ny * off + WANDER * Math.sin(time * (0.31 - mote.phase * 0.12) + turn * 1.7);
      homes[n * 2] = x;
      homes[n * 2 + 1] = y;
      const twinkle = Math.sin(time * (0.5 + mote.phase * 1.4) + turn) * 0.4 + 0.6;
      // At rest it is drawn out along its trail, by its own length alone.
      place[o + 2] = ny;
      place[o + 3] = -nx;
      glow[o] = mote.depth + Math.sin(angle) * mote.rho * open * 1.6;
      glow[o + 1] = mote.light * read(on.lit) * twinkle * (1 + 2.4 * passing(x));
      glow[o + 2] = read(on.tone) + mote.tone;
      return true;
    });
  };

  return {
    place,
    glow,
    advance: (dt: number, gust: Gust) => {
      const { pointer, strength } = gust;
      settle(gust);
      const steps = Math.ceil(dt / STEP);
      for (let k = 0; k < steps; k++) {
        const from = last && alongWay(last, pointer, k / steps);
        const to = alongWay(last, pointer, (k + 1) / steps);
        if (from && to) toss(followed, homes, from, to, strength);
        fly(followed, dt / steps);
      }
      if (dt > 0) last = pointer;
      for (const body of followed) {
        const o = body.n * 4;
        place[o] = (homes[body.n * 2] ?? 0) + body.x;
        place[o + 1] = (homes[body.n * 2 + 1] ?? 0) + body.y;
        const pace = Math.hypot(body.vx, body.vy);
        const long = pace * SHUTTER;
        // As it slows, the way it is drawn out turns back along its trail.
        const own = Math.min(1, long / 0.006);
        const way = pace || 1;
        const ax = (place[o + 2] ?? 0) * (1 - own) + (body.vx / way) * own;
        const ay = (place[o + 3] ?? 0) * (1 - own) + (body.vy / way) * own;
        const length = Math.hypot(ax, ay) || 1;
        place[o + 2] = ax / length;
        place[o + 3] = ay / length;
        glow[o + 1] = (glow[o + 1] ?? 0) + (body.mote.dust * CATCHES * pace) / (pace + KINDLED);
        glow[o + 3] = long;
      }
    },
  };
}
