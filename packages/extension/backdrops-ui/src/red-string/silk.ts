import { CatmullRomCurve3, Vector3 } from "three/webgpu";
import { KNOT_KNOBS, LOOM_KNOBS, THREAD_KNOBS } from "@kb/backdrops";
import { knobValue, type KnobValues } from "@kb/model";
import { clamp, damp, smoothstep } from "../scene/math";
import type { Reactions } from "../scene/reactions";

export function settings(values: KnobValues) {
  const read = (knob: typeof THREAD_KNOBS.wind) => knobValue(values, knob);
  return {
    wind: read(THREAD_KNOBS.wind),
    tension: read(THREAD_KNOBS.tension),
    brush: read(THREAD_KNOBS.brush),
    parallax: read(THREAD_KNOBS.parallax),
    pulse: read(THREAD_KNOBS.pulse),
    turn: read(KNOT_KNOBS.turn),
    rim: read(KNOT_KNOBS.rim),
    focus: read(KNOT_KNOBS.focus),
    stars: read(LOOM_KNOBS.stars),
    water: read(LOOM_KNOBS.water),
    gauge: read(LOOM_KNOBS.gauge),
  };
}
export type Settings = ReturnType<typeof settings>;

export type Point = [number, number, number];
export interface Cord {
  points: Point[];
  radius: number;
  layer: "plait" | "floss" | "mist" | "filament" | "mirror";
  /** Helical plies round the spine. */
  plies?: number;
  blur?: number;
  light?: number;
  taper?: number;
  /** Distance from the breeze's fixed end, and sideways motion at that end. */
  give?: number;
  /** Depth of a free cut end above the water, from distant to near. */
  drop?: { depth: number; finish: "tassel" | "bead" | "knot" | "cut" };
  joint?: number;
  links?: number;
  /** A closed eye is feathered radially up to its centre. */
  eye?: Point;
  phase?: number;
  /** Delay of a write at the two ends. */
  flight?: [number, number];
  /** Shared by the threads meeting this point and their broken reflection. */
  pool?: { x: number; y: number; at: number; strength: number };
}

export interface Sample {
  origin: Vector3;
  p: Vector3;
  distance: number;
  t: number;
  radius: number;
  across: number;
  bias: number;
  ao: number;
  phase: number;
}

export interface Thread {
  cord: Cord;
  samples: Sample[];
  length: number;
  strikes: Strike[];
  flex: number;
  contact: Sample | undefined;
}
interface Strike {
  at: number;
  distance: number;
  strength: number;
}

function bindingWidth(end: number, drop: NonNullable<Cord["drop"]>) {
  if (drop.finish === "cut") return 1 + 0.97 * smoothstep(4, 0, end);
  if (drop.finish === "tassel")
    return 1 + 3.2 * smoothstep(10, 0, end) + 1.85 * Math.max(0, 1 - ((end - 10) / 1.5) ** 2);
  const bead = Math.max(0, 1 - ((end - 6.4) / 2.5) ** 2);
  const cuff = Math.max(0, 1 - ((end - 3.7) / 0.78) ** 2);
  if (drop.finish === "knot") return 1 + bead * 1.55 + cuff * 1.8;
  return 1 + bead * 2.15 + cuff * 1.42 + 0.52 * smoothstep(3, 0.4, end);
}
function stations(cord: Cord, length: number) {
  // A single reflection strip spans both halves of the wake.
  if (cord.layer === "mirror") return [0, 0.5, 1];
  const fine = cord.give !== undefined || (cord.layer === "mist" && length < 90);
  const pitch = (cord.plies ?? 1) > 1 ? 1.9 : cord.layer === "floss" ? 2.5 : fine ? 1.3 : 6;
  const steps = Math.max(4, Math.ceil(length / pitch));
  const times = Array.from({ length: steps + 1 }, (_, i) => i / steps);
  if (cord.drop !== undefined) {
    // Spend the extra samples only on the tiny knot above the cut.
    const start = 1 - 14 / length;
    times.length = Math.ceil(start * steps);
    for (let i = 0; i <= 24; i++) times.push(start + ((1 - start) * i) / 24);
  }
  return times;
}

/** Arc length along the untwisted spine is the material coordinate. It stays
 * fixed through a bend, including on the underside of a crossing. */
