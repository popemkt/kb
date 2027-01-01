import { amount } from "../knobs.ts";

export const MIGRATION = {
  current: amount("current", "Crossing pace", 0.35, 1.65),
  glow: amount("glow", "Luminous tide", 0.25, 1.6),
  stars: amount("stars", "Constellations", 0, 1.8),
  sun: amount("sun", "Sunlight", 0.45, 1.55),
};
