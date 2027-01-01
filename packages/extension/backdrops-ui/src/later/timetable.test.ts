import { describe, expect, it } from "vitest";
import { NEAR, spanOf, TIMETABLE, type Run } from "./timetable";
import { nowAt, STRETCH } from "./plan";

/** How many hours pass in a second of the picture at an hour of the clock: pages keep to different ones, and the picture hurries through some. */
function paceAt(hour: number): number {
  for (const dark of [false, true]) {
    for (let t = 0; t < STRETCH - 0.1; t += 0.1) {
      const [from, to] = [nowAt(t, dark).hour, nowAt(t + 0.1, dark).hour];
      if (from <= hour && hour < to) return (to - from) / 0.1;
    }
  }
  throw new Error(`no page shows ${hour}`);
}

/** How fast a run passes a place on the line, in metres a second, `at` metres from the eye. */
function speedAt(run: Run, at: number): number {
  if ("through" in run) {
    const [end, since, over] = run.through;
    const [from, to] = end === "up" ? [NEAR.up, NEAR.past] : [NEAR.past, NEAR.up];
    const part = (at - from) / (to - from);
    return (Math.abs(to - from) / over) * paceAt(since + part * over);
  }
  const arrives = run.comes[0] === (at > NEAR.stands ? "up" : "past");
  const [end, since, over] = arrives ? run.comes : run.goes;
  const whole = Math.abs(NEAR[end] - NEAR.stands);
  const part = Math.sqrt(Math.abs(at - NEAR.stands) / whole);
  return ((2 * whole * part) / over) * paceAt(since + (arrives ? 1 - part : part) * over);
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
