/** The compositions both Astral backdrops draw, by the variant ids they declare (`@kb/backdrops`). */
import { ASTRAL_VARIANTS } from "@kb/backdrops";
import type { Variation } from "../scene/seed";

export type AstralVariant = (typeof ASTRAL_VARIANTS)[number]["id"];

const isAstralVariant = (id: string | null): id is AstralVariant =>
  ASTRAL_VARIANTS.some((variant) => variant.id === id);

/** The variant the page chose, or the load's own draw. */
export const variantOf = (chosen: string | null, vary: Variation): AstralVariant =>
  isAstralVariant(chosen)
    ? chosen
    : vary.pick<(typeof ASTRAL_VARIANTS)[number]>("variant", ASTRAL_VARIANTS).id;
