/**
 * Glass surfaces in a HEAD_HEIGHT unit frame, y down and z towards the eye.
 * The origin is the centre of the head. A corner has
 * one trajectory and one light value however many planes or rims meet it.
 */
import { Vector3 } from "three/webgpu";
import { GEOMETRY_SHARDS_KNOB } from "@kb/backdrops";
import {
  cascade,
  distant,
  spindle,
  shardLevel,
  waistScale,
  tumbling,
  type Attitude,
  type Motion,
  type Suspension,
} from "./motion";
import { TAU, clamp01 } from "../scene/math";
import type { Rng } from "../scene/rng";
import type { Variation } from "../scene/seed";
import type { Anchor } from "../gpu/framing";
import { HEAD_HEIGHT } from "../gpu/head";

interface Corner {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly heat: number;
}

interface Joint extends Corner {
  readonly phase: number;
  readonly neighbours: Set<Joint>;
  readonly pose: { x: number; y: number; z: number; heat: number };
  hops: number;
}

interface Strip {
  readonly a: Corner;
  readonly b: Corner;
  readonly c?: Corner;
  readonly d?: Corner;
  readonly light: number;
  readonly phase: number;
  cut: number;
}

export interface Sheet {
  readonly faces: readonly Strip[];
  readonly rims: readonly Strip[];
  readonly source: Corner;
  readonly depth: number;
  readonly lastHop: number;
  readonly pose: (motion: Motion) => void;
}

/** Distance in creases from a light, shared by every facet at a junction. */
function propagate(source: Joint, start: number) {
  const queue = [source];
  source.hops = start;
  for (const joint of queue) {
    for (const next of joint.neighbours) {
      if (next.hops !== Infinity) continue;
      next.hops = joint.hops + 1;
      queue.push(next);
    }
  }
}

const sideLength = (p: Joint, q: Joint) => Math.hypot(p.x - q.x, p.y - q.y);

function sheet(rng: Rng, depth: number, attitude: Attitude) {
  const joints: Joint[] = [];
  const faces: Strip[] = [];
  const rims: Strip[] = [];
  const point = (x: number, y: number, z: number, heat = 0): Joint => {
    const joint: Joint = {
      x,
      y,
      z,
      heat,
      phase: rng.range(0, TAU),
      neighbours: new Set(),
      pose: { x, y, z, heat },
      hops: Infinity,
    };
    joints.push(joint);
    return joint;
  };
  function connect(a: Joint, b: Joint) {
    if (a.neighbours.has(b)) return;
    a.neighbours.add(b);
    b.neighbours.add(a);
    rims.push({
      a: a.pose,
      b: b.pose,
      cut: 0,
      light: rng.range(0.35, 1),
      phase: rng.range(0, TAU),
    });
  }
  function fold(a: Joint, b: Joint, c: Joint, light: number, d?: Joint) {
    connect(a, b);
    connect(b, c);
    if (d) {
      connect(c, d);
      connect(d, a);
    } else connect(c, a);
    // Orient the bounding strip along the longest side. A nearly
    // edge-on fold still has a well-conditioned basis.
    const ab = sideLength(a, b),
      bc = sideLength(b, c),
      ca = sideLength(c, a);
    const [u, v, w] = d || (ab >= bc && ab >= ca) ? [a, b, c] : bc >= ca ? [b, c, a] : [c, a, b];
    const phase = rng.range(0, TAU);

    faces.push({
      a: u.pose,
      b: v.pose,
      c: w.pose,
      ...(d ? { d: d.pose } : {}),
      light: light * (1 + 0.13 * Math.cos(phase)),
      cut: 0,
      phase,
    });
  }
  function suspend(source: Joint) {
    const phase = rng.range(0, TAU);
    const local = new Vector3();
    const pose = (motion: Motion) => {
      const t = motion.time * (0.186 + depth * 0.07) + phase;
      const { rotation, dx, dy, radius, height, thickness, bend } = attitude(motion, t);
      for (const j of joints) {
        local
          .set(j.x * radius, j.y * height, (j.z + bend * Math.sin(t * 1.37 + j.phase)) * thickness)
          .applyQuaternion(rotation);
        j.pose.x = dx + local.x;
        j.pose.y = dy + local.y;
        j.pose.z = local.z;
        j.pose.heat =
          j.heat * (0.91 + 0.09 * Math.cos(t * 1.83 + j.phase)) + (motion.wave[j.hops] ?? 0) * 1.85;
      }
    };
    const lastHop = joints.reduce(
      (last, j) => (Number.isFinite(j.hops) ? Math.max(last, j.hops) : last),
      0,
    );
    return { faces, rims, depth, lastHop, pose, source: source.pose };
  }
  return { point, fold, suspend };
}

