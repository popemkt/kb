import {
  DataTexture,
  MirroredRepeatWrapping,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
} from "three/webgpu";
import type { Rng } from "../scene/rng";
import { TAU, lerp, clamp01 } from "../scene/math";

/** Two independent currents in each sample. Filter the lattice in hardware. */
export function currents(rng: Rng) {
  const bytes = new Uint8Array(256 * 256 * 4);
  for (let i = 0; i < bytes.length; i++) bytes[i] = rng.int(0, 255);
  const noise = new DataTexture(bytes, 256, 256);
  noise.wrapS = noise.wrapT = RepeatWrapping;
  noise.minFilter = noise.magFilter = LinearFilter;
  noise.needsUpdate = true;
  return noise;
}

/** A cloud bank in relief. Each lobe inherits a little of its parent's normal.
 * The highest cap wins. The shader lights that facing and the hollow below it. */
export function billows(rng: Rng) {
  const h = 640,
    w = h * 5,
    m = new Uint8Array(w * h * 4);
  type Lobe = {
    x: number;
    y: number;
    z: number;
    radius: number;
    aspect: number;
    nx: number;
    ny: number;
  };
  function cap({ x, y, z, radius, aspect, nx, ny }: Lobe, level: number) {
    const y0 = Math.max(0, Math.floor((y - radius * aspect) * h)),
      y1 = Math.min(h, (y + radius * aspect) * h);
    const x0 = Math.max(0, Math.floor((x - radius) * h)),
      x1 = Math.min(w, (x + radius) * h);
    for (let j = y0; j < y1; j++) {
      const b = (j / h - y) / (radius * aspect),
        v = 1 - b * b;
      for (let i = x0; i < x1; i++) {
        const a = (i / h - x) / radius,
          d = v - a * a;
        if (d <= 0) continue;
        const k = 4 * (i + j * w),
          top = clamp01(0.37 + 1.47 * (z + radius * Math.sqrt(d))) * 255;
        if (top <= (m[k + 2] ?? 0)) continue;
        m[k] = 128 + 122 * lerp(a, nx, 0.52);
        m[k + 1] = 128 + 122 * lerp(b, ny, 0.52);
        m[k + 2] = top;
        m[k + 3] = 255;
      }
    }
    if (level === 3 || radius < 0.005) return;
    for (let i = 0; i < (level === 0 ? 21 : level === 1 ? 10 : 5); i++) {
      const a = rng.next() * TAU,
        v = rng.next() * 1.22 - 0.22,
        d = Math.sqrt(1 - v * v),
        dx = d * Math.cos(a),
        dy = d * Math.sin(a);
      const q = radius * (0.72 + rng.next() * 0.27);
      cap(
        {
          x: x + dx * q,
          y: y + (dy + 0.16) * q * aspect,
          z: z + v * q,
          radius: radius * (0.24 + 0.29 * rng.next() ** 1.3),
          aspect: lerp(aspect, 1, 0.39),
          nx: lerp(nx, dx, 0.48),
          ny: lerp(ny, dy, 0.48),
        },
        level + 1,
      );
    }
  }
  const mound = (x: number, y: number, radius: number, aspect = 1, z = 0) =>
    cap({ x: x + 2.5, y, z, radius, aspect, nx: 0, ny: -0.72 }, 0);
  for (const [x, y, r, a] of [
    [-2.31, 0.715, 0.168, 0.67],
    [-1.965, 0.714, 0.172, 0.628],
    [-1.734, 0.63, 0.133, 0.746],
    [-1.521, 0.67, 0.146, 0.66],
    [-1.24, 0.7, 0.11, 1],
    [-1.09, 0.758, 0.085, 1.1],
    [0.96, 0.698, 0.103, 1],
    [1.12, 0.57, 0.165, 1],
    [1.26, 0.426, 0.121, 1.23],
    [1.37, 0.5, 0.117, 1],
    [1.56, 0.375, 0.16, 1.12],
    [1.79, 0.557, 0.16, 1.14],
    [1.99, 0.54, 0.155, 1],
    [2.16, 0.44, 0.136, 1.19],
    [2.31, 0.56, 0.18, 1.4],
  ] as const)
    mound(x, y, r, a);
  for (let i = 0; i < 65; i++)
    mound(
      rng.range(-2.5, 2.5),
      rng.range(0.704, 0.798),
      rng.range(0.043, 0.127),
      rng.range(0.44, 1.03),
      -0.105,
    );
  // Overlapping lobes give the tallest cumulus a broad crown.
  mound(-1.82, 0.636, 0.133, 0.876, 0.086);
  mound(-1.839, 0.562, 0.084, 0.764, 0.143);
  mound(-1.742, 0.573, 0.088, 0.894, 0.143);
  mound(-1.914, 0.599, 0.085, 0.763, 0.141);
  const bank = new DataTexture(m, w, h);
  bank.wrapS = MirroredRepeatWrapping;
  bank.generateMipmaps = true;
  bank.magFilter = LinearFilter;
  bank.minFilter = LinearMipmapLinearFilter;
  bank.needsUpdate = true;
  return bank;
}
