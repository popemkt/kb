/**
 * The rays, as physics: every ray is a string of its own, taut and held
 * close to its path, so a pull on it stays local and its neighbours never
 * feel it.
 *
 * - **The pointer plucks them one by one.** Crossing a ray catches it; the
 *   ray comes along until its own tension wins, slips off a moment later and
 *   snaps back. So a slow stroke bends a ray exactly as far as a flick does.
 *   How far it comes, how soon it answers, how taut it is and what it rings at
 *   are its own, and those nearer the eye come farther: no two answer a
 *   stroke alike.
 * - **A bend is round.** It is drawn as a string is by a finger, not a point,
 *   and the string's own stiffness wears the sharp part of a swing out first.
 * - **Letting go sends a glint** down that ray and no other, quick at the
 *   head with a tail behind it.
 *
 * Pure: positions are the hero's units and time is seconds.
 */
import { clamp } from "../scene/math";
import { FIRST, NODES, SPACING, alongWay, type Lane, type Point } from "./lanes";
import { TRAIL_NAMES } from "./paths";
import type { Fibre } from "./trails";

/** How fast a bend runs along a ray: the slower, the more local. */
const WAVE = [0.95, 1.6] as const;
/** The slowest and quickest ring (rad/s). */
const PITCH = [9, 17] as const;
/** How fast a swing dies (1/s), and how much sooner its sharp part does (its stiffness, hero units squared a second). */
const DAMPING = 4.4;
const WEARS = 0.012;
/** How far a ray comes with the pointer before it slips off it (hero units): most not far. */
const REACH = [0.012, 0.074] as const;
/** How slowly it answers (s), so a flick is answered by one ray after another; it clings to the pointer that much longer too. */
const LAGS = [0.01, 0.1] as const;
const CLINGS = 2.2;
/** How wide a finger is: how round the bend is where a ray is held. */
const FINGER = 0.075;
/** How fast a glint runs, how long it lasts (s), its head and its tail (hero units). */
const GLINT_SPEED = [1.05, 1.9] as const;
const GLINT_LASTS = 0.85;
const GLINT_HEAD = 0.05;
const GLINT_TAIL = 0.2;
const GLINTS = 3;
/** The longest step the strings are advanced by (s). */
const STEP = 1 / 120;
/** Below this a string is at rest (hero units). */
const REST = 0.00006;
/** Nodes passed over in the first look for the nearest. */
const COARSE = 8;

/** What the pointer does to the rays in a frame. */
export interface Touch {
  /** The pointer, or null while there is none. */
  readonly pointer: Point | null;
  /** How far a ray comes along, against its own reach. */
  readonly strength: number;
  /** The scene's clock and fan, which say where each ray rests. */
  readonly time: number;
  readonly fan: number;
}

interface Glint {
  s: number;
  light: number;
}

/** A ray held: where, how far it has been drawn and is to be, and how long it still clings once it has slipped. */
interface Hold {
  readonly side: number;
  s: number;
  drawn: number;
  toward: number;
  left: number | null;
  light: number;
}

interface RayString {
  readonly fibre: Fibre;
  readonly lane: number;
  readonly wave: number;
  readonly hold: number;
  readonly reach: number;
  readonly lags: number;
  readonly run: number;
  readonly bend: Float32Array;
  readonly speed: Float32Array;
  /** The nodes it is exposed over: past them there is nothing of it to see. */
  readonly first: number;
  readonly last: number;
  glints: Glint[];
  /** The pointer's hold on it, while there is one. */
  held: Hold | null;
  /** The nodes that may move; none while `from > to`. */
  from: number;
  to: number;
}

/** Where the pointer is against a lane: its nearest node, the arc length there, and how far off the path, to the normal's side. */
interface Nearest {
  readonly node: number;
  readonly s: number;
  readonly off: number;
}

/** Between two values, by a ray's own draw. */
const between = ([low, high]: readonly [number, number], draw: number) => low + (high - low) * draw;
const own = (phase: number, k: number) => (phase * k) % 1;