function broken(rng: Rng, depth: number, origin: number) {
  const { point, fold, suspend } = sheet(rng, depth, distant(depth, origin));
  const chip = (x: number, y: number, z: number, heat = 0) =>
    point(x + rng.range(-5, 5), y + rng.range(-4, 4), z + rng.range(-7, 7), heat);
  return { point: chip, fold, suspend };
}

// Counterclockwise from outside. Sort transmitted planes before the
// near cuts each frame, even when an edge passes across the silhouette.
function prism(vary: Variation) {
  const { point, fold, suspend } = sheet(vary.stream("prism"), 0.81, spindle(vary));
  const radius = vary.range("waist", 70, 80);
  const top = point(0, -148, 0, 0.175),
    foot = point(0, 148, 0, 0.14);
  const back = point(0, 0, -radius),
    left = point(-radius, 0, 0),
    right = point(radius, 0, 0),
    front = point(0, 0, radius);
  const waist = [back, left, right, front];
  fold(top, left, back, 0.54);
  fold(top, back, right, 1.09);
  fold(foot, back, left, 0.86);
  fold(foot, right, back, 0.32);
  fold(top, front, left, 1.28);
  fold(top, right, front, 0.46);
  fold(foot, left, front, 0.205);
  fold(foot, front, right, 0.94);
  propagate(front, 0);
  const body = suspend(front);
  const source = { x: 0, y: 0, z: 0, heat: 0, inner: 0 };
  const pose = (m: Motion) => {
    body.pose(m);
    const r = radius * waistScale(m.look.cut);
    let weight = 0;
    source.x = 0;
    source.y = 0;
    source.z = 0;
    source.heat = 0;
    for (const j of waist) {
      const p = j.pose;
      const z = p.z / r;
      const near = Math.max(0, z) ** 6;
      const heat = 0.18 + 0.16 * z + 0.85 * Math.sqrt(near);
      p.heat = heat + 1.85 * (near * (m.wave[0] ?? 0) + (1 - near) * (m.wave[2] ?? 0));
      weight += near;
      source.x += near * p.x;
      source.y += near * p.y;
      source.z += near * p.z;
      source.heat += near * p.heat;
    }
    source.x /= weight;
    source.y /= weight;
    source.z /= weight;
    source.heat /= weight;
    source.inner = clamp01(1.33 - 2.1 * weight);
    for (const f of body.faces) {
      const { a, b, c } = f;
      if (c) f.cut = (b.x - a.x) * (c.y - a.y) > (b.y - a.y) * (c.x - a.x) ? 1 : -1;
    }
    body.faces.sort((a, b) => a.cut - b.cut);
    const isTip = (p: Corner) => p === top.pose || p === foot.pose;

    for (const edge of body.rims) {
      const { a, b } = edge;
      const belt = !isTip(a) && !isTip(b);
      const z = (belt ? (a.z + b.z) * 0.5 : isTip(a) ? b.z : a.z) / r;
      edge.cut = belt
        ? 2 * clamp01(3 * z + 0.5) - 1
        : 2 * clamp01(2 * z + 1) - 1 + clamp01((z - 0.5) * 2.3);
    }
  };
  return { ...body, pose, source };
}

function shard(rng: Rng, body: Suspension, hop: number) {
  const { point, fold, suspend } = sheet(rng, body.depth, tumbling(body));
  const at = (x: number, y: number, z: number, heat: number) =>
    point(x * body.span, y * body.span, z, heat);
  const pin = at(-0.21, 0, 18, 0.51);
  const low = at(-0.48, 0.21, -19, 0.08);
  const high = at(-0.34, -0.21, -8, 0.1);
  const edge = at(0.16, -0.14, -24, 0.02);
  const tip = at(0.58, 0.056, 4, 0.13);
  fold(low, pin, high, 0.67);
  fold(high, pin, edge, 0.25);
  fold(edge, pin, tip, 0.99);
  fold(low, pin, tip, 0.38);
  propagate(pin, hop);
  return suspend(pin);
}

