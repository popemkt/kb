/**
 * The knobs every moving backdrop of the family has (DESIGN-UI.md →
 * Page-head backdrops → Knobs), declared once and implemented once, by the
 * family's two hosts: the GPU host (`mountBackdrop`) and the 2D stage. A
 * backdrop that moves lists them first on its key. And the shape most of a
 * scene's own knobs take: an amount of one thing.
 */
import type { NumberKnob, SeedKnob } from "@kb/model";

/** How fast the picture moves: its time scaled, 0 a held frame. The owner's reactions keep their own. */
export const SPEED_KNOB = amount("speed", "Speed", 0, 3);

/** The seed its variation is drawn from: pinned, one composition every load; none, a new one each. */
export const SEED_KNOB: SeedKnob = { kind: "seed", id: "seed", label: "Seed", default: null };

/** The two, in the order a backdrop lists them. */
export const MOVING_KNOBS = [SPEED_KNOB, SEED_KNOB] as const;

/** How much of one thing a scene has, against the scene as composed: none of it at zero. */
export function amount(id: string, label: string, min = 0, max = 2): NumberKnob {
  return { kind: "number", id, label, min, max, step: 0.05, default: 1, unit: "×" };
}

/**
 * How far the camera follows the pointer: 0, it stays where it is. Every
 * backdrop whose camera does so has it, by this one id and name; `initial`
 * is how far it went as the backdrop was drawn.
 */
export function cameraSway(initial = 1, max = 1): NumberKnob {
  return { ...amount("parallax", "Camera sway", 0, max), default: initial };
}

/** The one most have: from none of it to as far as it was drawn. */
export const CAMERA_SWAY_KNOB = cameraSway();
