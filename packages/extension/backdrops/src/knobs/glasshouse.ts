import type { NumberKnob } from "@kb/model";

function amount(id: string, label: string): NumberKnob {
  return { kind: "number", id, label, min: 0, max: 2, step: 0.05, default: 1, unit: "×" };
}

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
