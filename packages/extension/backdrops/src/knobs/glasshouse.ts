import type { NumberKnob } from "@kb/model";
import { amount } from "../knobs.ts";

export const GLASSHOUSE = {
  opening: {
    kind: "number",
    id: "opening",
    label: "Door opening",
    min: 0,
    max: 1,
    step: 0.01,
    default: 0,
  },
  sunlight: amount("sunlight", "Sunlight"),
  spill: amount("spill", "Portal light"),
  breeze: amount("breeze", "Meadow breeze"),
  water: amount("water", "Water ripples"),
  parallax: { ...amount("parallax", "Parallax"), default: 0.35 },
} satisfies Record<string, NumberKnob>;
