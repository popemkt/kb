import { Fn, clamp, cos, dot, float, max, sin, smoothstep, vec2, vec3 } from "three/tsl";
import { HORIZON, type F, type V3, type Sea } from "./toon-sea-shader";

// Horizontal and depth wavenumbers, amplitude, angular frequency, phase.
// The shorter trains break up the long swells.
const TRAINS = [
  [0.74, 1.57, 0.123, 0.84, 0],
  [-0.99, 1.95, 0.076, 1.11, 1.7],
  [1.74, 2.71, 0.036, 1.34, 4.1],
  [-2.26, 4.13, 0.018, 1.71, 2.43],
  [3.48, 6.17, 0.009, 2.04, 1.12],
  [-3.97, 8.28, 0.005, 2.51, 3.2],
] as const;
export const FOCAL = 1.14;

/** Projected depth is the distance below the horizon on a flat sea. */
export function seaPoint(u: Sea, x: F, depth: F) {
  const distance = float(FOCAL).div(max(0.017, depth)).toVar();
  return vec2(
    x.mul(distance).div(FOCAL).add(u.tilt.x.mul(0.076)),
    distance.add(u.tilt.y.mul(0.047)),
  ).toVar();
}

export function surface(u: Sea, x: F, depth: F) {
  return Fn(() => {
    const point = seaPoint(u, x, depth);
    const swell = vec3(0).toVar();
    for (const [kx, kz, amplitude, omega, phase] of TRAINS) {
      const k = vec2(kx, kz);
      const angle = dot(point, k).add(u.time.mul(omega)).add(phase).toVar();
      const wave = sin(angle).toVar();
      const resolved = smoothstep(0.018 * kz ** 0.5, 0.109 * kz ** 0.5, depth);
      const h = wave.add(wave.mul(wave).sub(0.5).mul(0.17));
      const slope = k.mul(cos(angle).mul(wave.mul(0.34).add(1)));
      swell.addAssign(vec3(h, slope).mul(resolved.mul(amplitude)));
    }
    return swell.mul(u.swell.mul(u.calm.mul(-0.46).add(1)));
  })();
}

/** Sea height in screen coordinates, shared with the brush projection. */
export function project(depth: F, elevation: F) {
  return float(HORIZON).sub(depth.mul(elevation.min(0.46).oneMinus()));
}

/** Dot the unnormalised surface normal into the view ray. This goes
 * through zero along the silhouette. It controls both the reflected light
 * and the local magnification of disturbances in projected depth. */
export function incidence(x: F, belowHorizon: F, field: V3) {
  return belowHorizon.add(x.mul(field.y)).div(FOCAL).add(field.z);
}

/** Enough water behind the lowest visible trough to let a wake leave the frame. */
export const WAKE_DEPTH = 0.884;
export const FORESHORTENING = 2.55;

/** Screen distance per metre is proportional to projected depth. At the
 * closest swell we already use the wave solver's full stable speed. Keep
 * a footprint of at least one texel until the horizon mist takes over. */
export function wakeScale(depth: F) {
  return clamp(depth.div(0.29), 0.21, 1).toVar();
}
