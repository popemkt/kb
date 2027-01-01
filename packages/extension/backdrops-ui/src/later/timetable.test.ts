import { describe, expect, it } from "vitest";
import { NEAR, spanOf, TIMETABLE, type Run } from "./timetable";
import { PACE } from "./plan";

/** How fast a run passes a place on the line, in metres a second, `at` metres from the eye. */
function speedAt(run: Run, at: number): number {
  if ("through" in run) {
    const [end, , over] = run.through;
    const [from, to] = end === "up" ? [NEAR.up, NEAR.past] : [NEAR.past, NEAR.up];
    return (Math.abs(to - from) / over) * PACE;
  }
  const arrives = run.comes[0] === (at > NEAR.stands ? "up" : "past");
  const [end, , over] = arrives ? run.comes : run.goes;
  const whole = Math.abs(NEAR[end] - NEAR.stands);
  const part = Math.sqrt(Math.abs(at - NEAR.stands) / whole);
  return ((2 * whole * part) / over) * PACE;
}

describe("the timetable", () => {
  it("has one train on the line at a time, within the day", () => {
    const spans = TIMETABLE.map(spanOf);
    expect(spans.every(([from, to]) => from >= 0 && to <= 24 && from < to)).toBe(true);
    for (const [i, [from]] of spans.entries()) {
      expect(from).toBeGreaterThan(spans[i - 1]?.[1] ?? -1);
    }
  });

  it("brings no train by faster than a train goes, nor slower than it would", () => {
    for (const run of TIMETABLE) {
      // Where the first ring stands across the line, and by the eye.
      for (const at of "through" in run ? [0, 38] : [38]) {
        const speed = speedAt(run, at);
        expect(speed).toBeGreaterThan(9);
        expect(speed).toBeLessThan(36);
      }
    }
  });

  it("sends trains both ways, out of the picture and into it", () => {
    const ways = TIMETABLE.flatMap((run) => ("through" in run ? [run.through[0]] : []));
    expect(new Set(ways)).toEqual(new Set(["up", "past"]));
  });
});
