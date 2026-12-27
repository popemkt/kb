import { describe, expect, it } from "vitest";
import { GLASSHOUSE, GLASSHOUSE_BACKDROP } from "@kb/backdrops";
import { knobFieldId, knobPropValue, knobValues } from "@kb/appearance";
import { swing } from "./swing";

const sample = (hz: number) => {
  const leaf = swing(0);
  leaf.press();
  return Array.from({ length: 18 }, () => {
    for (let i = 1; i < hz / 10; i++) leaf.advance(1 / hz, 0, false);
    return leaf.advance(1 / hz, 0, false).angle;
  });
};

describe("the glasshouse door", () => {
  it("previews the other sky without swinging and lets the light settle", () => {
    const leaf = swing(0);
    const hover = leaf.advance(1 / 60, 1, false);
    expect(hover.hint).toBeGreaterThan(0);
    expect(hover.hint).toBeLessThan(0.2);
    expect(leaf.advance(1, 1, false).angle).toBe(0);
    expect(leaf.advance(3, 0, false).hint).toBeLessThan(0.001);
  });
  it("turns the knob before swinging, holds open and latches shut", () => {
    const leaf = swing(0);
    leaf.press();
    const wind = leaf.advance(0.2, 0, false);
    expect(wind.turn).toBe(1);
    expect(wind.angle).toBe(0);
    expect(leaf.advance(0.38, 0, false).jolt).toBeGreaterThan(0);
    expect(leaf.advance(30, 0, false).angle).toBeGreaterThan(Math.PI / 2);
    leaf.press();
    const closing = leaf.advance(1 / 60, 0, false);
    expect(closing.jolt).toBeLessThan(0);
    expect(closing.turn).toBe(0);
    expect(leaf.advance(3, 0, false).angle).toBe(0);
  });
  it("coasts through a midair reversal without a second pause", () => {
    const leaf = swing(0);
    leaf.press();
    const before = leaf.advance(0.48, 0, false);
    leaf.press();
    expect(leaf.advance(0.017, 0, false).angle).toBeGreaterThan(before.angle);
    expect(leaf.advance(0.3, 0, false).jolt).toBeLessThan(0);
    expect(leaf.advance(2, 0, false).angle).toBe(0);
  });
  it("keeps the same path at 30 and 120 frames per second", () => {
    const high = sample(120);
    for (const [i, angle] of sample(30).entries()) expect(angle).toBeCloseTo(high[i] ?? -1, 5);
  });
  it("reads the Studio control from its node and composes both reduced-motion poses", () => {
    const holder = "sys.backdrop.backdrops.glasshouse";
    const field = knobFieldId(holder, GLASSHOUSE.opening.id);
    const property = knobPropValue(GLASSHOUSE.opening, field, 0.45);
    if (property === null) throw new Error("missing opening");
    const saved = knobValues(GLASSHOUSE_BACKDROP.knobs ?? [], holder, {
      [field]: [property],
    });
    expect(saved.opening).toBe(0.45);
    const leaf = swing(0);
    leaf.press();
    leaf.advance(0.51, 0, false);
    leaf.scrub(Number(saved.opening));
    expect(leaf.advance(0, 0, true).opening).toBe(0.45);
    leaf.press();
    expect(leaf.advance(0, 0, true)).toMatchObject({ opening: 1, jolt: 0, turn: 0 });
    leaf.press();
    expect(leaf.advance(0, 0, true).opening).toBe(0);
  });
});
