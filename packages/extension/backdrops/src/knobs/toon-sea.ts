import type { NumberKnob } from "@kb/model";
import { amount } from "../knobs.ts";

export const TOON_SEA = {
  swell: amount("waves", "Wave height", 0.4, 1.6),
  clouds: amount("clouds", "Cloud height", 0.5, 1.3),
  foam: amount("foam", "Foam"),
  flare: amount("flare", "Lens flare"),
  glitter: amount("glitter", "Glitter path"),
  wake: amount("wake", "Wake"),
  parallax: { ...amount("parallax", "Camera sway", 0, 1), default: 0.3 },
  brush: { ...amount("cloud-brush", "Cloud brush"), default: 0.25 },
  plankton: amount("plankton", "Plankton glow"),
  sparks: amount("sparks", "Plankton stars"),
} satisfies Record<string, NumberKnob>;

export const TOON_SEA_KNOBS = Object.values(TOON_SEA);
