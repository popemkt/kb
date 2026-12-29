/**
 * The air the veils hang in: a slow, heavy smoke the pointer stirs and
 * nothing else in the scene feels. A stroke drags a broad stream of it
 * along; it keeps going after the pointer has gone, curls round behind
 * itself (nothing piles up: the flow is kept free of divergence), mixes,
 * and has gathered again in three seconds or so: the last thing home.
 *
 * What is kept is how far the air at each cell has been carried, which the
 * developed picture looks back along (`light-trails-shader.ts`), so a veil
 * billows and parts as smoke does, whatever its shape. Cells are spaced in
 * frame heights from the frame's middle and never move, so a change of width
 * disturbs nothing. The air steps by a clock of its own and is read between
 * its steps, so it goes the same way at any frame rate.
 *
 * Pure: positions are frame heights, y up, and time is seconds.
 */
import { alongWay, type Point } from "./lanes";

export const CELL = 0.05;
export const COLUMNS = 288;
export const LINES = 27;

const STEP = 1 / 60;
/** How far round the pointer the air is dragged, and how firmly: for each second it is there, and for each frame height it moves. */
const BREADTH = 0.17;
const GRIP = 8;
const SWEPT = 5;
/** The stream's speed behind a fast stroke, and the stroke's at which it is half that. */
const STREAM = 0.95;
const HALF = 0.22;
/** How long the stream runs on, and how long the air takes to gather again (s). */
const RUNS = 0.75;
const GATHERS = 1.05;
/** Where the air has been carried this far it gathers three times as fast, so it never goes much farther. */
const FAR = 0.26;
/** How much of its neighbours' carrying a cell takes on in a step: corners round off, and thin out, before they are home. */
const MIXES = 0.13;
/** Passes over the pressure in a step. */
const PASSES = 5;
/** How far either side of a stroke the air is worked out (cells). */
const REACH = 20;
const REST = 0.0006;

const field = () => new Float32Array(COLUMNS * LINES);
type Pair = readonly [x: Float32Array, y: Float32Array];

interface Air {
  velocity: Pair;
  /** How far the air at each cell has been carried, and how far it had a step ago. */
  carried: Pair;
  readonly earlier: Pair;
  readonly pressure: Float32Array;
  readonly spread: Float32Array;
  spare: readonly [...Pair, ...Pair];
  /** The columns that may move; none while `from > to`. */
  from: number;
  to: number;
}

const each = ({ from, to }: Air, visit: (o: number, i: number, j: number) => void) => {
  for (let j = 1; j < LINES - 1; j++) {
    for (let i = from; i <= to; i++) visit(j * COLUMNS + i, i, j);
  }
};

/** A stroke from `a` to `b` in a step takes the air about it along. */
function drag(air: Air, a: Point, b: Point, strength: number) {
  const moved = Math.hypot(b.x - a.x, b.y - a.y);
  if (moved < 1e-5 || strength <= 0) return;
  const pace = moved / STEP;
  const stream = (STREAM * pace) / (pace + HALF);
  const [sx, sy] = [((b.x - a.x) / moved) * stream, ((b.y - a.y) / moved) * stream];
  const column = Math.round(b.x / CELL + (COLUMNS - 1) / 2);
  air.from = Math.max(1, Math.min(air.from, column - REACH));
  air.to = Math.min(COLUMNS - 2, Math.max(air.to, column + REACH));
  const [u, v] = air.velocity;
  each(air, (o, i, j) => {
    const x = (i - (COLUMNS - 1) / 2) * CELL;
    const y = (j - (LINES - 1) / 2) * CELL;
    const t = Math.min(
      1,
      Math.max(0, ((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y)) / (moved * moved)),
    );
    const dx = x - a.x - (b.x - a.x) * t;
    const dy = y - a.y - (b.y - a.y) * t;
    const near = Math.exp(-(dx * dx + dy * dy) / (BREADTH * BREADTH));
    const taken = 1 - Math.exp(-(STEP * GRIP + moved * SWEPT) * near * strength);
    u[o] = (u[o] ?? 0) + (sx - (u[o] ?? 0)) * taken;
    v[o] = (v[o] ?? 0) + (sy - (v[o] ?? 0)) * taken;
  });
}

