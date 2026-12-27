import { Euler, Quaternion, Vector3 } from "three/webgpu";
import {
  GEOMETRY_PARALLAX_KNOB,
  GEOMETRY_SHARDS_KNOB,
  GEOMETRY_CRUMPLE_KNOB,
  GEOMETRY_DRIFT_KNOB,
  GEOMETRY_GOLD_KNOB,
  GEOMETRY_SWEEP_KNOB,
} from "@kb/backdrops";
import { knobValue, type KnobValues } from "@kb/model";
import type { Reactions } from "../scene/reactions";
import { clamp01, damp } from "../scene/math";
import type { Variation } from "../scene/seed";

export function glassLook(knobs: KnobValues) {
  return {
    parallax: knobValue(knobs, GEOMETRY_PARALLAX_KNOB),
    shards: Math.round(knobValue(knobs, GEOMETRY_SHARDS_KNOB)),
    cut: knobValue(knobs, GEOMETRY_CRUMPLE_KNOB),
    drift: knobValue(knobs, GEOMETRY_DRIFT_KNOB),
    gold: knobValue(knobs, GEOMETRY_GOLD_KNOB),
    sweep: knobValue(knobs, GEOMETRY_SWEEP_KNOB),
  };
}

export interface Motion {
  readonly time: number;
  readonly halfSpan: number;
  readonly dt: number;
  readonly brush: Brush;
  readonly eye: { x: number; y: number };
  readonly look: ReturnType<typeof glassLook>;
  readonly wave: readonly number[];
}

