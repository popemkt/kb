import { expect, it } from "vitest";
import { startReactions } from "../scene/reactions";
import { dolly, pod, PERIOD } from "./passage";

it.each([1, 0.75, 0.48])("stages the two crossings separately at scale %s", (scale) => {
  const at = (seconds: number) => pod(seconds, scale, 0);
  const { mother, calf } = at(0);
  expect(mother.visibility).toBe(1);
  expect(mother.pitch).toBeGreaterThan(0.25);
  expect(calf.y).toBeGreaterThan(mother.y);
  // The nose glides into the upper sea, then the tail drives her through.
  const approach = at(-3).mother.x - at(-2).mother.x;
  const stroke = at(2).mother.x - at(3).mother.x;
  expect(stroke).toBeGreaterThan(1.6 * approach);
  for (let i = -30; i <= 0; i++) {
    const pose = at(i / 10);
    expect(pose.calf.x - pose.mother.x).toBeGreaterThan(pose.mother.size * 1.19);
  }
});

it("hands the crossing to the next pod without a visible cut", () => {
  for (let i = -145; i < 145; i++) {
    const t = i / 10;
    const before = pod(t, 1, 0),
      after = pod(t + 0.1, 1, 0);
    if (before.next.visibility > 0) {
      expect(before.mother.x + 1.23 * before.mother.size).toBeLessThan(0);
      expect(before.next.x).toBeGreaterThan(0);
    }
    for (const who of ["mother", "calf"] as const) {
      const beforePose = before[who],
        afterPose = after[who];
      expect(pod(t + PERIOD, 1, 0)[who].x).toBeCloseTo(beforePose.x, 6);
      if (afterPose.x > beforePose.x) {
        expect(beforePose.visibility).toBeLessThan(0.02);
        if (who === "mother") {
          expect(Math.abs(afterPose.x - before.next.x)).toBeLessThan(0.02);
          expect(Math.abs(afterPose.visibility - before.next.visibility)).toBeLessThan(0.02);
        } else expect(afterPose.visibility).toBeLessThan(0.02);
      }
    }
  }
});

function track(fps: number) {
  const signals = startReactions(),
    eye = dolly(),
    dt = 1 / fps;
  const samples: number[] = [];
  // Enter, sweep right for half a second, hold there, then leave.
  for (let i = 1; i <= fps * 4; i++) {
    if (i <= fps) signals.setPointer(900 + 300 * Math.min(1, i * dt * 2), 180);
    else signals.clearPointer();
    signals.update(dt);
    const x = eye(dt, signals, 1200, 360).x;
    expect(x).toBeGreaterThanOrEqual(0);
    expect(x).toBeLessThanOrEqual(1);
    if (i % (fps / 30) === 0) samples.push(x);
  }
  return samples;
}

it("eases into a bounded lean and returns to rest across frame rates", () => {
  const slow = track(30),
    fast = track(120);
  for (const samples of [slow, fast]) {
    expect(samples[0]).toBeGreaterThan(0);
    expect(samples[0]).toBeLessThan(0.18);
    expect(samples[29]).toBeGreaterThan(0.9);
    // Under 0.2% of the travel remains at three seconds (<0.04 CSS px).
    expect(samples.at(-1)).toBeLessThan(0.002);
  }
  expect(slow).toHaveLength(fast.length);
  slow.forEach((x, i) => expect(Math.abs(x - Number(fast[i]))).toBeLessThan(0.02));
});