export function spin(cord: Cord): Thread[] {
  const curve = new CatmullRomCurve3(cord.points.map((p) => new Vector3(...p)));
  const length = curve.getLength();
  const plies = cord.plies ?? 1;
  const times = stations(cord, length);
  const spine = cord.layer === "mirror" ? curve.points : times.map((t) => curve.getPointAt(t));
  // Carry the broad face of the flat braid around the spine. The two
  // normal axes span its cross-section, with the second facing the eye.
  const frame =
    plies > 1
      ? spine.map((s, i) => {
          const axis = new Vector3().subVectors(spine[i + 1] ?? s, spine[i - 1] ?? s).normalize();
          // At tight returns the tangent can point straight at the eye.
          // Foreshorten the plait instead of flipping it through 180°.
          const wide = new Vector3(-axis.y, axis.x, 0);
          wide.divideScalar(Math.max(0.57, wide.length()));
          return { wide, front: new Vector3().crossVectors(axis, wide) };
        })
      : undefined;
  const strikes: Strike[] = [];
  const turn = (Math.PI * 2) / (cord.radius * (cord.radius > 5 ? 7.9 : 8.3));
  const twistVariation = 0.24;
  return Array.from({ length: plies }, (_, ply) => {
    const samples = spine.map((center, i) => {
      const t = times[i] ?? 0;
      const distance = t * length;
      const phase = (cord.phase ?? 0) + (ply * 2 * Math.PI) / plies;
      const angle =
        distance * turn + phase + twistVariation * Math.sin(distance * 0.064 + phase * 0.04);
      const axes = frame?.[i];
      const bias = Math.cos(angle) * 0.477;
      const r =
        cord.radius *
        (cord.drop === undefined
          ? 1 - (cord.taper ?? 0) * t ** 3
          : bindingWidth(length - distance, cord.drop));
      const origin = center.clone();
      // A figure eight in cross-section alternates over and under at
      // each crossing. The plies trade sides twice per braid repeat.
      if (axes) {
        origin
          .addScaledVector(axes.wide, bias * r)
          .addScaledVector(axes.front, Math.sin(2 * angle) * r * 0.43);
      }
      const across =
        plies > 1 ? ((center.x - origin.x) * 0.93 + (center.y - origin.y) * 0.37) / r : 0;
      return {
        origin,
        p: origin.clone(),
        distance,
        t,
        radius: plies > 1 ? r * 0.586 : r,
        across,
        bias,
        ao: 1,
        phase,
      };
    });
    const { pool } = cord;
    const contact =
      pool && cord.layer === "filament"
        ? samples.reduce((best, s) =>
            Math.abs(s.origin.x - pool.x) + Math.abs(s.origin.y - pool.y) <
            Math.abs(best.origin.x - pool.x) + Math.abs(best.origin.y - pool.y)
              ? s
              : best,
          )
        : undefined;
    return { cord, samples, length, strikes, contact, flex: 0 };
  });
}

const key = (x: number, y: number) => x * 4096 + y;
const cell = (x: number) => Math.floor(x / 13);

function shadeAt(cells: Map<number, Sample[]>, { x, y, z }: Vector3) {
  let shade = 0;
  for (let j = -1; j <= 1; ++j)
    for (let i = -1; i <= 1; ++i) {
      const neighbours = cells.get(key(cell(x) + i, cell(y) + j));
      if (!neighbours) continue;
      for (const other of neighbours) {
        const dz = other.origin.z - z;
        if (dz < 1 || dz > 19) continue;
        const dx = other.origin.x - x + dz * 0.36;
        const dy = other.origin.y - y + dz * 0.1;
        const d = dx * dx + dy * dy + dz * dz * 0.17;
        shade += Math.min(1, (other.radius * other.radius) / (1 + d)) * Math.max(0, 1 - d / 128);
      }
    }
  return shade;
}

/** Bake soft contact shadows on the rest pose. Neighbours in front and
 * toward the low sun count most. A cell holds about one crossing. */
export function occlude(threads: Thread[]) {
  const cells = new Map<number, Sample[]>();
  for (const { samples } of threads)
    for (const sample of samples) {
      const { x, y } = sample.origin;
      const k = key(cell(x), cell(y));
      const list = cells.get(k) ?? [];
      list.push(sample);
      cells.set(k, list);
    }
  for (const { samples } of threads)
    for (const sample of samples) {
      const shade = shadeAt(cells, sample.origin);
      sample.ao = 0.08 + 0.92 * Math.exp(-0.22 * shade);
    }
}

export interface Pattern {
  sx: number;
  sy: number;
  hem: number;
  /** Pattern units per device pixel. */
  pixel: number;
}

export interface Air {
  now: number;
  wind: number;
  camera: number;
  dt: number;
  settle: boolean;
  stiffness: number;
  push: number;
  force: number;
  swing: number;
  twist: number;
  pulse: number;
  warmth: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  near: number;
}

/** The wind slows as a person types. The propagation clock keeps running,
 * so a wave already in flight can always reach the water. */
