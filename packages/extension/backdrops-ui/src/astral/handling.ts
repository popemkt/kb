/** Tangential work on a projected instrument. Points are in frame heights,
 * relative to the centre, the same coordinates as the orthographic stage. */
import type { Matrix4 } from "three/webgpu";
import { clamp, smoothstep, TAU } from "../scene/math";
import type { Grip } from "./astral";

interface Point {
  readonly x: number;
  readonly y: number;
}
interface Bearing {
  readonly grip: Grip;
  readonly frame: Matrix4;
  angle: number;
  velocity: number;
}

interface Contact {
  readonly bearing: Bearing;
  readonly distance: number;
  readonly depth: number;
  readonly tangent: Point;
}

// Project the rim instead of inverting its plane. Even an edge-on ring
// has a well-defined tangent. At a crossing the nearer branch catches first.
const circle = Array.from({ length: 48 }, (_, i) => ({
  x: Math.cos((TAU * i) / 48),
  y: Math.sin((TAU * i) / 48),
}));

function closest(bearings: readonly Bearing[], point: Point): Contact | undefined {
  let best: Contact | undefined;
  for (const bearing of bearings) {
    const {
      grip,
      frame: { elements: m },
    } = bearing;
    const x = point.x - m[12],
      y = point.y - m[13];
    const r = grip.radius;
    const size = r * Math.hypot(m[0], m[1], m[2]);
    if (Math.hypot(x, y) > size + 0.085) continue;
    if (grip.kind === "wind" || grip.kind === "chart") {
      const distance = Math.max(0, Math.hypot(x, y) - size);
      if (distance < (best?.distance ?? Infinity))
        best = { bearing, distance, depth: m[14], tangent: { x: -y, y: x } };
      continue;
    }
    let previous = circle.at(-1);
    if (!previous) continue;
    for (const next of circle) {
      const ax = r * (previous.x * m[0] + previous.y * m[4]);
      const ay = r * (previous.x * m[1] + previous.y * m[5]);
      const dx = r * (next.x * m[0] + next.y * m[4]) - ax;
      const dy = r * (next.x * m[1] + next.y * m[5]) - ay;
      const along = clamp(
        ((x - ax) * dx + (y - ay) * dy) / Math.max(1e-12, dx * dx + dy * dy),
        0,
        1,
      );
      const distance = Math.hypot(x - ax - along * dx, y - ay - along * dy);
      const c = previous.x + along * (next.x - previous.x);
      const s = previous.y + along * (next.y - previous.y);
      const depth = m[14] + r * (c * m[2] + s * m[6]);
      previous = next;
      if (
        best &&
        (distance > best.distance + 0.004 ||
          (distance >= best.distance - 0.004 && depth < best.depth))
      )
        continue;
      best = {
        bearing,
        distance,
        depth,
        tangent: { x: r * (c * m[4] - s * m[0]), y: r * (c * m[5] - s * m[1]) },
      };
    }
  }
  return best;
}

export function handling() {
  const bearings: Bearing[] = [];
  let previous: Point | null = null;
  let reserve = 0;
  let release = 0.91;
  let gear = 0;
  function apply(point: Point, stroke: Point | null, gain: number) {
    const hit = closest(bearings, point);
    if (!hit) return;
    const { bearing, tangent, distance } = hit;
    const { grip } = bearing;
    const strength = gain * (1 - smoothstep(0.012, 0.082, distance));
    if (strength <= 0) return;
    const leverage = tangent.x * tangent.x + tangent.y * tangent.y;
    const { x: dx, y: dy } = stroke ?? { x: 0, y: 0 };
    const drag = (dx * tangent.x + dy * tangent.y) / Math.max(leverage, 0.0064);
    // A ratchet winds in either direction. The others keep the sign of the stroke.
    if (grip.kind === "wind") {
      const work = !stroke ? 3.4 : Math.max(Math.abs(drag), Math.hypot(dx, dy) * 1.6) * 2.45;

      reserve = Math.min(9, reserve + work * strength);
      return;
    }
    // A deliberate tap travels by the engraved division. Only the brush
    // speed is limited, so the chart can cover an entire sector.
    if (!stroke) {
      bearing.velocity += grip.kick * strength * grip.drag;
    } else {
      const kick = clamp(drag, -0.58, 0.58) * grip.gain;
      const limit = Math.max(3.8, Math.abs(bearing.velocity));
      bearing.velocity = clamp(bearing.velocity + kick * strength * grip.drag, -limit, limit);
    }
  }
  return {
    attach(grip: Grip, frame: Matrix4) {
      const bearing = { grip, frame, angle: 0, velocity: 0 };
      bearings.push(bearing);
      return bearing;
    },
    resetPointer() {
      previous = null;
    },
    advance(dt: number, hand: Point | null, press: Point | null, calm: number, notch: () => void) {
      if (dt <= 0) {
        previous = null;
        return;
      }
      if (hand && previous) {
        const dx = hand.x - previous.x,
          dy = hand.y - previous.y;
        const travel = Math.hypot(dx, dy);
        if (travel > 0 && travel < 0.55) {
          const steps = Math.ceil(travel / 0.038);
          for (let i = 1; i <= steps; i++) {
            apply(
              { x: previous.x + (dx * i) / steps, y: previous.y + (dy * i) / steps },
              { x: dx / steps, y: dy / steps },
              1 - calm,
            );
          }
        }
      }
      previous = hand;
      if (press) apply(press, null, 1 - calm);
      const unwound = reserve * -Math.expm1(-dt * 1.27);
      release += unwound;
      reserve -= unwound;
      while (release >= 1) {
        notch();
        release -= 1;
      }
      gear = 0;
      for (const bearing of bearings) {
        const { grip } = bearing;
        if (grip.kind === "wind") continue;
        const drag = grip.drag + calm * 3;
        const loss = -Math.expm1(-drag * dt);
        bearing.angle += (bearing.velocity * loss) / drag;
        bearing.velocity *= 1 - loss;
        if (grip.kind === "chart" || grip.kind === "train") gear = bearing.angle / grip.ratio;
      }
    },
    /** An engaged gear's angle referred to the train's input shaft. */
    input: () => gear,
  };
}
