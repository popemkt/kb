/**
 * light-trails's own knobs (DESIGN-UI.md → Page-head backdrops → Knobs), after the
 * family's speed and seed (`MOVING_KNOBS`): each wired to what its scene
 * draws, its default the scene as it is composed.
 */
import type { Knob } from "@kb/model";
import { amount } from "../knobs.ts";

/** The order of the palette picker and the draw that Shuffle pins to the seed. */
export const TRAIL_PALETTES = [
  "classic",
  "aurora",
  "orchid",
  "ember",
  "lagoon",
  "firefly",
  "rose",
  "solstice",
  "silver",
] as const;

export const LIGHT_TRAILS = {
  /** How many strands are shown; its most is how many the scene lays out, and those the picture is built on go last. */
  strands: {
    kind: "number",
    id: "strands",
    label: "Strands",
    min: 8,
    max: 25,
    step: 1,
    default: 25,
  },
  /** How far the strands fan out away from where they gather: the trails tighter or more open. */
  fan: amount("fan", "Fan", 0.5, 1.5),
  /** How bright the light burns where the strands run together, and the glow about it. */
  knot: amount("knot", "Knot", 0.25),
  /** The soft sheets of light between the strands. */
  veils: amount("veils", "Veils"),
  /** How far the near and far trails fall out of focus, and slide past each other. */
  depth: amount("depth", "Depth"),
  /** The light still running along the strands. */
  flow: amount("flow", "Light flow"),
  /** What the pointer does to each of the three it moves: how far a ray comes along before it snaps back, how hard motes are thrown, and how far the veils are carried. */
  pluck: amount("pluck", "Ray pluck"),
  scatter: amount("scatter", "Particle scatter"),
  slipstream: amount("slipstream", "Veil slipstream"),
  palette: {
    kind: "enum",
    id: "palette",
    label: "Palette",
    options: [...TRAIL_PALETTES, "shuffle"].map((id) => ({
      id,
      label: id.charAt(0).toUpperCase() + id.slice(1),
    })),
    default: TRAIL_PALETTES[0],
  },
} satisfies Record<string, Knob>;