export function breeze(phase: number, viewport = () => 780) {
  const air: Air = {
    now: 0,
    wind: phase,
    camera: 0,
    dt: 0,
    settle: true,
    stiffness: 1,
    push: 0,
    force: 0,
    swing: 0,
    twist: 0,
    pulse: -10,
    warmth: 0,
    x: 0,
    y: 0,
    dx: 0,
    dy: 0,
    near: 0,
  };
  let last = 0;
  let launched = -10;
  let previous: Settings | undefined;
  let drift = 0;
  let pull = 0;
  return (dt: number, r: Reactions, look: Settings, x: number, y: number) => {
    const free = 1 - r.calm * 0.88;
    // A held frame stays frozen until its owner changes the equilibrium.
    air.settle =
      previous === undefined ||
      (dt === 0 &&
        (previous.wind !== look.wind ||
          previous.tension !== look.tension ||
          previous.turn !== look.turn));
    previous = look;
    air.now += dt;
    air.wind += dt * free;
    air.dx = air.near > 0 ? x - air.x : 0;
    air.dy = air.near > 0 ? y - air.y : 0;
    air.near = r.pointer.near * free;
    air.x = x;
    air.y = y;
    air.dt = dt;
    air.stiffness = Math.sqrt(look.tension);
    const t = air.wind;
    // Carry changes in wind pressure into the silk gradually, including
    // during a burst of typing. The first pose is already at equilibrium.
    const pressure = Math.min(1.65, look.wind / air.stiffness) * (1 - r.calm * 0.4);
    air.force = air.settle ? pressure : damp(air.force, pressure, 1.55, dt);
    const speed = dt > 0 ? clamp((air.dx + air.dy * 0.25) / (dt * 740), -1, 1) : 0;
    air.push = clamp(speed * air.near * look.brush, -1.45, 1.45);
    const pan = (r.pointer.x / viewport() - 0.5) * 2.22;
    drift = damp(drift, clamp(pan, -1, 1) * air.near, 3.8, dt);
    const travel = drift * look.parallax * 0.5;
    air.camera =
      travel * 34 +
      smoothstep(0, 0.65, look.parallax) *
        air.force *
        (2.7 * Math.sin(t * 0.51) + 1.4 * Math.sin(t * 0.29));
    const local = air.push * (1 - smoothstep(88, 194, Math.hypot(x, y - 118)));
    pull = damp(pull, local * 10, 5, dt);
    air.swing = clamp(
      (3.4 * Math.sin(t * 1.13) + 1.7 * Math.sin(t * 0.63 + 0.7)) * air.force + pull,
      -10,
      10,
    );
    air.twist = clamp(
      (travel * 0.071 + air.force * (0.084 * Math.sin(t * 0.91) + 0.035 * Math.cos(t * 1.57))) *
        look.turn,
      -0.22,
      0.22,
    );
    if (r.stir > last && r.stir > 0.11 && air.now - launched > 1.4) launched = air.now;
    last = r.stir;
    air.pulse = air.now - launched;
    air.warmth = r.stir * look.pulse;
    return air;
  };
}

/** Find the closest contact on the whole swept pointer segment, even when
 * successive frames straddle a hairline. */
export function brush(thread: Thread, a: Air, look: Settings) {
  const travel2 = a.dx * a.dx + a.dy * a.dy;
  const { strikes } = thread;
  while (strikes[0] && a.now - strikes[0].at > 2.7) strikes.shift();
  const last = strikes.at(-1);
  if (travel2 < 0.01 || a.near < 0.03 || (last && a.now - last.at < 0.28)) return;
  let best = 22 * 22;
  let touch: Sample | undefined;
  for (const s of thread.samples) {
    const x = s.p.x - a.x;
    const y = s.p.y - a.y;
    const along = clamp(-(x * a.dx + y * a.dy) / travel2, 0, 1);
    const d = (x + a.dx * along) ** 2 + (y + a.dy * along) ** 2;
    if (d < best) {
      best = d;
      touch = s;
    }
  }
  if (touch) {
    const sign = Math.sign(Math.abs(a.dx) > Math.abs(a.dy) ? a.dx : a.dy);
    strikes.push({
      at: a.now,
      distance: touch.distance,
      strength: sign * look.brush * Math.min(1, a.near * 3) * (1 - (0.53 * Math.sqrt(best)) / 22),
    });
  }
}

export function waveAge(strike: Strike, sample: Sample, air: Air, look: Settings) {
  const travel = Math.abs(sample.distance - strike.distance) / (420 * Math.sqrt(look.tension));
  return air.now - strike.at - travel;
}

/** A string under tension moves in its fundamental mode. A strike
 * excites the entire bow. Only its energy travels on to the pool. */
export function wave(thread: Thread, a: Air, look: Settings) {
  // A weighted end swings on a longer time scale, proportional to
  // sqrt(length). The cord leads the bead during acceleration and
  // straightens as the impulse dies away.
  const free = thread.cord.drop !== undefined;
  const rate = free
    ? 2.14 * Math.sqrt(185 / thread.length) * Math.max(0.84, Math.sqrt(look.tension))
    : 7.6 * Math.sqrt(look.tension);
  let displacement = 0,
    flex = 0;
  for (const strike of thread.strikes) {
    const u = (a.now - strike.at) * rate;
    const envelope = strike.strength * u * Math.exp(2 - 2 * u);
    displacement += envelope * u;
    flex += envelope * (1 - u);
  }
  thread.flex = free ? 4.25 * Math.tanh(flex) : 0;
  return Math.tanh(displacement);
}
