/**
 * gradient-orbs's own knobs (DESIGN-UI.md → Page-head backdrops → Knobs), after the
 * family's speed and seed (`MOVING_KNOBS`): each wired to what its scene
 * draws, its default the scene as it was drawn before it had a knob.
 */
import type { Knob, NumberKnob } from "@kb/model";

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
export const ORBS_SIZE_KNOB: NumberKnob = {
  kind: "number",
  id: "size",
  label: "Orb size",
  min: 0.6,
  max: 1.25,
  step: 0.05,
  default: 1,
  unit: "×",
};

/** How brightly the orbs glow: the light they spill into the field, and a little of their own faces. */
export const ORBS_GLOW_KNOB: NumberKnob = {
  kind: "number",
  id: "glow",
  label: "Glow",
  min: 0.25,
  max: 1.75,
  step: 0.05,
  default: 1,
  unit: "×",
};

/** Amplitudes, independent of the shared Speed clock. Zero takes just that effect out. */
function amount(id: string, label: string, group: string): NumberKnob {
  return { kind: "number", id, label, group, min: 0, max: 2, step: 0.05, default: 1, unit: "×" };
}

export const ORBS_MOTION = {
  drift: amount("drift", "Drift", "Motion"),
  breath: amount("breathing", "Breathing", "Motion"),
  colour: amount("colour-shift", "Colour shift", "Motion"),
  flow: amount("light-flow", "Light flow", "Motion"),
  air: amount("atmosphere", "Atmosphere", "Motion"),
  bridge: amount("light-bridge", "Light bridge", "Interaction"),
  pointer: amount("pointer", "Pointer pull", "Interaction"),
  pulse: amount("write-pulse", "Write pulse", "Interaction"),
  fluff: amount("fluff", "Fluff", "Surface"),
  squish: amount("squish", "Squish", "Surface"),
  rebound: amount("rebound", "Rebound", "Surface"),
};

export const GRADIENT_ORBS_KNOBS: readonly Knob[] = [
  ORBS_HUE_KNOB,
  ORBS_SIZE_KNOB,
  ORBS_GLOW_KNOB,
  ...Object.values(ORBS_MOTION),
];
