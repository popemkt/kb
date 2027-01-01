import { describe, expect, it } from "vitest";
import { pointerLean, type Lean } from "./lean";
import { startReactions } from "./reactions";

const FRAME = { width: 1200, height: 300 };
/** The pointer enters at the right edge's top at 0.5 s and leaves at 2 s. */
const ENTER = 0.5;
const LEAVE = 2;

/** The lean on that track to 5 s in frames of `dt`, sampled each tenth of a second. */
function run(dt: number, { sway = 1, editing = false } = {}): Lean[] {
  const lean = pointerLean(4);
  const reactions = startReactions();
  reactions.setEditing(editing);
  const samples: Lean[] = [];
  for (let i = 0; i * dt <= 5 + 1e-9; i++) {
    const t = i * dt;
    if (t >= ENTER && t < LEAVE) reactions.setPointer(1100, 20);
    else reactions.clearPointer();
    reactions.update(dt);
    const at = lean.follow(dt, reactions, FRAME, sway);
    if (t >= samples.length * 0.1 - 1e-9) samples.push(at);
  }
  return samples;
}
const furthest = (samples: readonly Lean[]) => Math.max(...samples.map(({ x }) => Math.abs(x)));

describe("a camera's lean after the pointer", () => {
  it("goes toward the pointer, eased and bounded, and is back at rest 3 s after it leaves", () => {
    const samples = run(1 / 60);
    const most = furthest(samples);
    expect(most).toBeGreaterThan(0.7);
    expect(most).toBeLessThanOrEqual(1);
    expect(samples[19]?.y).toBeGreaterThan(0.5);
    expect(Math.abs(samples[5]?.x ?? 1)).toBeLessThan(0.2 * most);
    expect(Math.abs(samples.at(-1)?.x ?? 1)).toBeLessThan(0.01);
  });

  it("takes the same path however long a frame is", () => {
    const [fine, coarse] = [run(1 / 120), run(1 / 30)];
    fine.forEach(({ x }, i) => expect(Math.abs(x - (coarse[i]?.x ?? 9))).toBeLessThan(0.06));
  });

  it("goes as far as its setting lets it, and nowhere at 0", () => {
    const [whole, half, none] = [1, 0.5, 0].map((sway) => furthest(run(1 / 60, { sway })));
    expect(half).toBeCloseTo((whole ?? 0) / 2, 10);
    expect(none).toBe(0);
  });

  it("leaves the pointer be while the owner types", () => {
    expect(furthest(run(1 / 60, { editing: true }))).toBeLessThan(furthest(run(1 / 60)) * 0.6);
  });
});
