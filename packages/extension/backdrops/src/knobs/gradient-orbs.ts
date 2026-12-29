/**
 * gradient-orbs's own knobs (DESIGN-UI.md → Page-head backdrops → Knobs), after the
 * family's speed and seed (`MOVING_KNOBS`): each wired to what its scene
 * draws, its default the scene as it was drawn before it had a knob.
 */
import type { Knob, NumberKnob } from "@kb/model";
import { amount } from "../knobs.ts";

/** The whole picture's hue, turned past the few degrees each load turns it: the field, the orbs and their light together. */
export const ORBS_HUE_KNOB: NumberKnob = {
  kind: "number",
  id: "hue",
  label: "Hue",
  min: -60,
  max: 60,
  step: 1,
  default: 0,
  unit: "°",
};

/** How large the pair is against the default composition. */
export const ORBS_SIZE_KNOB = amount("size", "Orb size", 0.6, 1.25);

/** How brightly the orbs glow on their own faces and in the surrounding air. */
export const ORBS_GLOW_KNOB = amount("glow", "Glow", 0.25, 1.75);

function grouped(id: string, label: string, group: string): NumberKnob {
  return { ...amount(id, label), group };
}

export const ORBS_MOTION = {
  drift: grouped("drift", "Drift", "Motion"),
  breath: grouped("breathing", "Breathing", "Motion"),
  colour: grouped("colour-shift", "Colour shift", "Motion"),
  flow: grouped("light-flow", "Light flow", "Motion"),
  air: grouped("atmosphere", "Atmosphere", "Motion"),
  bridge: grouped("light-bridge", "Light bridge", "Interaction"),
  pointer: grouped("pointer", "Pointer pull", "Interaction"),
  pulse: grouped("write-pulse", "Write pulse", "Interaction"),
  fluff: grouped("fluff", "Fluff", "Surface"),
  squish: grouped("squish", "Squish", "Surface"),
  rebound: grouped("rebound", "Rebound", "Surface"),
};

export const GRADIENT_ORBS_KNOBS: readonly Knob[] = [
  ORBS_HUE_KNOB,
  ORBS_SIZE_KNOB,
  ORBS_GLOW_KNOB,
  ...Object.values(ORBS_MOTION),
];
