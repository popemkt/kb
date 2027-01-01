/**
 * The ways a scene can be drawn (DESIGN-UI.md → Page-head backdrops →
 * Drawn three ways): one world, lit once, by three hands. A backdrop that is
 * drawn by all of them takes these as its variants, so a load draws one and
 * an owner may pin any. The hands themselves are the browser half's
 * (`open-sky/hand.ts`), one an id.
 */
import type { BackdropVariant } from "@kb/appearance";

export const DRAWN_VARIANTS = [
  { id: "painted", label: "Painted" },
  { id: "cel", label: "Cel" },
  { id: "pixel", label: "Pixel art" },
] as const satisfies readonly BackdropVariant[];
