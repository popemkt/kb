/**
 * The drawing's small arithmetic (T1): how a line, an edge and a falloff are
 * measured, for every material of Astral schematic. Each is defined for every input a
 * pixel can hand it, whatever compiles it: a square is a product, never
 * `pow` (undefined below zero in GLSL, where a phone's driver answers with a
 * hard half of the picture), and a step's edges always rise (`smoothstep`
 * is undefined where they do not). A falloff ends by reaching nothing, so no
 * branch is needed to cut it off, and none can show.
 */
import { abs, exp, smoothstep } from "three/tsl";
import type { F } from "../astral-shared/tsl";

/** `x` squared, for either sign. */
const square = (x: F): F => x.mul(x);

/** A bell about 0, 1 at its top: `x` in its own widths, either sign. */
export const bell = (x: F): F => exp(square(x).negate());

/** 1 below `from`, 0 above `to`, an S between; `from` lies below `to`. */
export const fall = (from: F | number, to: F | number, x: F): F =>
  smoothstep(from, to, x).oneMinus();

/** Ink of a line `w` pixels wide at `d` pixels from its middle: antialiased, fainter below a pixel. */
export const stroke = (d: F, w: F): F => w.mul(0.5).add(0.5).sub(abs(d)).clamp(0, 1).mul(w.min(1));

/** Ink of an edge drawn inside a shape: `d` pixels in from it, a line `w` pixels wide. */
export const edgeInk = (d: F, w: F): F => w.add(0.5).sub(d).clamp(0, 1).mul(w.min(1));

/** 0 where `d` (pixels) is below 0, 1 above, antialiased across the pixel between. */
export const past = (d: F): F => d.add(0.5).clamp(0, 1);
