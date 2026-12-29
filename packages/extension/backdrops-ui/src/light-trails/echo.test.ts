import { expect, it } from "vitest";
import { SOURCE, writeEcho } from "./echo";

/** A write that lasts a tenth of a second, `seconds` after it began. */
function written(seconds: number, dt = 1 / 60) {
  const echo = writeEcho();
  for (let t = 0; t < seconds - 1e-9; t += dt) echo.advance(dt, t < 0.1 ? 1 : 0);
  return echo;
}
/** The first place past the text where the write is passing. */
const reached = (seconds: number, pace: number, dt?: number) => {
  const echo = written(seconds, dt);
  for (let x = 5; x > SOURCE; x -= 0.01) if (echo.at(x, pace) > 0.5) return x;
  return SOURCE;
};

it("a write runs out from the head's text, through each at its own pace", () => {
  expect(reached(1, 1.9) - SOURCE).toBeCloseTo(1.9, 1);
  expect(reached(1, 0.8) - SOURCE).toBeCloseTo(0.8, 1);
  expect(written(1).at(SOURCE, 1.9)).toBe(0);
});

it("is as far on at 8 ms a frame as at 33 ms", () => {
  expect(Math.abs(reached(1, 1.3, 1 / 120) - reached(1, 1.3, 1 / 30))).toBeLessThan(0.06);
});
