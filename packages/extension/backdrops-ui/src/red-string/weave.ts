import { BufferAttribute, BufferGeometry, Mesh, Vector3 } from "three/webgpu";
import { material, type Light } from "./dye";
import { fitPoint } from "./rig";
import { depthAt, poseLoom } from "./loom";
import {
  brush,
  wave,
  waveAge,
  type Air,
  type Cord,
  type Pattern,
  type Settings,
  type Thread,
  type Sample,
} from "./silk";

/** Cross section through a ply. In parallel projection only the front
 * hemisphere contributes to depth. Finer fibres use analytical coverage. */
const ROUND = [-1, -0.72, 0, 0.72, 1].map((x) => ({ x, z: Math.sqrt(1 - x * x) }));
const FLAT = [
  { x: -1, z: 0 },
  { x: 1, z: 0 },
];

function surface(threads: Thread[], stride: number) {
  const geometry = new BufferGeometry();
  const rows = threads.reduce((n, t) => n + t.samples.length, 0);
  const count = rows * stride;
  const indices = new BufferAttribute(
    new Uint32Array((rows - threads.length) * (stride - 1) * 6),
    1,
  );
  geometry.setIndex(indices);

  // When over budget keep the same shape, tips, plies and lighting, but
  // sample less often along each curve. No new mesh or motion reset.
  function detail(visible: Thread[], quality: number) {
    let row = 0,
      cursor = 0;
    for (const { samples } of visible) {
      const last = samples.length - 1;
      const spans = Math.ceil(last * quality);
      let from = row;
      for (let i = 1; i <= spans; i++) {
        const to = row + Math.round((i * last) / spans) * stride;
        for (let j = 0; j < stride - 1; j++) {
          indices.setXYZ(cursor, from + j, from + j + 1, to + j);
          indices.setXYZ(cursor + 3, to + j, from + j + 1, to + j + 1);
          cursor += 6;
        }
        from = to;
      }
      row += samples.length * stride;
    }
    indices.needsUpdate = true;
    geometry.setDrawRange(0, cursor);
  }
  function buffer(name: string, size: number) {
    // WebGPU re-uploads DynamicDrawUsage even at an unchanged version.
    // Mark only the attributes we actually edit with needsUpdate.
    const attr = new BufferAttribute(new Float32Array(count * size), size);
    geometry.setAttribute(name, attr);
    return attr;
  }
  return {
    geometry,
    detail,
    buffer,
    position: buffer("position", 3),
    yarn: buffer("yarn", 4),
    dye: buffer("dye", 4),
  };
}

/** The same pulse moves the string and then spreads out on the surface. */
function impact(thread: Thread, a: Air, look: Settings) {
  const {
    contact,
    cord: { pool },
  } = thread;
  if (!contact || !pool) return;
  for (const strike of thread.strikes) {
    const age = waveAge(strike, contact, a, look);
    const arrival = a.now - age;
    if (age < 0 || arrival - pool.at < 0.72) continue;
    pool.at = arrival;
    pool.strength = Math.abs(strike.strength);
  }
}

// Limit aggregate ripple energy where several reflections overlap.
// Pools closer than a wake diameter share the local energy budget.
function rippleEnergy(visible: Thread[], sx: number) {
  const gain = new Map<Thread, number>();
  for (const t of visible) {
    const x = t.cord.pool?.x ?? 0;
    let density = 0;
    for (const other of visible)
      density += Math.max(0, 1 - (Math.abs(x - (other.cord.pool?.x ?? 0)) * sx) / 60);
    gain.set(t, 1 / density);
  }
  return gain;
}

/** Rest-space attributes are written only on a layout or quality
 * change. A single palette of joint transforms drives every finish. */
function bindingAttributes({ position, buffer }: ReturnType<typeof surface>) {
  const along = buffer("along", 3);
  const joint = buffer("joint", 1);
  const relief = buffer("relief", 1);
  const point = new Vector3(),
    previous = new Vector3(),
    following = new Vector3();
  return {
    at(samples: Sample[], i: number, fit: Pattern, eye: Cord["eye"]) {
      const s = samples[i];
      if (!s) return Infinity;
      const { x, y, z } = s.origin;
      const prev = samples[i - 1]?.origin ?? s.origin;
      const next = samples[i + 1]?.origin ?? s.origin;
      fitPoint(point, x, y, z, fit);
      // A blur wider than the inside radius would fold the strip
      // through itself. Fan the inner edge into the eye instead.
      if (eye) {
        fitPoint(previous, ...eye, fit).sub(point);
        following.set(previous.y, -previous.x, 0);
        return Math.hypot(previous.x, previous.y) * fit.sx;
      }
      fitPoint(previous, prev.x, prev.y, prev.z, fit);
      fitPoint(following, next.x, next.y, next.z, fit).sub(previous);
      return Infinity;
    },
    put(v: number, cord: Cord, s: Sample, height: number) {
      position.setXYZ(v, point.x, point.y, point.z);
      along.setXYZ(v, following.x, following.y, following.z);
      const n = cord.links ?? 1;
      const station = Math.max(0, Math.min(n - 1, s.t * n - 0.5));
      joint.setX(v, (cord.joint ?? 0) + station);
      relief.setX(v, height);
    },
    commit() {
      along.needsUpdate = true;
      joint.needsUpdate = true;
      relief.needsUpdate = true;
    },
  };
}
function threadInView({ cord, samples }: Thread, u: Light, sx: number) {
  if (cord.layer === "plait" || cord.layer === "floss") return true;
  const reach = u.size.value.x / 2 + cord.radius + (cord.blur ?? 0) * 3 + 98;
  return samples.some((s) => Math.abs(s.origin.x * sx + u.hook.value.x) < reach);
}
function grain(cord: Cord, s: Sample, length: number) {
  return cord.layer === "mist" ? length : cord.layer === "plait" ? s.across : s.phase;
}
function distance(cord: Cord, s: Sample, length: number) {
  if (cord.drop !== undefined) {
    const { finish } = cord.drop;
    const offset = finish === "bead" ? 0 : finish === "knot" ? 0.7 : 24;
    return s.distance - length - offset;
  }
  return cord.layer === "mirror" && cord.pool ? cord.pool.y : s.distance;
}
function flight(cord: Cord, s: Sample) {
  return cord.flight
    ? cord.flight[0] + s.t * (cord.flight[1] - cord.flight[0])
    : (s.origin.y + 10) / 325;
}
/** One indexed mesh per finish, irrespective of the number of cords.
 * Twist, occlusion, write arrival and cross section stay in material
 * coordinates. Only the silhouette and its normal change every frame. */
