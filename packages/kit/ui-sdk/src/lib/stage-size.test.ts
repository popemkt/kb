import { expect, it } from "vitest";
import { compactStage } from "./stage-size";

it("a stage is compact when it is narrow or short, and not before it is measured", () => {
  expect(compactStage({ width: 0, height: 0 })).toBe(false);
  expect(compactStage({ width: 390, height: 700 })).toBe(true);
  expect(compactStage({ width: 719, height: 900 })).toBe(true);
  expect(compactStage({ width: 844, height: 390 })).toBe(true);
  expect(compactStage({ width: 720, height: 480 })).toBe(false);
});