function nearestOn(lane: Lane, { x, y }: Point): Nearest | null {
  let node = -1;
  let least = Infinity;
  const search = (from: number, to: number, stride: number) => {
    for (let i = Math.max(0, from); i <= Math.min(NODES - 1, to); i += stride) {
      const away = (x - (lane.x[i] ?? 0)) ** 2 + (y - (lane.y[i] ?? 0)) ** 2;
      if (away < least && (lane.lit[i] ?? 0) > 0) {
        least = away;
        node = i;
      }
    }
  };
  // The paths bend gently, so the nearest of a few is beside the nearest of all.
  search(0, NODES - 1, COARSE);
  search(node - COARSE, node + COARSE, 1);
  if (node < 1 || node > NODES - 3) return null;
  const [dx, dy] = [x - (lane.x[node] ?? 0), y - (lane.y[node] ?? 0)];
  const [nx, ny] = [lane.nx[node] ?? 0, lane.ny[node] ?? 0];
  const off = dx * nx + dy * ny;
  // Past an end of the path the pointer is beside nothing.
  if (least - off * off > 0.003) return null;
  return { node, s: FIRST + node * SPACING + dx * ny - dy * nx, off };
}

/** Holds a ray where the pointer has it: the shape a string takes about a finger. */
function shape({ bend, speed, first, last, ...ray }: RayString, { s, drawn }: Hold) {
  const local = Math.sqrt(ray.hold) / ray.wave;
  const at = (s - FIRST) / SPACING;
  const span = 5 / (local * SPACING);
  const from = Math.max(first, Math.floor(at - span));
  const to = Math.min(last, Math.ceil(at + span));
  for (let i = from; i <= to; i++) {
    const away = Math.hypot((i - at) * SPACING, FINGER) - FINGER;
    const pulled = drawn * Math.exp(-away * local);
    if (Math.abs(bend[i] ?? 0) > Math.abs(pulled)) continue;
    bend[i] = pulled;
    speed[i] = 0;
  }
  return [from, to] as const;
}

/** A held ray for `dt`: drawn toward where the pointer has it, and let go once it has slipped and clung its while. */
function pluck(ray: RayString, held: Hold, dt: number) {
  held.drawn += (held.toward - held.drawn) * (1 - Math.exp(-dt / ray.lags));
  const [from, to] = shape(ray, held);
  ray.from = Math.min(ray.from, from);
  ray.to = Math.max(ray.to, to);
  if (held.left === null) return;
  held.left -= dt;
  if (held.left > 0) return;
  ray.held = null;
  ray.glints = [{ s: held.s, light: held.light }, ...ray.glints].slice(0, GLINTS);
}

/** The string itself: its tension, what holds it to its path, and its damping. */
function swing(ray: RayString, dt: number, kept: number) {
  const { bend, speed, hold } = ray;
  const stiff = (ray.wave / SPACING) ** 2;
  const wears = WEARS / SPACING ** 2;
  ray.from = Math.max(ray.first, ray.from - 1);
  ray.to = Math.min(ray.last, ray.to + 1);
  for (let i = ray.from; i <= ray.to; i++) {
    const q = bend[i] ?? 0;
    const v = speed[i] ?? 0;
    const pull =
      stiff * ((bend[i - 1] ?? 0) + (bend[i + 1] ?? 0) - 2 * q) -
      hold * q +
      wears * ((speed[i - 1] ?? 0) + (speed[i + 1] ?? 0) - 2 * v);
    speed[i] = (v + pull * dt) * kept;
  }
  let most = 0;
  for (let i = ray.from; i <= ray.to; i++) {
    bend[i] = (bend[i] ?? 0) + (speed[i] ?? 0) * dt;
    most = Math.max(most, Math.abs(bend[i] ?? 0), Math.abs(speed[i] ?? 0) * 0.05);
  }
  if (most > REST || ray.held !== null) return;
  bend.fill(0);
  speed.fill(0);
  ray.from = NODES;
  ray.to = 0;
}

/** Its glints run on, and go out. */
function glide(ray: RayString, dt: number) {
  for (const glint of ray.glints) {
    glint.s += ray.run * dt;
    glint.light *= Math.exp(-dt / GLINT_LASTS);
  }
  ray.glints = ray.glints.filter(({ light }) => light > 0.01);
}

