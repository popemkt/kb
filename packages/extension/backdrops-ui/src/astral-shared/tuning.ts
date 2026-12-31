/**
 * The owner's tuning of an Astral instrument (`ASTRAL_KNOBS`): its size in
 * the frame, its ink's weight and its sky's stars.
 */
import { ASTRAL_LINE_KNOB, ASTRAL_SIZE_KNOB, ASTRAL_STARS_KNOB } from "@kb/backdrops";
import { knobValue, type KnobValues } from "@kb/model";

/** What the owner tuned, as a scene draws it. */
export interface AstralTuning {
  /** The instrument's size against its composition's, panel and wide (`sized`). */
  readonly size: number;
  /** An inked line's width, CSS pixels. */
  readonly line: number;
  /** How brightly the sky's tiny stars and glints show, 0 none. */
  readonly stars: number;
}

/** The tuning `values` hold, a line `line` CSS pixels wide at the line knob's default; each knob read by itself. */
export function astralTuning(values: KnobValues, line: number): AstralTuning {
  return {
    size: knobValue(values, ASTRAL_SIZE_KNOB),
    line: line * knobValue(values, ASTRAL_LINE_KNOB),
    stars: knobValue(values, ASTRAL_STARS_KNOB),
  };
}

/** Where a composition stands, its hero drawn `size` times as large where it stood. */
export const sized = <T extends { readonly scale: number }>(at: T, size: number): T => ({
  ...at,
  scale: at.scale * size,
});
