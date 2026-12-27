import { expect, it } from "vitest";
import { startReactions } from "../scene/reactions";
import { variation } from "../scene/seed";
import { fitPoint } from "./rig";
import { Vector3 } from "three/webgpu";

import { knot } from "./knot";
import { loom, depthAt, poseLoom } from "./loom";
import { pattern } from "./scene";
import { breeze, brush, settings, spin, wave, waveAge } from "./silk";

const look = settings({});

it("a fast brush strikes only the crossed thread and reaches its pool after a flight", () => {
  const cords = loom(variation(7));
  const [line, neighbour] = cords
    .filter((c) => c.layer === "filament" && c.pool !== undefined)
    .flatMap(spin);
  if (!line?.contact || !neighbour || !line.cord.pool) throw Error("missing suspension");
  const { pool } = line.cord;
  expect(cords.some((c) => c.layer === "mirror" && c.pool === pool)).toBe(true);
  const advance = breeze(0);
  const r = startReactions();
  r.setPointer(0, 0);
  r.update(1);
  advance(1, r, look, pool.x - 40, pool.y - 180);
  const a = advance(1 / 60, r, look, pool.x + 10, pool.y - 180);
  for (const t of [line, neighbour]) brush(t, a, look);
  expect(neighbour.strikes).toHaveLength(0);
  expect(line.strikes).toHaveLength(1);
  const sample = line.contact;
  const strike = line.strikes[0];
  if (!strike) throw Error("strike");
  expect(waveAge(strike, sample, a, look)).toBeLessThan(0);
  advance(0.33, r, look, a.x, a.y);
  expect(waveAge(strike, sample, a, look)).toBeLessThan(0);
  expect(waveAge(strike, sample, a, { ...look, tension: 2.5 })).toBeGreaterThan(0);
  advance(0.18, r, look, a.x, a.y);
  expect(waveAge(strike, sample, a, look)).toBeGreaterThan(0);
  advance(3, r, look, a.x, a.y);
  brush(line, a, look);
  expect(line.strikes).toHaveLength(0);
});

it("the same breeze lifts the silk at 30 and 120 fps and stays still at dt=0", () => {
  const timing = (fps: number) => {
    const { rig } = knot(variation(7));
    rig.fit({ sx: 1, sy: 1, pixel: 1, hem: 0 });
    const mat = rig.joints.find((j) => j.motion === "fibre")?.matrix;
    if (!mat) throw Error("missing tip");
    const step = breeze(2);
    const r = startReactions();
    rig.pose(step(0, r, look, 0, 0));
    for (let i = 0; i < fps * 3; i++) rig.pose(step(1 / fps, r, look, 0, 0));
    const tip = new Vector3(-360, 273, 0).applyMatrix4(mat);
    const frozen = mat.clone();
    rig.pose(step(0, r, look, 0, 0));
    expect(mat.equals(frozen)).toBe(true);
    return tip;
  };
  expect(timing(30).distanceTo(timing(120))).toBeLessThan(0.65);
  expect(timing(0).distanceTo(timing(120))).toBeGreaterThan(1);
});

it("typing quiets the wind and a deliberate write sends one pulse", () => {
  const r = startReactions();
  const advance = breeze(0);
  const tick = () => {
    r.update(1 / 60);
    return advance(1 / 60, r, look, 0, 0);
  };
  r.setEditing(true);
  for (let i = 0; i < 240; i++) {
    if (i % 10 === 0) r.write();
    expect(tick().pulse).toBeGreaterThan(3);
  }
  expect(tick().wind).toBeLessThan(1.3);
  expect(tick().force).toBeCloseTo(0.6, 1);
  r.setEditing(false);
  for (let i = 0; i < 300; i++) tick();
  r.write();
  const write = tick();
  expect(write.force).toBeGreaterThan(0.94);
  expect(write.pulse).toBe(0);
  r.write();
  for (let i = 0; i < 30; i++) tick();
  expect(tick().pulse).toBeGreaterThan(0.5);
});