export function rayStrings(fibres: readonly Fibre[], lanes: readonly Lane[]) {
  const rays = fibres.map(
    (fibre): RayString => ({
      fibre,
      lane: TRAIL_NAMES.indexOf(fibre.trail),
      wave: between(WAVE, own(fibre.phase, 23.9)),
      hold: between(PITCH, own(fibre.phase, 7.31)) ** 2,
      reach:
        between(REACH, own(fibre.phase, 13.7) ** 2) * clamp(1.15 - 1.1 * fibre.depth, 0.5, 1.25),
      lags: between(LAGS, own(fibre.phase, 31.3)),
      run: between(GLINT_SPEED, own(fibre.phase, 3.19)),
      bend: new Float32Array(NODES),
      speed: new Float32Array(NODES),
      first: Math.max(1, Math.floor((fibre.from - FIRST) / SPACING)),
      last: Math.min(NODES - 2, Math.ceil((fibre.to - FIRST) / SPACING)),
      glints: [],
      held: null,
      from: NODES,
      to: 0,
    }),
  );
  /** What the shader reads, a row a ray, two to a node: how far it is bent, and the glint passing. */
  const state = new Float32Array(rays.length * NODES * 2);
  let last: Point | null = null;
  let before: readonly (Nearest | null)[] = [];
  let shown = false;

  /** Where a ray rests at a node, off its lane. */
  const restOf = ({ fibre, lane }: RayString, node: number, { time, fan }: Touch) => {
    const on = lanes[lane];
    const angle = fibre.theta + (on?.turn[node] ?? 0) + time * fibre.spin;
    return fibre.rho * Math.cos(angle) * (on?.open[node] ?? 0) * fan;
  };

  /** A free ray the pointer has just crossed is caught. */
  const caught = (ray: RayString, was: Nearest, now: Nearest, by: Touch): Hold | null => {
    const { from, to, fade } = ray.fibre;
    const lit = Math.min(1, (now.s - from) / fade, (to - now.s) / fade);
    const pull = now.off - restOf(ray, now.node, by);
    const crossed = (was.off - restOf(ray, was.node, by)) * pull < 0;
    if (!crossed || lit <= 0.05 || ray.reach * by.strength < 0.001) return null;
    const light = lit * Math.min(1, by.strength);
    return { side: Math.sign(pull), s: now.s, drawn: 0, toward: 0, left: null, light };
  };

  const touch = (ray: RayString, was: Nearest | null, now: Nearest | null, by: Touch) => {
    if (was && now) ray.held ??= caught(ray, was, now, by);
    const { held } = ray;
    if (held === null || held.left !== null) return;
    const pull = now === null ? 0 : (now.off - restOf(ray, now.node, by)) * held.side;
    // The pointer has left, or gone back past where the ray rests: it is free again.
    if (now === null || pull <= 0) {
      ray.held = null;
      return;
    }
    const reach = ray.reach * by.strength;
    held.s = now.s;
    held.toward = held.side * Math.min(pull, reach);
    if (pull >= reach) held.left = ray.lags * CLINGS;
  };

  const write = () => {
    state.fill(0);
    rays.forEach(({ bend, glints, from, to }, row) => {
      for (let i = from; i <= to; i++) state[(row * NODES + i) * 2] = bend[i] ?? 0;
      for (const { s, light } of glints) {
        const head = (s - FIRST) / SPACING;
        const start = Math.max(0, Math.floor(head - (4 * GLINT_TAIL) / SPACING));
        const end = Math.min(NODES - 1, Math.ceil(head + (3 * GLINT_HEAD) / SPACING));
        for (let i = start; i <= end; i++) {
          const past = (i - head) * SPACING;
          const there =
            past > 0 ? Math.exp(-((past / GLINT_HEAD) ** 2)) : Math.exp(past / GLINT_TAIL);
          const o = (row * NODES + i) * 2 + 1;
          state[o] = (state[o] ?? 0) + light * there;
        }
      }
    });
  };

  return {
    state,
    rows: rays.length,
    /** Advances every ray by `dt`; whether `state` has changed. */
    advance: (dt: number, by: Touch): boolean => {
      const { pointer } = by;
      const steps = Math.ceil(dt / STEP);
      const kept = Math.exp((-DAMPING * dt) / Math.max(1, steps));
      const still =
        last !== null && pointer !== null && last.x === pointer.x && last.y === pointer.y;
      for (let k = 1; k <= steps; k++) {
        const here = alongWay(last, pointer, k / steps);
        const now =
          still || here === null ? here && before : lanes.map((lane) => nearestOn(lane, here));
        for (const ray of rays) {
          touch(ray, before[ray.lane] ?? null, now?.[ray.lane] ?? null, by);
          if (ray.held) pluck(ray, ray.held, dt / steps);
          if (ray.from <= ray.to) swing(ray, dt / steps, kept);
        }
        before = now ?? [];
      }
      if (dt > 0) last = pointer;
      for (const ray of rays) glide(ray, dt);
      const awake = rays.some((ray) => ray.from <= ray.to || ray.glints.length > 0);
      const changed = awake || shown;
      if (changed) write();
      shown = awake;
      return changed;
    },
  };
}
