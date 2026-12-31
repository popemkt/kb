/**
 * Work done on a projected instrument by a hand (`Bearing`, `Grip`). Points
 * are in frame heights from the frame's centre, the coordinates of the
 * orthographic stage. A stroke catches the nearest rim, a face or a ball, and
 * turns the bearing that carries it by the share of the stroke that runs the
 * way the caught point would go; so a sphere turns about its poles wherever
 * it is brushed, and any wheel of a train turns the train.
 */
import type { Point } from "../astral-shared/stage";
import type { Matrix4 } from "three/webgpu";
import { clamp, smoothstep, TAU } from "../scene/math";
import type { Bearing, Grip } from "./schematic";
import { settle } from "./stack";

/** A turn under way: how far, how fast (radians, a second), and what brings it to rest. */
interface Turning {
  angle: number;
  velocity: number;
  readonly rests:
    | { readonly kind: "coast"; readonly drag: number }
    | { readonly kind: "cradle"; readonly rate: number; readonly limit: number };
}

/** A bearing as built: the axis it turns about (its matrix's z), and its turn; a wound one has none. */
interface Held {
  readonly bearing: Bearing;
  readonly axis: Matrix4;
  readonly turning: Turning | null;
  /** Its turn against the turning's: a geared part's ratio to the shaft. */
  readonly ratio: number;
}

/** Where a hand caught a part: how far from it, how near the eye, and the way that point goes a radian of its bearing's turn. */
interface Contact {
  readonly held: Held;
  readonly distance: number;
  readonly depth: number;
  readonly way: Point;
}

const RIM = Array.from({ length: 48 }, (_, i) => ({
  x: Math.cos((TAU * i) / 48),
  y: Math.sin((TAU * i) / 48),
}));

/** How far past a rim a hand still catches it, and how near it holds it whole (frame heights). */
const CATCH = 0.075;
const FIRM = 0.012;
/** Rims this close count as crossing: the nearer to the eye is caught. */
const CROSSING = 0.004;

/** The way a point `offset` from an axis goes on the page, a radian of turn about it. */
function wayAbout({ elements: m }: Matrix4, x: number, y: number, z: number): Point {
  const size = Math.hypot(m[8], m[9], m[10]) || 1;
  const [ax, ay, az] = [m[8] / size, m[9] / size, m[10] / size];
  const [rx, ry, rz] = [x - m[12], y - m[13], z - m[14]];
  return { x: ay * rz - az * ry, y: az * rx - ax * rz };
}

interface Caught {
  readonly grip: Grip;
  readonly frame: Matrix4;
  readonly held: Held;
}

/** The point of a face under `point`, or null off it. */
function onFace({ grip, frame }: Caught, point: Point) {
  const { elements: m } = frame;
  const across = m[0] * m[5] - m[4] * m[1];
  // Edge on, a face has nothing under the pointer.
  if (Math.abs(across) < 1e-9) return null;
  const [x, y] = [point.x - m[12], point.y - m[13]];
  const u = (x * m[5] - y * m[4]) / across;
  const v = (y * m[0] - x * m[1]) / across;
  if (Math.hypot(u, v) > grip.radius) return null;
  return { x: point.x, y: point.y, z: m[14] + u * m[2] + v * m[6] };
}

/** The point of a ball's near side under `point`, or null off it. */
function onBall({ grip, frame }: Caught, point: Point) {
  const { elements: m } = frame;
  const r = grip.radius * Math.hypot(m[0], m[1], m[2]);
  const [x, y] = [point.x - m[12], point.y - m[13]];
  const deep = r * r - x * x - y * y;
  return deep < 0 ? null : { x: point.x, y: point.y, z: m[14] + Math.sqrt(deep) };
}

/** The nearest point of a rim to `point`; where it crosses itself, the one nearer the eye. */
function onRim({ grip, frame }: Caught, point: Point) {
  const { elements: m } = frame;
  const r = grip.radius;
  const at = (c: number, s: number) => ({
    x: m[12] + r * (c * m[0] + s * m[4]),
    y: m[13] + r * (c * m[1] + s * m[5]),
    z: m[14] + r * (c * m[2] + s * m[6]),
  });
  let best: { x: number; y: number; z: number; distance: number } | null = null;
  let from = RIM.at(-1) ?? { x: 1, y: 0 };
  for (const to of RIM) {
    const [a, b] = [at(from.x, from.y), at(to.x, to.y)];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const along = clamp(
      ((point.x - a.x) * dx + (point.y - a.y) * dy) / Math.max(1e-12, dx * dx + dy * dy),
      0,
      1,
    );
    const near = { x: a.x + along * dx, y: a.y + along * dy, z: a.z + along * (b.z - a.z) };
    const distance = Math.hypot(point.x - near.x, point.y - near.y);
    from = to;
    if (best === null || nearer({ distance, depth: near.z }, { ...best, depth: best.z }))
      best = { ...near, distance };
  }
  return best;
}

/** Where `point` catches a grip, and how far from it: a face or a ball under it, or else the nearest of its rim; a ball has none. */
function hitOf(caught: Caught, point: Point) {
  const under = { rim: () => null, face: onFace, ball: onBall }[caught.grip.on](caught, point);
  if (under !== null) return { ...under, distance: 0 };
  return caught.grip.on === "ball" ? null : onRim(caught, point);
}

type Reach = Pick<Contact, "distance" | "depth">;
/** Whether `a` is caught before `b`: the closer to the hand, or at a crossing the closer to the eye. */
const nearer = (a: Reach, b: Reach): boolean =>
  Math.abs(a.distance - b.distance) <= CROSSING ? a.depth > b.depth : a.distance < b.distance;

