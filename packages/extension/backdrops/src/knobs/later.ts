/** Later's own knobs (DESIGN-UI.md → Page-head backdrops → Later), after the family's speed and seed. */
import type { NumberKnob } from "@kb/model";
import { amount } from "../knobs.ts";

export const LATER = {
  /** How much later it is through a ring. At 0 the rings are only rings. */
  hours: {
    kind: "number",
    id: "hours",
    label: "Hours through a ring",
    min: 0,
    max: 4,
    step: 0.25,
    default: 1,
    unit: "h",
  },
  ripples: amount("ripples", "Ripples"),
  lamps: amount("lamps", "Lamp light"),
} satisfies Record<string, NumberKnob>;

export const LATER_KNOBS = Object.values(LATER);
