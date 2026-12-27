import { describe, expect, it } from "vitest";
import { startReactions } from "../scene/reactions";
import { variation } from "../scene/seed";
import { glassLook, glassView, spindle, tumbling } from "./motion";

function sweep(hz: number) {
  const seed = variation(7);
  const view = glassView(seed),
    turn = spindle(seed),
    r = startReactions();
  const dt = 1 / hz,
    look = glassLook({ drift: 0 });
  let angle = 0;
  const step = (x?: number) => {
    if (x === undefined) r.clearPointer();
    else r.setPointer(x, 180);
    r.update(dt);
    const q = turn({ ...view(dt, r, 1060, 360), look, wave: [], halfSpan: 530 }, 0).rotation;
    const delta = previous.invert().multiply(q);
    angle += 2 * Math.atan2(delta.y, delta.w);
    previous = q.clone();
  };
  let previous = turn(
    { ...view(0, r, 1060, 360), look, wave: [], halfSpan: 530 },
    0,
  ).rotation.clone();
  const log = [];
  for (const direction of [1, 1, 1, 1, 1, -1]) {
    for (let i = 0; i < hz / 10; i++) step(530 - 320 * direction);
    for (let i = 1; i <= hz * 0.4; i++) step(530 + direction * ((640 * i) / (hz * 0.4) - 320));
    log.push(angle);
    for (let i = 0; i < hz / 2; i++) step();
    log.push(angle);
  }
  for (let i = 0; i < hz * 15; i++) step();
  log.push(angle);
  return log;
}

const make = (x: number, depth = 0.75) =>
  tumbling({ depth, span: 76, x: () => x, y: 0, yaw: 0, pitch: 0, roll: 0, inertia: 1 });

function chip(hz: number, duration: number, offset: number, parallax: number, vertical = false) {
  const view = glassView(variation(7)),
    r = startReactions();
  const dt = 1 / hz,
    look = glassLook({ drift: 0, parallax });
  const near = make(224),
    far = make(-224);
  function frame() {
    r.update(dt);
    const m = { ...view(dt, r, 1060, 360), look, wave: [], halfSpan: 530 };
    const local = near(m, 0);
    return { q: local.rotation.clone(), remote: far(m, 0).rotation.clone(), shift: local.dx - 224 };
  }
  for (let i = 0; i < duration * hz; i++) {
    const v = (280 * i) / (duration * hz) - 140;
    r.setPointer(754 + (vertical ? offset : v), 180 + (vertical ? v : offset));
    frame();
  }
  r.setPointer(754 + (vertical ? offset : 140), 180 + (vertical ? 140 : offset));
  const release = frame();
  r.clearPointer();
  for (let i = 0; i < hz; i++) frame();
  const coast = frame();
  for (let i = 0; i < hz * 9; i++) frame();
  return { release, coast, rest: frame() };
}

describe("glass inertia", () => {
  it("turns through a full revolution, coasts, reverses and holds the new pose at 30, 60 and 120 Hz", () => {
    const trace = sweep(60);
    expect(trace[1]).toBeGreaterThan(trace[0] ?? 0);
    expect(trace[9]).toBeGreaterThan(2 * Math.PI);
    expect(trace[11]).toBeLessThan(trace[9] ?? 0);
    expect(trace[12]).toBeGreaterThan(2 * Math.PI);
    for (const hz of [30, 120]) {
      const other = sweep(hz);
      expect(Math.max(...trace.map((v, i) => Math.abs(v - (other[i] ?? 0))))).toBeLessThan(0.03);
    }
  });
  it("responds to speed and the axis and offset of a local brush", () => {
    const fast = chip(60, 0.2, 0, 0),
      slow = chip(60, 1.2, 0, 0);
    expect(fast.rest.q.y).toBeGreaterThan(slow.rest.q.y + 0.1);
    expect(fast.coast.q.y).toBeGreaterThan(fast.release.q.y);
    expect(Math.abs(fast.rest.remote.y)).toBeLessThan(0.001);
    expect(chip(60, 0.4, 0, 0, true).rest.q.x).toBeLessThan(-0.5);
    expect(chip(60, 0.4, -60, 0).rest.q.z).toBeGreaterThan(0.4);
    const below = chip(60, 0.4, 60, 0);
    expect(below.rest.q.z).toBeLessThan(-0.4);
    for (const hz of [30, 120])
      expect(below.rest.q.angleTo(chip(hz, 0.4, 60, 0).rest.q)).toBeLessThan(0.01);
  });
  it("gives distant panes slower tumble and less parallax without a gesture", () => {
    const motion = {
      ...glassView(variation(7))(1, startReactions(), 1060, 360),
      eye: { x: 1, y: 0 },
      look: glassLook({ parallax: 1 }),
      wave: [],
      halfSpan: 530,
    };
    const angle = (depth: number, drift: number) => {
      const { rotation, dx } = make(220, depth)({ ...motion, look: { ...motion.look, drift } }, 0);
      return { turn: 2 * Math.acos(rotation.w), shift: 220 - dx };
    };
    const far = angle(0.35, 1);
    const mid = angle(0.8, 1);
    expect(far.turn).toBeGreaterThan(0);
    expect(far.turn).toBeLessThan(mid.turn);
    expect(far.shift).toBeLessThan(mid.shift);
    expect(mid.shift).toBeLessThan(angle(1.37, 1).shift);
    expect(angle(0.35, 0).turn).toBe(0);
  });
  it("scales camera sway without changing the spin", () => {
    const zero = chip(60, 0.4, 0, 0),
      high = chip(60, 0.4, 0, 1),
      normal = chip(60, 0.4, 0, 0.25);
    expect(zero.release.shift).toBe(0);
    expect(Math.abs(high.release.shift)).toBeGreaterThan(2);
    expect(normal.release.shift).toBeCloseTo(high.release.shift * 0.25, 6);
    expect(zero.coast.q).toEqual(high.coast.q);
  });
});
