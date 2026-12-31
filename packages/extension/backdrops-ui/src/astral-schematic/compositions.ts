/**
 * Astral schematic's compositions by variant, each its own file: the parts of its
 * instrument, composed anew from the load's variation, within what its
 * picture allows.
 */
import type { Variation } from "../scene/seed";
import { armillary } from "./armillary";
import type { AstralVariant } from "../astral-shared/variants";
import type { Mechanism } from "./schematic";
import { movement } from "./movement";
import { orrery } from "./orrery";
import { planisphere } from "./planisphere";

const COMPOSITIONS: Readonly<Record<AstralVariant, (vary: Variation) => Mechanism>> = {
  movement,
  orrery,
  planisphere,
  armillary,
};

/** The composition `variant` composed for this load (`vary`). */
export const compose = (variant: AstralVariant, vary: Variation): Mechanism =>
  COMPOSITIONS[variant](vary);
