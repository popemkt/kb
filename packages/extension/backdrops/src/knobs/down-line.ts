/** Down Is the Line's own knobs (DESIGN-UI.md → Page-head backdrops → Down Is the Line), after the family's speed and seed. */
import type { NumberKnob } from "@kb/model";
import { amount, CAMERA_SWAY_KNOB } from "../knobs.ts";

export const LINE = {
  /** How hard it rains in, when it does. */
  rain: amount("rain", "Rain"),
  lamps: amount("lamps", "Lamp light"),
  /** How hard a pointer that crosses the bare line plucks it; a press is its own. */
  brush: amount("brush", "Pointer brush"),
  sway: CAMERA_SWAY_KNOB,
} satisfies Record<string, NumberKnob>;

export const LINE_KNOBS = Object.values(LINE);
