/** Model each bank as a cumulus tower and a shelf of smaller thermals.
 * Voxelise once, including the light penetrating from the seaward side.
 * The sky can then look through the cloud from a moving viewpoint without
 * having to trace another ray to the sun at every step. */
import { Data3DTexture, LinearFilter, RGFormat, type Vector4 } from "three/webgpu";
import { lerp, smoothstep } from "../scene/math";
import { HORIZON, type Sea } from "./toon-sea-shader";
import type { Rng } from "../scene/rng";

const W = 208,
  H = 80,
  D = 56;
type Billow = readonly [
  x: number,
  y: number,
  z: number,
  width: number,
  height: number,
  depth: number,
];
const TOWER: readonly Billow[] = [
  [102, 12, 30, 79, 6, 12],
  [76, 23, 34, 46, 15, 14],
  [95, 40, 35, 22, 20, 14],
  [86, 54, 36, 16, 13, 10],
  [110, 45, 35, 14, 13, 11],
  [118, 30, 24, 23, 13, 13],
  [97, 27, 16, 16, 13, 10],
  [61, 35, 21, 17, 14, 11],
  [47, 19, 27, 22, 11, 12],
  [34, 17, 33, 23, 7, 8],
  [84, 16, 12, 30, 7, 6],
  [137, 19, 32, 19, 10, 10],
  [128, 14, 14, 22, 7, 7],
  [152, 17, 21, 15, 7, 9],
  [168, 12, 18, 14, 6, 6],
  [181, 10, 20, 10, 3, 4],
  [191, 8, 32, 9, 2, 4],
  [138, 34, 27, 6, 2, 4],
  [158, 23, 22, 11, 7, 8],
  [165, 18, 21, 13, 6, 6],
  [174, 20, 26, 6, 5, 4],
  [109, 36, 17, 9, 8, 8],
  [90, 39, 18, 13, 9, 8],
  [71, 32, 16, 12, 10, 9],
  [80, 23, 12, 12, 8, 6],
  [55, 24, 18, 11, 7, 7],
  [133, 23, 12, 10, 8, 6],
  [143, 16, 10, 9, 6, 5],
  [104, 18, 9, 13, 9, 7],
  [74, 11, 7, 13, 5, 5],
  [91, 12, 6, 12, 6, 4],
  [119, 14, 6, 10, 5, 4],
  [151, 13, 8, 14, 3, 4],
  [67, 20, 7, 14, 7, 4],
];

/** Generate the lobes once. The slider changes how closely they stack
 * without moving the small eddies to new places on each adjustment. */
function grow(lobes: Billow[], rng: Rng, lobe: Billow, order: number) {
  lobes.push(lobe);
  const [x, y, z, a, b, c] = lobe;
  if (order === 0 || b < 1.3) return;
  // Seed the next scale on the rim and in front of its parent, leaving
  // the flat rain base clear. Children intersect and shade one another.
  for (let i = 0; i < order * 4; i++) {
    const angle = rng.range(-0.42, 3.58),
      theta = rng.range(-1.4, 0.6);
    const r = b * rng.range(0.19, 0.48);
    const side = Math.cos(theta);
    grow(
      lobes,
      rng,
      [
        x + Math.cos(angle) * side * a * 0.9,
        y + Math.sin(angle) * side * b * 0.87,
        z + Math.sin(theta) * c * 0.92,
        r * rng.range(0.95, 1.48),
        r,
        r * 0.9,
      ],
      order - 1,
    );
  }
}

