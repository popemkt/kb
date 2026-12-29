import { TOON_SEA } from "@kb/backdrops";
import { knobValue, type KnobValues } from "@kb/model";

export function toonSeaTuning(knobs: KnobValues) {
  return {
    swell: knobValue(knobs, TOON_SEA.swell),
    clouds: knobValue(knobs, TOON_SEA.clouds),
    brush: knobValue(knobs, TOON_SEA.brush),
    plankton: knobValue(knobs, TOON_SEA.plankton),
    sparks: knobValue(knobs, TOON_SEA.sparks),
    foam: knobValue(knobs, TOON_SEA.foam),
    flare: knobValue(knobs, TOON_SEA.flare),
    glitter: knobValue(knobs, TOON_SEA.glitter),
    wake: knobValue(knobs, TOON_SEA.wake),
    parallax: knobValue(knobs, TOON_SEA.parallax),
  };
}