it.each([
  [390, 360],
  [390, 694],
  [1320, 360],
  [2880, 360],
])("the cut ends stay inside %i × %i and the hook runs out of frame", (width, height) => {
  const fit = pattern(
    {
      width,
      height,
      quality: 1,
      anchor: { x: width < 480 ? 0.184 : 0.512, y: 0.186, scale: width < 480 ? 0.75 : 1 },
      content: { left: 0, width },
    },
    "twilight",
    1,
  );
  const a = breeze(0)(0, startReactions(), look, 0, 0);
  const { cords, rig } = knot(variation(7));
  rig.fit(fit);
  rig.pose(a);
  for (const cord of cords) {
    const m = rig.joints[cord.joint ?? -1]?.matrix;
    if (!m) throw Error("missing joint");
    const loose = cord.layer === "floss";
    const sample = cord.points.at(loose ? -1 : 0);
    if (!sample) throw Error("missing endpoint");
    const pos = fitPoint(new Vector3(), ...sample, fit).applyMatrix4(m);
    if (loose) expect(pos.x * fit.sx + fit.hero.x * 360).toBeGreaterThan((-180 * width) / height);
    else if (cord.layer === "plait" && sample[1] < 0)
      expect((pos.y - 113) * fit.sy + 113).toBeLessThan(0);
  }
});

const hard = { ...look, turn: 2, brush: 2, wind: 2, tension: 0.35 };
it("joint transforms stay rigid and coincident through violent reversals at all widths", () => {
  const { rig, cords } = knot(variation(7));
  const advance = breeze(0);
  const r = startReactions();
  let gap = 0,
    stretch = 0;
  for (const scale of [1, 0.75, 0.4]) {
    rig.fit({ sx: scale, sy: scale, hem: 1 - scale, pixel: 0.5 });
    for (let i = 0; i < 300; i++) {
      const x = 620 * Math.sin(i * 0.56);
      r.setPointer(x, 117);
      r.update(1 / 60);
      rig.pose(advance(1 / 60, r, hard, x, 117));
      for (const joint of rig.joints) {
        stretch = Math.max(stretch, Math.abs(joint.matrix.determinant() - 1));
        const parent = rig.joints[joint.parent ?? -1];
        if (!parent) continue;
        const a = joint.pivot.clone().applyMatrix4(joint.matrix);
        const b = joint.pivot.clone().applyMatrix4(parent.matrix);
        gap = Math.max(gap, a.distanceTo(b));
      }
    }
  }
  expect(gap).toBeLessThan(1e-9);
  expect(stretch).toBeLessThan(1e-9);
  expect(cords.every((c) => c.joint !== undefined)).toBe(true);
  for (const [index, joint] of rig.joints.entries()) {
    if (joint.motion === "pendant")
      expect(cords.filter((c) => c.joint === index).length).toBeGreaterThan(7);
  }
});

it("one broad bow stays on its reflection and introduces no sharp bend", () => {
  const threads = loom(variation(7))
    .filter((c) => c.layer === "filament" && c.pool !== undefined)
    .flatMap(spin);
  const r = startReactions();
  const step = breeze(0);
  let maxBend = 0,
    maxGap = 0;
  const prev = new Vector3(),
    next = new Vector3();
  for (let i = 0; i < 120; i++) {
    const x = -225 + 440 * Math.sin(i / 8);
    r.setPointer(x, 155);
    r.update(1 / 60);
    const a = step(1 / 60, r, hard, x, 155);
    for (const thread of threads) {
      brush(thread, a, hard);
      const bow = wave(thread, a, hard);
      const {
        samples,
        contact,
        cord: { pool },
      } = thread;
      if (!contact || !pool) throw Error("missing pool");
      for (const s of samples) poseLoom(thread, s, a, bow);
      maxGap = Math.max(
        maxGap,
        Math.abs(contact.p.x - pool.x - a.camera * depthAt(pool.y)),
        Math.abs(contact.p.y - pool.y),
      );
      for (let k = 1; k < samples.length - 1; k++) {
        const left = samples[k - 1],
          right = samples[k + 1],
          here = samples[k];
        if (!left || !right || !here) continue;
        const turn = prev.subVectors(here.p, left.p).angleTo(next.subVectors(right.p, here.p));
        const rest = prev
          .subVectors(here.origin, left.origin)
          .angleTo(next.subVectors(right.origin, here.origin));
        maxBend = Math.max(maxBend, (Math.abs(turn - rest) * 180) / Math.PI);
      }
    }
  }
  expect(maxGap).toBeLessThan(1e-8);
  expect(maxBend).toBeLessThan(3);
});

