import { describe, expect, it } from "vitest";
import { MOVING_KNOBS, TOON_SEA, TOON_SEA_KNOBS } from "@kb/backdrops";
import { knobDefaults, knobSchemaError } from "@kb/model";
import { toonSeaTuning } from "./toon-sea-tuning";

describe("the Toon sea's knobs", () => {
  it("declare a schema a panel can draw", () => {
    expect(knobSchemaError([...MOVING_KNOBS, ...TOON_SEA_KNOBS])).toBeNull();
  });

  it("keep existing pages on the authored defaults", () => {
    for (const values of [{}, knobDefaults(TOON_SEA_KNOBS)])
      expect(toonSeaTuning(values)).toEqual({
        swell: 1,
        clouds: 1,
        brush: 0.25,
        plankton: 1,
        sparks: 1,
        foam: 1,
        flare: 1,
        glitter: 1,
        wake: 1,
        parallax: 0.3,
      });
  });

  it("can adjust each effect independently across its full range", () => {
    for (const [name, knob] of Object.entries(TOON_SEA)) {
      for (const value of [knob.min, knob.max]) {
        expect(toonSeaTuning({ [knob.id]: value })).toEqual({
          ...toonSeaTuning({}),
          [name]: value,
        });
      }
    }
  });
});