export function batch(layer: Cord["layer"], threads: Thread[], u: Light) {
  const section = layer === "plait" ? ROUND : FLAT;
  const buffers = surface(threads, section.length);
  const { geometry, detail, position, yarn, dye } = buffers;
  const mesh = new Mesh(geometry, material(layer, u));
  mesh.frustumCulled = false;
  const needle = layer === "filament";

  const pos = position.array,
    yarnData = yarn.array,
    info = dye.array;
  const stride = section.length;
  const held = u.matrices.length ? bindingAttributes(buffers) : undefined;
  let visible = threads;
  const mirror = layer === "mirror";
  let gain: Map<Thread, number> | undefined;
  function cut(look: Settings, fit: Pattern, quality: number) {
    const { pixel, sx, sy } = fit;
    // Leave room for a gust and the footprint of the lens. At narrow
    // widths most of the far pendants and pools stay out of shot.
    visible = threads.filter((t) => threadInView(t, u, sx));
    detail(visible, quality);
    if (mirror) gain = rippleEnergy(visible, sx);
    let v = 0;
    for (const { cord, samples, length } of visible) {
      const blur = (cord.blur ?? 0) * (needle ? 1 : look.focus);
      const sigma = needle || layer === "floss" ? Math.max(blur, pixel * 0.75) : blur;
      for (const [i, s] of samples.entries()) {
        const inside = held?.at(samples, i, fit, cord.eye);
        const r = s.radius * (needle ? look.gauge : sy);
        const w = r + sigma * 1.6;
        const delay = flight(cord, s);
        const phase = grain(cord, s, length);
        const along = distance(cord, s, length);
        for (const side of section) {
          yarn.setXYZW(v, Math.min(w * side.x, inside ?? Infinity), r, sigma, along);
          dye.setXYZW(v, layer === "plait" ? s.bias : 0.93, (cord.light ?? 1) * s.ao, phase, delay);
          held?.put(v, cord, s, s.radius * side.z);
          if (mirror)
            position.setXYZ(
              v,
              s.origin.x * sx + u.hook.value.x - w * side.x,
              180 - s.origin.y * sy,
              s.origin.z,
            );
          v++;
        }
      }
    }
    yarn.needsUpdate = true;
    dye.needsUpdate = true;
    held?.commit();
    if (mirror || held) position.needsUpdate = true;
  }

  // Move the reflection and local impact together with their shared water contact.
  function reflect(a: Air, _look: Settings, fit: Pattern) {
    let v = 0;
    for (const thread of visible) {
      const { cord, samples } = thread;
      const end = v + samples.length * stride;
      const age = cord.pool ? Math.min(3, a.now - cord.pool.at) : 3;
      const strength = Math.min(1, cord.pool?.strength ?? 0) * (gain?.get(thread) ?? 1);
      for (; v < end; v++) {
        if (cord.pool)
          pos[v * 3] =
            (cord.pool.x + a.camera * depthAt(cord.pool.y)) * fit.sx +
            u.hook.value.x -
            (yarnData[v * 4] ?? 0);
        info[v * 4] = age;
        info[v * 4 + 3] = strength;
      }
    }
    dye.needsUpdate = true;
    position.needsUpdate = true;
  }

  function draw(a: Air, look: Settings, pattern: Pattern) {
    const { sx, sy } = pattern;
    let v = 0;
    for (const thread of visible) {
      const { samples } = thread;
      brush(thread, a, look);
      const amplitude = wave(thread, a, look);
      for (const s of samples) poseLoom(thread, s, a, amplitude);
      impact(thread, a, look);
      for (let i = 0; i < samples.length; i++) {
        const s = samples[i];
        if (!s) continue;
        const prev = samples[i - 1]?.p ?? s.p;
        const next = samples[i + 1]?.p ?? s.p;
        const dx = (next.x - prev.x) * sx;
        const dy = (next.y - prev.y) * sy;
        const inv = 1 / Math.max(0.0001, Math.sqrt(dx * dx + dy * dy));
        const nx = -dy * inv,
          ny = dx * inv;
        const x = s.p.x * sx + u.hook.value.x;
        const y = 180 - s.p.y * sy - u.hook.value.y;

        const end = v + stride;
        for (; v < end; v++) {
          const offset = yarnData[4 * v] ?? 0;
          pos[v * 3] = x + nx * offset;
          pos[v * 3 + 1] = y - ny * offset;
          pos[v * 3 + 2] = s.p.z;
        }
      }
    }
    position.needsUpdate = true;
  }
  return { draw: held ? undefined : mirror ? reflect : draw, cut, mesh };
}