interface Brush {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

interface Pose {
  rotation: Quaternion;
  dx: number;
  dy: number;
  radius: number;
  height: number;
  thickness: number;
  bend: number;
}

export type Attitude = (motion: Motion, t: number) => Pose;

function orientation() {
  const euler = new Euler();
  const rotation = new Quaternion();
  return (yaw: number, pitch: number, roll: number) =>
    rotation.setFromEuler(euler.set(pitch, yaw, roll, "ZXY"));
}

/** A local push acts at the front of the glass. Its offset from the
 * body's centre also creates torque around the viewing direction. */
function torque() {
  const push = new Vector3();
  return (brush: Brush, x: number, y: number, reach: number) => {
    const dx = (brush.x - x) / reach;
    const dy = (brush.y - y) / reach;
    const speed = Math.hypot(brush.vx, brush.vy);
    const force =
      Math.exp(-0.5 * (dx * dx + dy * dy)) * (0.31 + 0.88 * (1 - Math.exp(-speed / 930)));
    return push
      .set(-brush.vy, brush.vx, (dx * brush.vy - dy * brush.vx) * 1.34)
      .multiplyScalar(force);
  };
}

/** Integrate angular velocity and travel in seconds under drag. A
 * counterstroke brakes the old motion before adding spin of its own.
 * There is no restoring force or angle limit. */
function inertia(gain: number, drag: number) {
  const velocity = new Vector3();
  const step = new Vector3();
  return (force: Vector3, dt: number) => {
    const counter = Math.max(0, -force.dot(velocity));
    const rate = drag + (17 * counter) / (force.length() * velocity.length() + 45);
    const decay = Math.exp(-rate * dt);
    const travel = (1 - decay) / rate;
    step
      .copy(velocity)
      .multiplyScalar(travel)
      .addScaledVector(force, (gain * (dt - travel)) / rate);
    velocity.multiplyScalar(decay).addScaledVector(force, gain * travel);
    return step;
  };
}

export const waistScale = (cut: number) => 1 + (cut - 1) * 0.3;

export function spindle(vary: Variation): Attitude {
  const pose = orientation(),
    push = torque(),
    spin = inertia(0.00515, 0.88);
  const initial = vary.range("yaw", -0.294, -0.218);
  const excursion = { x: 3.24, y: 4.86 };
  const pitch = vary.range("pitch", -0.335, -0.272);
  const lean = vary.range("lean", -0.075, 0.075);
  let angle = initial;
  return ({ dt, brush, look }, t) => {
    const impulse = push(brush, 0, 0, 182);
    impulse.set(0, impulse.y * Math.cos(lean) - impulse.x * Math.sin(lean), 0);
    angle += spin(impulse, dt).y;
    const radius = waistScale(look.cut);
    return {
      dx: excursion.x * look.drift * Math.sin(t * 0.67),
      dy: excursion.y * look.drift * Math.cos(t * 0.61),
      rotation: pose(
        angle + 0.052 * Math.sin(t * 0.72) * look.drift,
        pitch + 0.023 * Math.cos(t * 0.83) * look.drift,
        lean + 0.018 * Math.sin(t * 0.76) * look.drift,
      ),
      height: 1,
      radius,
      thickness: radius,
      bend: 0,
    };
  };
}

export interface Suspension {
  depth: number;
  span: number;
  x: (halfSpan: number) => number;
  y: number;
  yaw: number;
  pitch: number;
  roll: number;
  inertia: number;
}

// Keep loose glass clear of the reading column. A wide head has room
// left of the rows. As that margin disappears, pass above or below them.
export function shardLevel(x: number, y: number, span: number) {
  if (x >= 0) return y;
  const inset = y < 0 ? Math.min(116, 73 + 0.44 * span) : Math.min(133, 95 + 0.44 * span);
  const shift = clamp01((x + 400 + 0.51 * span) / 36);
  return y + (y < 0 ? -1 : 1) * Math.max(0, inset - Math.abs(y)) * shift;
}

/** Rotate about a changing world-space axis by composing unit quaternions.
 * Each piece carries its orientation and momentum across frames. */
export function tumbling(body: Suspension): Attitude {
  const { depth, span } = body;
  // Smaller pieces tumble more readily. Their profiles also give each
  // a separate coast time and an independent, almost imperceptible roll.
  const drag = 0.41 + 0.28 * clamp01((body.inertia - 0.78) / 0.48);
  const distance = clamp01(depth * 1.6);
  const spin = inertia(0.016 * drag * body.inertia * Math.sqrt(72 / span) * distance, drag);
  const push = torque();
  const axis = new Vector3(Math.cos(body.roll), Math.sin(body.roll), body.pitch).normalize();
  const drift = (0.019 + 0.043 * clamp01((130 - span) / 120)) * distance;
  const pose = orientation();
  const attitude = pose(body.yaw, body.pitch, body.roll).clone();
  const delta = new Quaternion();
  return ({ eye, look, halfSpan, dt, brush }, t) => {
    const offset = body.x(halfSpan);
    const x = offset + depth * 9 * look.drift * Math.sin(t * 0.67);
    const compact = clamp01((420 - halfSpan) / 180);
    const scale = 1 - compact * 0.26;
    const y =
      shardLevel(offset, body.y, span) * (1 + 0.28 * compact) +
      depth * 6 * look.drift * Math.cos(t * 0.61);
    const impulse = push(brush, x, y, 54 + 0.4 * span);
    const step = spin(impulse, dt).addScaledVector(axis, dt * drift * look.drift);
    const angle = step.length();
    if (angle > 0)
      attitude.premultiply(delta.setFromAxisAngle(step.divideScalar(angle), angle)).normalize();

    return {
      dx: x - depth * eye.x * 21 * look.parallax,
      dy: y - depth * eye.y * 11 * look.parallax,
      rotation: attitude,
      height: scale,
      radius: scale,
      thickness: look.cut * scale,
      bend: 0,
    };
  };
}

export function distant(depth: number, origin: number): Attitude {
  const pose = orientation();
  return ({ eye, look }, t) => ({
    dx: origin + depth * (10 * look.drift * Math.sin(t * 0.67) - eye.x * 21 * look.parallax),
    dy: depth * (6 * look.drift * Math.cos(t * 0.61) - eye.y * 11 * look.parallax),
    rotation: pose(
      0.12 * Math.sin(t) * look.drift + eye.x * 0.082 * look.parallax,
      0.085 * Math.cos(t * 0.83) * look.drift + eye.y * 0.075 * look.parallax,
      0.025 * Math.sin(t * 0.76) * look.drift,
    ),
    height: 1,
    radius: 1 - Math.max(0, look.cut - 1) * 0.32,
    thickness: look.cut,
    bend: 9 * look.drift,
  });
}

/** The camera and clock see the same calm signal. Damping in seconds
 * lets the camera settle while the individual sheets continue to turn. */
export function glassView(vary: Variation) {
  const eye = { x: 0, y: 0 };
  let lastX = 0,
    lastY = 0;
  let previous: Reactions["pointer"] | undefined;
  let nearLast = 0;

  let time = vary.range("clock", 0, 60);
  return (
    dt: number,
    { pointer, calm }: Reactions,
    width: number,
    height: number,
    span = height,
  ) => {
    const active = 1 - calm;
    time += dt * (0.1 + 0.9 * active);
    const near = pointer.near * active;
    // Sample at mid-step, since the host has already advanced the pointer.
    const x = Math.tanh((pointer.x / width - 0.5) * 3) * near;
    const y = Math.tanh((pointer.y / height - 0.5) * 3) * near;
    eye.x = damp(eye.x, (lastX + x) * 0.5, 6, dt);
    eye.y = damp(eye.y, (lastY + y) * 0.5, 6, dt);
    lastX = x;
    lastY = y;
    // The host holds the last position during departure. Forget that
    // sample when leaving so re-entry cannot kick the glass across a gap.
    const over = pointer.near > 0 && pointer.near >= nearLast;
    const start = over && previous ? previous : pointer;
    nearLast = pointer.near;
    previous = over ? pointer : undefined;
    const scale = span / height;
    const rate = dt > 0 ? (scale * active) / dt : 0;
    const brush = {
      x: ((pointer.x + start.x - width) / 2) * scale,
      y: ((pointer.y + start.y - height) / 2) * scale,
      vx: (pointer.x - start.x) * rate,
      vy: (pointer.y - start.y) * rate,
    };
    return { eye, time, active, brush, dt: dt * (0.1 + 0.9 * active) };
  };
}

/** A short history of the eased write signal. Each hop reads the same
 * wave 110 ms later. Interpolate in seconds so it travels at any frame rate. */
export function cascade(lastHop: number) {
  const samples = [{ at: 0, value: 0 }];
  const wave = Array.from({ length: lastHop + 1 }, () => 0);
  let now = 0;
  return (dt: number, pulse: number) => {
    if (dt <= 0) return wave;
    now += dt;
    samples.push({ at: now, value: pulse });
    let index = samples.length - 1;
    for (let i = 0; i < wave.length; i++) {
      const at = now - i * 0.11;
      while (index > 0 && (samples[index - 1]?.at ?? 0) > at) index--;
      const left = samples[index - 1];
      const right = samples[index];
      wave[i] =
        left && right
          ? left.value + ((right.value - left.value) * (at - left.at)) / (right.at - left.at)
          : 0;
    }
    samples.splice(0, Math.max(0, index - 1));
    return wave;
  };
}