function stamp(mass: Uint8Array, lobe: Billow, height: number) {
  const [x, y, z, a, radius, c] = lobe;
  // Keep the low shelf anchored. Small bubbles retain more of their
  // radius than the big rising columns as their centres draw together.
  const roundness = smoothstep(3, 16, y) * lerp(0.86, 0.32, smoothstep(3, 17, radius));
  const b = radius * lerp(1, 1 / height, roundness);
  for (let k = Math.max(1, Math.floor(z - c)); k < Math.min(z + c + 1, D - 1); k++) {
    const zz = ((k - z) / c) ** 2;
    for (let j = Math.max(1, Math.floor(y - b)); j < Math.min(y + b + 1, H - 1); j++) {
      const extent = 1 - zz - ((j - y) / b) ** 2;
      if (extent <= 0) continue;
      let i = Math.max(1, Math.floor(x - a));
      let index = 2 * (i + W * (j + H * k));
      for (; i < Math.min(x + a + 1, W - 1); i++, index += 2) {
        const density = extent - ((i - x) / a) ** 2;
        const opacity = Math.min(255, density * 558);
        if (opacity <= (mass[index] ?? 0)) continue;
        // Scattering inside each lobe. Save the warm shoulder facing
        // the light, even when another tower shades the whole lobe.
        const facing = (0.59 * (i - x)) / a + (0.8 * (j - y)) / b;
        mass[index] = opacity;
        mass[index + 1] = Math.min(255, Math.max(0, (facing + 0.23) * 211));
      }
    }
  }
}

function relight(mass: Uint8Array, lightField: Uint8Array) {
  // Each slice sees the preceding slice through the volume. Interpolate
  // across the four upwind neighbours along the oblique light vector.
  const row = W,
    plane = row * H;
  for (let x = W - 1; x >= 0; x--) {
    for (let z = D - 1; z >= 0; z--) {
      for (let y = H - 1; y >= 0; y--) {
        const i = x + row * y + plane * z;
        if (x === W - 1 || y === H - 1 || z === D - 1) {
          lightField[i] = 255;
          continue;
        }
        const next = i + 1;
        const light =
          ((lightField[next] ?? 0) * 0.58 + (lightField[next + row] ?? 0) * 0.42) * 0.43 +
          ((lightField[next + plane] ?? 0) * 0.58 + (lightField[next + plane + row] ?? 0) * 0.42) *
            0.57;
        lightField[i] = Math.round(light * (1 - (mass[2 * i] ?? 0) * (0.066 / 255)));
        const local = mass[2 * i + 1] ?? 0;
        mass[2 * i + 1] = Math.min(255, local * 0.58 + light * 0.52);
      }
    }
  }
}

/** The two nearby banks, in frame heights from bottom left. A negative
 * width mirrors the tower so both lit shoulders face the sun. */
export function placeBanks(u: Sea) {
  const aspect = u.aspect.value;
  const wide = smoothstep(0.95, 2.75, aspect);
  const drift = Math.sin(u.wind.value * 3.1) * 0.09;
  const centre = u.sun.value.x * aspect + u.tilt.value.x * 0.026;
  const base = HORIZON - 0.01 - u.tilt.value.y * 0.008;
  u.left.value.set(
    centre - lerp(0.498, 1.31, wide) + drift,
    base,
    lerp(1.14, 2.23, wide),
    lerp(0.39, 0.546, wide) * u.clouds.value,
  );
  u.right.value.set(centre + 0.764 + drift * 0.62, base - 0.015, -1.16, 0.291 * u.clouds.value);
}

export function cumulus(rng: Rng) {
  const lobes: Billow[] = [];
  for (const lobe of TOWER) grow(lobes, rng, lobe, 3);
  const mass = new Uint8Array(W * H * D * 2);
  const lightField = new Uint8Array(W * H * D);
  const model = new Data3DTexture(mass, W, H, D);
  model.format = RGFormat;
  model.minFilter = model.magFilter = LinearFilter;
  let height = 0;
  function shape(next: number) {
    if (height === next) return;
    height = next;
    mass.fill(0);
    for (const lobe of lobes) stamp(mass, lobe, height);
    relight(mass, lightField);
    model.needsUpdate = true;
  }

  /** Use the same volume as the sky to decide where the hand can
   * lift stuffing. Skip the translucent fringe and the far horizon. */
  function contains(bank: Vector4, x: number, y: number) {
    const i = Math.floor(((x - bank.x) / bank.z + 0.5) * W);
    const j = Math.floor(((y - bank.y) / bank.w) * H);
    if (i < 0 || j < 0 || i >= W || j >= H) return false;
    for (let k = 0; k < D; k += 2) {
      if ((mass[2 * (i + W * (j + H * k))] ?? 0) > 106) return true;
    }
    return false;
  }
  return { model, shape, contains };
}