function splinter(rng: Rng, body: Suspension, hop: number) {
  const { point, fold, suspend } = sheet(rng, body.depth, tumbling(body));
  const w = body.span;
  const h = w * rng.range(0.12, 0.57);
  const pin = point(-0.49 * w, 0, 0, rng.range(0.14, 0.34));
  const tip = point(0.51 * w, 0.1 * h, 0, 0.035);
  const lip = point(w * rng.range(-0.38, 0.18), h * 0.59, 0, 0.07);
  const corner = rng.chance(0.44)
    ? point(w * rng.range(-0.38, 0.22), -h * 0.41, 0, 0.08)
    : undefined;
  fold(pin, lip, tip, rng.range(0.44, 1.1), corner);
  propagate(pin, hop);
  return suspend(pin);
}

/** Long glass receding into the smoke, across the width of the region. */
function distantFold(rng: Rng, origin: number) {
  const { point, fold, suspend } = broken(rng, 0.17, origin);
  const pin = point(rng.range(-95, 95), rng.range(-121, 42), 0, rng.range(0.03, 0.19));
  const high = point(rng.range(-244, -120), rng.range(-352, -237), 35);
  const left = point(-335, rng.range(-99, 72), -27);
  const right = point(332, rng.range(-121, 53), 22);
  const ridge = point(rng.range(124, 203), rng.range(-368, -162), -51);
  const base = point(rng.range(-70, 80), rng.range(83, 181), -16);
  fold(high, pin, left, 0.57);
  fold(high, ridge, pin, 0.08);
  fold(ridge, pin, right, 0.78);
  fold(pin, right, base, 0.29);
  fold(base, left, pin, 0.12);
  return suspend(pin);
}

/** Long returns entering from beyond the field of view. */
function canopy(rng: Rng, x: number, scale: number) {
  const { point, fold, suspend } = broken(rng, 0.42, x);
  const across = (offset: number) => offset * scale;
  const foot = point(across(-43), -92, 21, 0.02);
  const elbow = point(across(24), -129, 0, 0.19);
  const high = point(across(201), -250, -34);
  const outer = point(across(480), rng.range(-76, 38), -52);
  const top = point(across(-145), -278, -12);
  fold(foot, elbow, top, 0.72);
  fold(top, elbow, high, 1.07);
  fold(elbow, outer, high, 1.15);
  fold(foot, elbow, outer, 0.34);
  return suspend(elbow);
}

const STRIDE = 515;
export function fieldRadius(span: number) {
  return Math.ceil((span + 397) / STRIDE);
}

export function layoutField(vary: Variation, count: number) {
  return Array.from({ length: 2 * count + 1 }, (_, i) => {
    const at = i - count;
    return distantFold(vary.stream("field." + at), at * STRIDE + 46);
  }).concat([canopy(vary.stream("right"), 142, 1.32), canopy(vary.stream("left"), -321, -1.34)]);
}

// Reserve space around the axis and maximise separation in both a
// compact and a wide head. The next chip cannot move any earlier chip.
const backgroundCount = (count: number) => Math.floor(count / 2);

