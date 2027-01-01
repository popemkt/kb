/**
 * How a camera follows the pointer: it leans toward it, from wherever it
 * stands to as far as its backdrop lets it, and comes back to rest when the
 * pointer leaves or the owner types. One lean, scaled by the one setting for
 * it (`cameraSway`, `@kb/backdrops`): at 0 the pointer moves it not at all.
 */
import { clamp, damp } from "./math.ts";
import type { Reactions } from "./reactions.ts";

export interface Lean {
  /** Toward the right and the top, each -1 to 1 at the edges of the frame. */
  readonly x: number;
  readonly y: number;
}

/** A lean that closes on the pointer at `rate` (per second). */
export function pointerLean(rate: number) {
  let x = 0;
  let y = 0;
  return {
    follow: (
      dt: number,
      { calm, pointer }: Pick<Reactions, "calm" | "pointer">,
      frame: { readonly width: number; readonly height: number },
      sway: number,
    ): Lean => {
      const reach = pointer.near * (1 - calm) * sway;
      const over = (at: number, span: number) =>
        span > 0 ? clamp((at / span) * 2 - 1, -1, 1) * reach : 0;
      x = damp(x, over(pointer.x, frame.width), rate, dt);
      y = damp(y, -over(pointer.y, frame.height), rate, dt);
      return { x, y };
    },
  };
}
