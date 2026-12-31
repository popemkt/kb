import { describe, expect, it } from "vitest";
import { TAU } from "../scene/math";
import { heightAt } from "./ephemeris";

describe("heightAt", () => {
  it("is where a pen on its circle stood that much of the shaft's turn ago", () => {
    const [radius, angle, ratio] = [0.8, 0.6, 1.5];
    const heightOf = (turned: number) => radius * Math.sin(angle + ratio * turned);
    const at = (turned: number) => ({
      now: heightOf(turned),
      quarter: heightOf(turned - TAU / 4 / ratio),
      ratio,
    });
    for (const back of [0, 0.3, 2, 7]) {
      expect(heightAt(at(0), back)).toBeCloseTo(heightOf(-back), 9);
      // What is written stays as it was written, however far the shaft has gone on.
      expect(heightAt(at(1.7), back + 1.7)).toBeCloseTo(heightAt(at(0), back), 9);
    }
  });
});