it("turning the camera off leaves wind, contact and direct brushing live", () => {
  const step = breeze(1);
  const r = startReactions();
  const locked = { ...look, parallax: 0 };
  for (let i = 0; i < 120; i++) {
    r.setPointer(525 + i, 132);
    r.update(1 / 60);
    const a = step(1 / 60, r, locked, i * 3, 132);
    expect(a.camera).toBe(0);
    if (i > 5) expect(a.push).toBeGreaterThan(0);
    expect(a.force).toBeGreaterThan(0);
  }
});

it("the belly unfurls under a gust and the links keep their length", () => {
  const { rig } = knot(variation(7));
  rig.fit({ sx: 1, sy: 1, pixel: 0.5, hem: 0 });
  const links = rig.joints.filter((j) => j.motion === "tip");
  const step = breeze(1);
  const r = startReactions();
  const endpoint = (wind: number) => {
    for (let i = 0; i < 180; i++) rig.pose(step(1 / 60, r, { ...look, wind }, 0, 0));
    let length = 0;
    const path = links.map((j) => {
      if (!j.link) throw Error("missing link");
      const end = new Vector3(...j.link.end).applyMatrix4(j.matrix);
      length += end.distanceTo(j.pivot.clone().applyMatrix4(j.matrix));
      return end;
    });
    const tip = path.at(-1),
      mid = path[Math.floor(path.length / 2)];
    if (!tip || !mid) throw Error("missing tail");
    return { length, tip, chord: tip.distanceTo(mid) };
  };
  const calm = endpoint(0),
    lifted = endpoint(2);
  expect(lifted.length).toBeCloseTo(calm.length, 7);
  expect(calm.tip.y - lifted.tip.y).toBeGreaterThan(100);
  expect(Math.abs(calm.chord - lifted.chord)).toBeGreaterThan(0.4);
});

it("a free weight trails the moving thread, without a pool", () => {
  const ends = loom(variation(7))
    .filter((c) => c.drop !== undefined)
    .flatMap(spin);
  const r = startReactions();
  const air = breeze(0)(0, r, look, 0, 0);
  for (const thread of ends) {
    expect(thread.cord.pool).toBeUndefined();
    expect(thread.contact).toBeUndefined();
    const last = thread.samples.at(-1);
    if (!last) throw Error("missing end");
    expect(last.origin.y).toBeLessThan(215);
    thread.strikes.push({ distance: 0, at: 0, strength: 1 });
    air.now = 0.13;
    expect(wave(thread, air, look)).toBeGreaterThan(0);
    expect(thread.flex).toBeGreaterThan(0);
    air.now = 2.7;
    expect(wave(thread, air, look)).toBeLessThan(0.02);
  }
});

it("a deliberate wind change at speed zero reposes the held frame once", () => {
  const { rig } = knot(variation(7));
  rig.fit({ sx: 1, sy: 1, hem: 0, pixel: 1 });
  const r = startReactions(),
    step = breeze(0);
  const section = rig.joints.find((j) => j.motion === "tip" && j.link?.t === 1);
  if (!section) throw Error("missing braid end");
  rig.pose(step(0.04, r, look, 0, 0));
  const lifted = section.matrix.clone();
  const calm = { ...look, wind: 0 };
  const still = step(0, r, calm, 0, 0);
  rig.pose(still);
  expect(still.force).toBe(0);
  expect(section.matrix.equals(lifted)).toBe(false);
  const held = section.matrix.clone();
  rig.pose(step(0, r, calm, 0, 0));
  expect(section.matrix.equals(held)).toBe(true);
});
