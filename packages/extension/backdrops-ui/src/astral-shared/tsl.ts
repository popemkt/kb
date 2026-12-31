/** The shading arithmetic both Astral skies share. */
import { clamp, dot, float, length, screenSize, screenUV, vec2 } from "three/tsl";
import type { TslNode } from "@kb/scene-gpu";

export type F = TslNode<"float">;
export type V2 = TslNode<"vec2">;
export type V3 = TslNode<"vec3">;
export type V4 = TslNode<"vec4">;

/** A colour, linear. */
export type Rgb = readonly [number, number, number];

/** Where a pixel lies in the frame (frame units: height 1, centre 0, y up). */
export const frameAt = (): V2 =>
  vec2(screenUV.x.sub(0.5).mul(screenSize.x.div(screenSize.y)), float(0.5).sub(screenUV.y));

/** How far `p` lies from the segment `a`–`b`. */
export function fromSegment(p: V2, a: V2, b: V2): F {
  const ab = b.sub(a);
  const t = clamp(dot(p.sub(a), ab).div(dot(ab, ab).max(1e-6)), 0, 1);
  return length(p.sub(a.add(ab.mul(t))));
}
