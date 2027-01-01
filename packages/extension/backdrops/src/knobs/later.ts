/** Later's own knobs (DESIGN-UI.md → Page-head backdrops → Later), after the family's speed and seed. */
import type { NumberKnob } from "@kb/model";
import { amount, CAMERA_SWAY_KNOB } from "../knobs.ts";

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
  /** How hard the pointer swings a ring it passes and ripples the water; a press is its own. */
  brush: amount("brush", "Pointer brush"),
  sway: CAMERA_SWAY_KNOB,
} satisfies Record<string, NumberKnob>;

export const LATER_KNOBS = Object.values(LATER);