function scatter(vary: Variation) {
  const supports: Suspension[] = [];
  const side = vary.sign("near side");
  const lift = vary.sign("upper");
  const primary = vary.sign("primary");
  const mid = (sign: number, span: number, seed: string) => {
    const offset = vary.range(seed + " offset", 130 + span * 0.6, sign < 0 ? 254 : 306);
    const tilt = sign < 0 ? 0.39 : 1.43;
    return {
      span,
      depth: vary.range(seed + " depth", 0.64, 0.89),
      x: (half: number) => sign * Math.min(offset, Math.max(176, half - 38)),
      y: lift * sign * vary.range(seed + " level", 65, 109),
      roll: vary.range(seed + " bearing", -tilt, tilt) + (sign === 1 ? Math.PI : 0),
    };
  };
  const near = (sign: number, span: number, depth: number) => {
    const offset = vary.range("margin" + sign, sign < 0 ? 368 + 0.56 * span : 365, 505);
    return {
      span,
      depth,
      x: (half: number) => sign * Math.min(offset, half + 0.13 * span),
      y: -lift * sign * vary.range("height" + sign, 44, 102),
      roll: vary.range("slope" + sign, -0.58, 0.58) + (sign === 1 ? Math.PI : 0),
    };
  };
  const anchors = [
    mid(primary, vary.range("first", 93, 139), "first"),
    mid(-primary, vary.range("second", 60, 97), "second"),
    near(side, vary.range("near", 165, 218), 1.37),
    near(-side, vary.range("other", 111, 175), 1.13),
  ];
  const limit = GEOMETRY_SHARDS_KNOB.max;
  const pieces = Array.from({ length: limit + backgroundCount(limit) }, (_, i) => {
    const rng = vary.stream("scatter." + i);
    const attitude = {
      yaw: rng.range(-0.48, 0.48),
      pitch: rng.range(-0.42, 0.42),
      inertia: rng.range(0.78, 1.26),
    };
    const anchor = anchors[i];
    if (anchor) {
      const body = { ...attitude, ...anchor };
      supports.push(body);
      return shard(rng, body, i < 2 ? 2 : 4);
    }
    const far = i >= limit;
    const size = rng.next() ** 1.8;
    const depth = far ? rng.range(0.32, 0.38) : 0.48 + size * 0.34 + rng.range(0, 0.18);
    const span = far ? rng.range(32, 79) : 13 + size * (i < GEOMETRY_SHARDS_KNOB.default ? 87 : 60);
    const body = { ...attitude, depth, span, ...opening(rng, supports, span) };
    supports.push(body);
    return splinter(rng, body, far ? 6 : rng.int(2, 5));
  });
  return (count: number) =>
    pieces.slice(0, count).concat(pieces.slice(limit, limit + backgroundCount(count)));
}

function opening(rng: Rng, occupied: Suspension[], span: number) {
  const origin = 122 + span * 0.57;
  const roll = rng.range(0, TAU);
  let best = -1,
    x: Suspension["x"] = () => origin,
    y = 0;
  for (let i = 0; i < 18; i++) {
    const side = rng.chance(0.5) ? 1 : -1;
    const u = rng.next();
    const across = (h: number) => side * (origin + u * Math.max(44, h - origin - 12));
    const down = rng.range(-133, 117);
    let score = Infinity;
    for (const other of occupied) {
      for (const h of [248, 530, 1040]) {
        const x1 = across(h);
        const x2 = other.x(h);
        const gap = Math.hypot(
          x1 - x2,
          shardLevel(x1, down, span) - shardLevel(x2, other.y, other.span),
        );
        const scale = (span + other.span) * 0.5 + 15;
        score = Math.min(score, (gap / scale) * (h < 300 ? 1.6 : 1));
      }
    }
    if (side < 0) score *= 1.18;
    if (score > best) {
      x = across;
      y = down;
      best = score;
    }
  }
  return { x, y, roll };
}

export function layoutWeb(vary: Variation) {
  const piece = prism(vary);
  const shards = scatter(vary);
  const all = shards(GEOMETRY_SHARDS_KNOB.max);
  const active = (count: number) => [piece, ...shards(count)].toSorted((a, b) => a.depth - b.depth);
  return {
    piece,
    active,
    cascade: cascade(Math.max(...all.map((s) => s.lastHop))),
    key: piece.source,
    fill: all[0]?.source ?? piece.source,
  };
}

export const GLASS_PANEL = { x: 0, y: 0.5, scale: 0.78, presence: 0.95 };
export const GLASS_WIDE = { x: 0, y: 0.5, scale: 1, presence: 1 };

export function placeGlass(anchor: Anchor, aspect: number, vary: Variation): Anchor {
  return {
    x: 0,
    y: 0,
    scale: Math.min(anchor.scale * vary.range("size", 0.97, 1.018), (aspect * HEAD_HEIGHT) / 450),
  };
}
