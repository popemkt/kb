/** Shared camera and exposure for the two halves of the seascape.
 * Colours up to the final lens are display values, including the lit
 * bank. Only the highlights above paper white feed the stage bloom. */
import {
  Fn,
  If,
  abs,
  clamp,
  dot,
  exp,
  length,
  max,
  min,
  mix,
  screenUV,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from "three/tsl";
import { Vector2, Vector4 } from "three/webgpu";
import { linearFromSrgb, type PictureSampler, type TslNode } from "@kb/scene-gpu";
import type { Grounds } from "../gpu/gpu-scene";
import { toonSeaTuning } from "./toon-sea-tuning";

export type F = TslNode<"float">;
export type V2 = TslNode<"vec2">;
export type V3 = TslNode<"vec3">;

export const HORIZON = 0.61;
export function toonSeaUniforms() {
  const base = toonSeaTuning({});
  return {
    time: uniform(0),
    dark: uniform(1),
    aspect: uniform(3),
    sun: uniform(new Vector2(0.7, 0.83)),
    tilt: uniform(new Vector2()),
    catchLight: uniform(0),
    moon: uniform(new Vector2()),
    radiance: uniform(1),
    contact: uniform(3),
    contactGain: uniform(0),
    calm: uniform(0),
    stir: uniform(0),
    hand: uniform(new Vector4()),
    pressure: uniform(0),
    wind: uniform(0),
    left: uniform(new Vector4()),
    right: uniform(new Vector4()),
    swell: uniform(base.swell),
    clouds: uniform(base.clouds),
    brush: uniform(base.brush),
    plankton: uniform(base.plankton),
    sparks: uniform(base.sparks),
    foam: uniform(base.foam),
    flare: uniform(base.flare),
    glitter: uniform(base.glitter),
    agitation: uniform(0),
  };
}
export type Sea = ReturnType<typeof toonSeaUniforms>;
export const screen = () => vec2(screenUV.x, screenUV.y.oneMinus()).toVar();
export const fromLight = (u: Sea, at: V2) => at.sub(u.sun).mul(vec2(u.aspect, 1));
export const gaussian = (x: F) => exp(x.mul(x).negate());
export const source = (u: Sea) => mix(vec3(1, 0.82, 0.51), vec3(0.67, 0.81, 1), u.dark);

/** Ghosts sit along the lens axis through the source. The aperture is a
 * rounded hexagon, with colour separation only near its outer edge. */
function flareAt(u: Sea, at: V2) {
  const ray = fromLight(u, at).toVar();
  const ghosts = vec3(0).toVar();
  const gain = u.catchLight.mul(0.73).add(u.stir.mul(0.25)).add(u.contactGain.mul(0.82));
  If(gain.greaterThan(0.001), () => {
    const axis = vec2(-0.57, -0.34).mul(min(u.aspect, 1.9).mul(0.52)).add(u.tilt.mul(0.13)).toVar();
    const ghost = (along: number, radius: number) => {
      const p = abs(ray.sub(axis.mul(along)))
        .div(radius)
        .toVar();
      return mix(length(p), max(p.y, dot(p, vec2(0.866, 0.5))), 0.56).toVar();
    };
    const ring = ghost(1.12, 0.109);
    const iris = ghost(0.93, 0.043);
    const bead = ghost(0.44, 0.021);
    const glow = vec3(0.26, 0.86, 1)
      .mul(
        gaussian(ring.sub(0.93).mul(5.8))
          .mul(0.29)
          .add(gaussian(ring.mul(0.98)).mul(0.28)),
      )
      .add(vec3(1, 0.45, 0.26).mul(gaussian(ring.sub(1.06).mul(8)).mul(0.125)))
      .add(vec3(0.28, 0.8, 1).mul(smoothstep(1.13, 0.62, iris).mul(0.63)))
      .add(vec3(1, 0.7, 0.44).mul(smoothstep(1.33, 0.6, bead)));
    ghosts.assign(glow.mul(gain));
  });
  const streak = exp(abs(ray.y).mul(-200).sub(abs(ray.x).mul(5.5)));
  return ghosts
    .add(source(u).mul(streak).mul(2.3))
    .mul(u.flare)
    .mul(u.radiance)
    .mul(mix(0.17, 0.074, u.dark))
    .mul(u.catchLight.mul(1.75).add(u.stir.mul(0.52)).add(1))
    .mul(u.calm.mul(-0.85).add(1));
}

export function expose(u: Sea, at: V2, rgb: V3, { paint }: Grounds): V3 {
  const col = linearFromSrgb(clamp(rgb.add(flareAt(u, at)), 0, 1.65)).toVar();
  const paper = paint(min(col, vec3(1))).add(max(col.sub(1), vec3(0)));
  return mix(paper, col, u.dark);
}

export function skyFrame(u: Sea, sky: PictureSampler, grounds: Grounds) {
  return Fn(() => {
    const at = screen();
    const air = sky(vec2(at.x, max(0, at.y.sub(HORIZON).div(1 - HORIZON)))).rgb;
    // Only the open sky needs the lens here. The sea has its own
    // exposure and fills every sample below the horizon.
    const shown = vec3(0).toVar();
    If(at.y.greaterThan(HORIZON - 0.01), () => {
      shown.assign(expose(u, at, air, grounds));
    });
    return shown;
  })();
}