/** The most a stroke turns a part in one go (radians), and how fast one may set it going (a second). */
const STROKE = 0.58;
const FASTEST = 5;
/** What a tap winds, and a stroke by its turn or its length. */
const TAP_WINDS = 3.4;
const STROKE_WINDS = 2.45;
/** The most the spring holds (ticks), and how quickly it pays out (1/s). */
const SPRING = 9;
const UNWINDS = 1.27;

/** What `point` catches of `grips`, if anything is in reach. */
function reached(grips: readonly Caught[], point: Point): Contact | null {
  let best: Contact | null = null;
  for (const grip of grips) {
    const hit = hitOf(grip, point);
    if (hit === null || hit.distance > CATCH) continue;
    const contact = { distance: hit.distance, depth: hit.z };
    if (best !== null && !nearer(contact, best)) continue;
    best = { ...contact, held: grip.held, way: wayAbout(grip.held.axis, hit.x, hit.y, hit.z) };
  }
  return best;
}

export function handling() {
  const grips: Caught[] = [];
  const turnings: Turning[] = [];
  /** The one shaft every geared bearing is on. */
  let shaft: Turning | undefined;
  let previous: Point | null = null;
  let reserve = 0;
  let release = 0.91;

  /** Work at `point`: a stroke, or a tap (null). Whether it caught anything. */
  function work(point: Point, stroke: Point | null, share: number): boolean {
    const contact = reached(grips, point);
    if (contact === null) return false;
    const { held, way, distance } = contact;
    const { bearing, turning, ratio } = held;
    const firm = share * (1 - smoothstep(FIRM, CATCH, distance));
    if (firm <= 0) return false;
    const leverage = Math.max(way.x * way.x + way.y * way.y, 0.0064);
    const turned = stroke ? (stroke.x * way.x + stroke.y * way.y) / leverage : 0;
    if (bearing.kind === "wind" || turning === null) {
      // A ratchet winds whichever way it is worked.
      const wound = stroke
        ? Math.max(Math.abs(turned), Math.hypot(stroke.x, stroke.y) * 1.6) * STROKE_WINDS
        : TAP_WINDS;
      reserve = Math.min(SPRING, reserve + wound * firm);
      return true;
    }
    const { rests } = turning;
    const pace = rests.kind === "coast" ? rests.drag : rests.rate;
    if (stroke === null) {
      // A tap sends it a whole division, however far that is.
      turning.velocity += (bearing.kick * firm * pace) / ratio;
      return true;
    }
    const push = clamp(turned, -STROKE, STROKE) * bearing.gain;
    const fastest = Math.max(FASTEST, Math.abs(turning.velocity * ratio));
    turning.velocity =
      clamp(turning.velocity * ratio + push * firm * pace, -fastest, fastest) / ratio;
    return true;
  }

  const turningOf = (bearing: Bearing): Turning | null => {
    if (bearing.kind === "wind") return null;
    if (bearing.kind === "coast" && bearing.ratio !== undefined && shaft) return shaft;
    const turning: Turning = { angle: 0, velocity: 0, rests: bearing };
    turnings.push(turning);
    if (bearing.kind === "coast" && bearing.ratio !== undefined) shaft = turning;
    return turning;
  };

  return {
    /** A bearing whose axis is `axis`'s z. */
    hold: (bearing: Bearing, axis: Matrix4): Held => ({
      bearing,
      axis,
      turning: turningOf(bearing),
      ratio: (bearing.kind === "coast" ? bearing.ratio : undefined) ?? 1,
    }),
    /** A place to catch what `held` carries: `grip` in `frame`'s plane. */
    grasp: (grip: Grip, frame: Matrix4, held: Held) => {
      grips.push({ grip, frame, held });
    },
    /** The next stroke begins anew: the frame moved under the pointer. */
    lift: () => {
      previous = null;
    },
    /** How far the shaft has been turned (radians). */
    shaft: () => shaft?.angle ?? 0,
    /**
     * Advance by `dt`: the pointer at `hand`, a tap at `press`; `calm` lets go
     * while the owner types; `tick` is called for each notch the spring pays
     * out. Whether the tap caught anything.
     */
    advance(
      dt: number,
      hand: Point | null,
      press: Point | null,
      calm: number,
      tick: () => void,
    ): boolean {
      if (dt <= 0) {
        previous = null;
        return false;
      }
      if (hand && previous) {
        const [dx, dy] = [hand.x - previous.x, hand.y - previous.y];
        const travel = Math.hypot(dx, dy);
        // A jump across the frame is not a stroke.
        const steps = travel < 0.55 ? Math.ceil(travel / 0.038) : 0;
        for (let i = 1; i <= steps; i++) {
          work(
            { x: previous.x + (dx * i) / steps, y: previous.y + (dy * i) / steps },
            { x: dx / steps, y: dy / steps },
            1 - calm,
          );
        }
      }
      previous = hand;
      const tapped = press !== null && work(press, null, 1 - calm);
      const unwound = reserve * -Math.expm1(-dt * UNWINDS);
      release += unwound;
      reserve -= unwound;
      while (release >= 1) {
        tick();
        release -= 1;
      }
      for (const turning of turnings) turnOn(turning, dt, calm);
      return tapped;
    },
  };
}

/** A turning a step on: it coasts to rest, or goes back to where it lies. */
function turnOn(turning: Turning, dt: number, calm: number) {
  const { rests } = turning;
  if (rests.kind === "cradle") {
    const next = settle({ value: turning.angle, speed: turning.velocity }, 0, rests.rate, dt);
    turning.angle = clamp(next.value, -rests.limit, rests.limit);
    turning.velocity = next.speed;
    return;
  }
  const drag = rests.drag + calm * 3;
  const loss = -Math.expm1(-drag * dt);
  turning.angle += (turning.velocity * loss) / drag;
  turning.velocity *= 1 - loss;
}
