/** What the scene sets each frame and every Astral schematic shader reads. */
import { uniform, uniformArray } from "three/tsl";
import { Vector2, Vector3, Vector4 } from "three/webgpu";
import { CONSTELLATION_POINTS } from "../astral-shared/ambient";

/** Where the key stands at rest: high at the upper left, as a draughtsman's lamp. */
export const KEY_REST = new Vector3(-0.6, 0.64, 0.48).normalize();

/**
 * A constellation drawing itself (frame units): each star x y, its long
 * point and how far it has appeared; each link's far end as far as it has
 * drawn, from the star before it; and the box it all lies in, so a pixel
 * outside it pays nothing.
 */
function formingUniforms() {
  const stars = Array.from({ length: CONSTELLATION_POINTS }, () => new Vector4());
  const ends = Array.from({ length: CONSTELLATION_POINTS }, () => new Vector4());
  return {
    stars,
    ends,
    starArray: uniformArray<"vec4">(stars, "vec4"),
    endArray: uniformArray<"vec4">(ends, "vec4"),
    bounds: uniform(new Vector4(0, 0, 0, 0)),
  };
}
export type FormingUniforms = ReturnType<typeof formingUniforms>;

export function astralUniforms() {
  return {
    dark: uniform(1),
    time: uniform(0),
    /** The key, a direction: swung a little toward the pointer. */
    key: uniform(KEY_REST.clone()),
    /** A device pixel (frame units), and device pixels to a CSS one. */
    px: uniform(1 / 360),
    ratio: uniform(1),
    /** A contour of weight 1, device pixels. */
    line: uniform(1),
    /** The instrument's centre (frame units), its scale, and its unit (frame units). */
    hero: uniform(new Vector4(0, 0, 1, 0.33)),
    /** Where the night (or the paper's warmth) pools: its centre, and how far across and up (frame units). */
    pool: uniform(new Vector4(0, 0, 1, 0.5)),
    /** How ink thins with depth (`Mechanism.recede`). */
    recede: uniform(new Vector3(0, 1, 0)),
    /** The instrument's light, its star (world). */
    sun: uniform(new Vector3(0, 0, 0)),
    /** The star's answer to the page, 0–1. */
    flare: uniform(0),
    /** A light passing along the lines: where across (frame units), and how strong. */
    gleam: uniform(new Vector2(-9, 0)),
    /** The pointer (frame units) and how near it is, 0–1. */
    pointer: uniform(new Vector3(0, 0, 0)),
    /** A shooting star: its head (frame units), its heading, and its life (0 none, 0–1 under way). */
    shooting: uniform(new Vector4(0, 0, 0, 0)),
    forming: formingUniforms(),
    /** How brightly the sky's stars show, 0 none (`AstralTuning.stars`). */
    stars: uniform(1),
    /** The detail the sky spends, 0–1 (`BackdropLayout.quality`). */
    detail: uniform(1),
  };
}
export type AstralUniforms = ReturnType<typeof astralUniforms>;