/** Takes out of the flow whatever would pile the air up. */
function settle(air: Air) {
  const { pressure, spread } = air;
  const [u, v] = air.velocity;
  each(air, (o) => {
    spread[o] =
      ((u[o + 1] ?? 0) - (u[o - 1] ?? 0) + (v[o + COLUMNS] ?? 0) - (v[o - COLUMNS] ?? 0)) / 2;
  });
  // The last step's pressure is a good guess at this one's, so a few passes are enough.
  for (let pass = 0; pass < PASSES; pass++) {
    each(air, (o) => {
      const round =
        (pressure[o - 1] ?? 0) +
        (pressure[o + 1] ?? 0) +
        (pressure[o - COLUMNS] ?? 0) +
        (pressure[o + COLUMNS] ?? 0);
      const p = pressure[o] ?? 0;
      pressure[o] = p + ((round - (spread[o] ?? 0)) / 4 - p) * 1.5;
    });
  }
  each(air, (o) => {
    u[o] = (u[o] ?? 0) - ((pressure[o + 1] ?? 0) - (pressure[o - 1] ?? 0)) / 2;
    v[o] = (v[o] ?? 0) - ((pressure[o + COLUMNS] ?? 0) - (pressure[o - COLUMNS] ?? 0)) / 2;
  });
}

/** Everything the air carries, from where the flow brought it. */
function flow(air: Air) {
  const [u, v] = air.velocity;
  const [cx, cy] = air.carried;
  const [nu, nv, nx, ny] = air.spare;
  const runs = Math.exp(-STEP / RUNS);
  let most = 0;
  each(air, (o, i, j) => {
    const ux = u[o] ?? 0;
    const uy = v[o] ?? 0;
    const x = Math.min(COLUMNS - 2, Math.max(0, i - (ux * STEP) / CELL));
    const y = Math.min(LINES - 2, Math.max(0, j - (uy * STEP) / CELL));
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const tx = x - ix;
    const ty = y - iy;
    const q = iy * COLUMNS + ix;
    const read = (f: Float32Array) =>
      ((f[q] ?? 0) * (1 - tx) + (f[q + 1] ?? 0) * tx) * (1 - ty) +
      ((f[q + COLUMNS] ?? 0) * (1 - tx) + (f[q + COLUMNS + 1] ?? 0) * tx) * ty;
    const round = (f: Float32Array) =>
      (f[o - 1] ?? 0) + (f[o + 1] ?? 0) + (f[o - COLUMNS] ?? 0) + (f[o + COLUMNS] ?? 0);
    const dx = read(cx) + ux * STEP + (round(cx) - 4 * (cx[o] ?? 0)) * MIXES;
    const dy = read(cy) + uy * STEP + (round(cy) - 4 * (cy[o] ?? 0)) * MIXES;
    const far = Math.hypot(dx, dy);
    const kept = Math.exp((-STEP / GATHERS) * (1 + 2 * (far / FAR) ** 2));
    nu[o] = read(u) * runs;
    nv[o] = read(v) * runs;
    nx[o] = dx * kept;
    ny[o] = dy * kept;
    most = Math.max(most, far, Math.abs(ux), Math.abs(uy));
  });
  air.spare = [u, v, cx, cy];
  air.velocity = [nu, nv];
  air.carried = [nx, ny];
  if (most > REST) return;
  for (const f of [...air.velocity, ...air.carried, ...air.spare, ...air.earlier, air.pressure])
    f.fill(0);
  air.from = COLUMNS;
  air.to = 0;
}

export function slipstream() {
  const air: Air = {
    velocity: [field(), field()],
    carried: [field(), field()],
    earlier: [field(), field()],
    pressure: field(),
    spread: field(),
    spare: [field(), field(), field(), field()],
    from: COLUMNS,
    to: 0,
  };
  /** How far the air at each cell has been carried: x, y. */
  const state = new Float32Array(COLUMNS * LINES * 2);
  let due = 0;
  let last: Point | null = null;
  /** Where the pointer was when the air last stepped. */
  let stood: Point | null = null;
  let shown = false;

  return {
    state,
    /** Advances the air by `dt`; whether `state` has changed. */
    advance: (dt: number, pointer: Point | null, strength: number): boolean => {
      due += dt;
      while (due >= STEP) {
        due -= STEP;
        // Where the pointer was by the end of this step.
        const t = dt > 0 ? Math.max(0, 1 - due / dt) : 1;
        const now = alongWay(last, pointer, t);
        if (stood && now) drag(air, stood, now, strength);
        stood = now;
        if (air.from > air.to) continue;
        settle(air);
        air.earlier[0].set(air.carried[0]);
        air.earlier[1].set(air.carried[1]);
        flow(air);
      }
      if (dt > 0) last = pointer;
      const awake = air.from <= air.to;
      const changed = awake || shown;
      shown = awake;
      if (!changed) return false;
      const t = due / STEP;
      const [wasX, wasY] = air.earlier;
      const [isX, isY] = air.carried;
      for (let o = 0; o < COLUMNS * LINES; o++) {
        const x = wasX[o] ?? 0;
        const y = wasY[o] ?? 0;
        state[o * 2] = x + ((isX[o] ?? 0) - x) * t;
        state[o * 2 + 1] = y + ((isY[o] ?? 0) - y) * t;
      }
      return true;
    },
  };
}
