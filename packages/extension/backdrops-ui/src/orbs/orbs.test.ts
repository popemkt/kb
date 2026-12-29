import { describe, expect, it } from "vitest";
import { knobFieldId, knobPropValue, knobValues } from "@kb/appearance";
import { GRADIENT_ORBS_KNOBS, ORBS_MOTION, ORBS_SIZE_KNOB } from "@kb/backdrops";
import { anchorIn, framingAt } from "../gpu/framing";
import { smoothstep } from "../scene/math";
import { startReactions } from "../scene/reactions";
import { variation } from "../scene/seed";
import { layoutOrbs, orbContact, orbMotion, orbOptics, orbsLook, placeOrbs } from "./orbs";

const pair = layoutOrbs(variation(7));
const look = orbsLook({});
const rest = { time: 0, x: 0, y: 0, warmth: 0, afterglow: 0, echo: 0 };

function frame(width: number, layout = pair) {
  const composition = framingAt(width, layout.panel, layout.wide);
  const box = { width, height: 360 };
  return { ...anchorIn(composition, box, { left: 0, width }), aspect: width / box.height };
}

const desktop = frame(1060);
const phone = frame(390);

describe("Gradient orbs in the page head", () => {
  it("varies the two paths independently but reproduces a pinned load", () => {
    expect(pair).toEqual(layoutOrbs(variation(7)));
    expect(pair).not.toEqual(layoutOrbs(variation(8)));
    expect(pair.rising.breath).not.toBe(pair.departing.breath);
    for (const path of [pair.rising, pair.departing]) {
      expect(path.breath).toBeGreaterThanOrEqual(8);
      expect(path.breath).toBeLessThanOrEqual(14);
      expect(path.horizontal).toBeGreaterThanOrEqual(20);
      expect(path.vertical).toBeLessThanOrEqual(40);
    }
  });

  it("draws both diagonals, independent placements and sparse through layered views", () => {
    const layouts = Array.from({ length: 128 }, (_, seed) => layoutOrbs(variation(seed + 1)));
    const left = layouts.filter(({ side }) => side < 0);
    expect(left.length).toBeGreaterThan(40);
    expect(left.length).toBeLessThan(88);
    const counts = layouts.map(({ far, foreground }) => far.length + foreground.length);
    expect(new Set(counts)).toEqual(new Set([0, 1, 2, 3, 4]));
    expect(counts.filter((n) => n === 0).length).toBeGreaterThan(12);
    for (const width of [390, 1060, 2660]) {
      const views = layouts.map((paths) => placeOrbs(paths, frame(width, paths), look, rest));
      for (const id of ["rising", "departing"] as const) {
        const xs = views.map((view) => view[id].x);
        const ys = views.map((view) => view[id].y);
        expect(Math.min(...xs)).toBeLessThan(-0.2);
        expect(Math.max(...xs)).toBeGreaterThan(0.2);
        expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(0.08);
      }
    }
  });

  it("keeps the cast on resize and separates the depth planes by motion and pointer travel", () => {
    const paths = layoutOrbs(variation(3));
    const view = (width: number, time: number, x: number, knobs = look) =>
      placeOrbs(paths, frame(width, paths), knobs, { ...rest, time, x });
    const initial = view(1060, 0, 0);
    for (const width of [320, 480, 590, 900, 2660]) {
      const changed = view(width, 0, 0, { ...look, size: 0.65, glow: 1.4 });
      expect(changed.far).toHaveLength(2);
      expect(changed.foreground).toHaveLength(2);
      for (const [i, orb] of changed.foreground.entries()) {
        expect(Math.abs(Math.abs(orb.x) - width / 720)).toBeLessThan(orb.r);
        expect(Math.sign(orb.x)).toBe(Math.sign(initial.foreground[i]?.x ?? 0));
      }
    }
    expect(view(1060, 0, 0)).toEqual(initial);
    const pull = view(1060, 0, 1);
    // Freeze the subjects too. A breathing shoulder can move the foreground aside.
    const fixed = { ...look, drift: 0, breath: 0, flow: 0 };
    const still = view(1060, 33, 1, { ...fixed, pointer: 0 });
    const start = view(1060, 0, 0, fixed);
    for (const id of ["far", "foreground"] as const) {
      expect(still[id]).toEqual(start[id]);
      expect(view(1060, 5, 0)[id]).not.toEqual(initial[id]);
    }
    const shift = (id: "far" | "foreground") =>
      Math.abs((pull[id][0]?.x ?? NaN) - (initial[id][0]?.x ?? NaN));
    const mid = Math.abs(pull.rising.x - initial.rising.x);
    expect(shift("far")).toBeLessThan(mid);
    expect(shift("foreground")).toBeGreaterThan(mid);
  });

  it("keeps the dense foreground off both moving silhouettes", () => {
    const { blur } = orbOptics.foreground;
    let strongest = 0;
    for (const seed of [3, 13, 23, 44, 89, 207, 259, 274]) {
      const paths = layoutOrbs(variation(seed));
      for (const width of [390, 680, 880, 1060, 2660]) {
        const box = frame(width, paths);
        for (let time = 0; time <= 90; time++) {
          const pose = placeOrbs(paths, box, look, { ...rest, time, x: Math.sin(time) });
          for (const front of pose.foreground) {
            for (const body of [pose.rising, pose.departing]) {
              // The point nearest the foreground centre sees the strongest veil.
              const distance = Math.hypot(front.x - body.x, front.y - body.y) - body.r;
              const veil = 1 - smoothstep(1 - blur, 1 + blur, distance / front.r);
              strongest = Math.max(strongest, front.presence * veil);
            }
          }
        }
      }
    }
    expect(strongest).toBeGreaterThan(0.25);
    expect(strongest).toBeLessThan(0.32);
  });

  it("floats both bodies in the opening seconds without losing the departing one", () => {
    const at = (time: number) => placeOrbs(pair, desktop, look, { ...rest, time });
    const start = at(0);
    const path = Array.from({ length: 8 }, (_, i) => at(i + 1));
    for (const id of ["rising", "departing"] as const) {
      const movement = path.map((pose) =>
        Math.hypot(pose[id].x - start[id].x, pose[id].y - start[id].y),
      );
      expect(Math.max(...movement)).toBeGreaterThan(0.035);
    }
    for (const { departing } of path) {
      expect(Math.abs(departing.x - start.departing.x)).toBeLessThan(0.22);
      expect(0.5 - departing.y + departing.r).toBeGreaterThan(0.1);
    }
  });

  it("holds the actual subjects in heights while the distant layer opens into the flank", () => {
    for (const time of [0, 20, 43, 97, 180]) {
      const here = placeOrbs(pair, desktop, look, { ...rest, time });
      const wide = placeOrbs(pair, frame(2660), look, { ...rest, time });
      for (const id of ["rising", "departing"] as const) {
        expect(wide[id].x).toBeCloseTo(here[id].x, 3);
        expect(wide[id].y).toBeCloseTo(here[id].y, 3);
        expect(wide[id].r).toBe(here[id].r);
      }
      expect(here.rising.r).toBeGreaterThan(0.7);
      expect(wide.far[0]?.x).toBeLessThan(here.far[0]?.x ?? -Infinity);
      const narrow = placeOrbs(pair, phone, look, { ...rest, time });
      expect(narrow.rising.r).toBeGreaterThan(0.39);
      expect(narrow.far[0]?.presence).toBeLessThan(here.far[0]?.presence ?? 0);
    }
  });

  it("keeps the lit side in frame and the two bodies distinct at the slider limits", () => {
    const high = Object.fromEntries(Object.values(ORBS_MOTION).map((knob) => [knob.id, knob.max]));
    for (const size of [ORBS_SIZE_KNOB.min, 1, ORBS_SIZE_KNOB.max]) {
      const settings = orbsLook({ ...high, size });
      for (const width of [320, 390, 680, 1060]) {
        let margin = Infinity;
        let lowestTop = Infinity;
        let highestTop = -Infinity;
        let upperVisible = Infinity;
        let separation = Infinity;
        for (let seed = 1; seed <= 16; seed++) {
          const paths = layoutOrbs(variation(seed));
          const anchor = frame(width, paths);
          for (let time = 0; time < 200; time += 3.73) {
            const { rising: a, departing: b } = placeOrbs(paths, anchor, settings, {
              ...rest,
              time,
              x: Math.cos(time),
              y: 0.76 * Math.sin(time),
              warmth: 0.8,
            });
            margin = Math.min(margin, anchor.aspect / 2 - (a.x + a.r * a.lightX));
            lowestTop = Math.min(lowestTop, a.y + a.r);
            highestTop = Math.max(highestTop, a.y + a.r);
            upperVisible = Math.min(
              upperVisible,
              b.r - Math.hypot(Math.max(0, Math.abs(b.x) - anchor.aspect / 2), b.y - 0.5),
            );
            separation = Math.min(separation, Math.hypot(a.x - b.x, a.y - b.y) / (a.r + b.r));
          }
        }
        expect(margin).toBeGreaterThan(0);
        expect(highestTop).toBeLessThan(0.41);
        expect(lowestTop).toBeGreaterThan(-0.13);
        expect(upperVisible).toBeGreaterThan(0);
        expect(separation).toBeGreaterThan(1.04);
      }
    }
  });

  it("breathes about each rest radius without carrying the centres along", () => {
    for (const id of ["rising", "departing"] as const) {
      const still = placeOrbs(pair, desktop, { ...look, breath: 0 }, rest)[id].r;
      const sizes = Array.from(
        { length: 100 },
        (_, time) => placeOrbs(pair, desktop, look, { ...rest, time })[id].r / still,
      );
      expect(Math.max(...sizes)).toBeGreaterThan(1.02);
      expect(Math.max(...sizes)).toBeLessThan(1.04);
      expect(Math.min(...sizes)).toBeLessThan(0.98);
      expect(Math.min(...sizes)).toBeGreaterThan(0.96);
    }
  });

  it("links the light only as the limbs approach and lets go as they part", () => {
    const at = (time: number, bridge = 1) =>
      placeOrbs(pair, phone, { ...look, bridge }, { ...rest, time });
    const strengths = Array.from({ length: 120 }, (_, t) => at(t).bridge);
    const wide = Array.from(
      { length: 120 },
      (_, time) => placeOrbs(pair, desktop, look, { ...rest, time }).bridge,
    );
    expect(Math.min(...wide)).toBeLessThan(0.05);
    expect(Math.max(...wide)).toBeGreaterThan(0.6);
    expect(Math.min(...strengths)).toBeLessThan(0.35);
    expect(placeOrbs(pair, desktop, { ...look, size: 0.6 }, rest).bridge).toBe(0);
    expect(Math.max(...strengths)).toBeGreaterThan(0.7);
    expect(at(3, 0).bridge).toBe(0);
    expect(at(3, 2).bridge).toBeCloseTo(2 * at(3).bridge, 8);
    expect(at(3, 0).rising).toEqual(at(3, 2).rising);
  });
});

describe("Pressure on an orb", () => {
  const orb = { x: 2, y: -1, r: 0.5 };
  const rim = { x: 2, y: -0.5 };
  const face = { x: 2.125, y: -0.875 };

  it("keeps a face press under the brush and lets its neighbours follow", () => {
    const press = orbContact();
    const patch = press(1 / 30, orb, face, 1, look);
    expect(patch.x).toBeCloseTo(0.25);
    expect(patch.y).toBeCloseTo(0.25);
    expect(patch.depth).toBeGreaterThan(patch.displaced);
    expect(patch.displaced).toBeGreaterThan(0);
    const held = press(0.5, orb, rim, 1, look);
    expect(held.x).toBeCloseTo(0);
    expect(held.y).toBeCloseTo(1);
    expect(held.depth).toBeGreaterThan(0.1);
    expect(press(0, orb, face, 1, look)).toEqual(held);
    expect(press(0.1, orb, null, 0, look).y).toBe(held.y);
  });

  it("reaches past the edge, respects calm and bounds both brush and tap pressure", () => {
    const depth = (y: number, force: number, squish: number) =>
      orbContact()(0.25, orb, { ...rim, y }, force, { ...look, squish }).depth;
    expect(depth(-0.425, 1, 1)).toBeGreaterThan(0.03);
    expect(depth(0, 1, 1)).toBe(0);
    expect(depth(rim.y, 0, 1)).toBe(0);
    expect(depth(rim.y, 1, 0)).toBe(0);
    expect(depth(rim.y, 1.45, 2)).toBeLessThan(0.25);
    expect(depth(rim.y, 1.45, 1)).toBeGreaterThan(depth(rim.y, 1, 1));
    const press = orbContact();
    expect(press(0, orb, rim, 1, look).depth).toBe(0);
    press(0.5, orb, rim, 1, look);
    expect(Math.abs(press(2, orb, rim, 0, look).depth)).toBeLessThan(0.001);
  });

  it("springs back once at the same pace across frame rates and damps fully at zero Rebound", () => {
    const release = (hz: number, rebound: number) => {
      const press = orbContact();
      const settings = { ...look, rebound };
      const hold = press(1, orb, rim, 1, settings);
      return Array.from(
        { length: hz },
        () => press(1 / hz, orb, null, 0, settings).depth / hold.depth,
      );
    };
    const slow = release(30, 1);
    const fast = release(120, 1);
    for (const [i, value] of slow.entries()) {
      expect(value).toBeCloseTo(fast[i * 4 + 3] ?? NaN, 6);
    }
    expect(slow[5]).toBeGreaterThan(0);
    expect(slow[8]).toBeLessThan(0);
    expect(Math.min(...slow)).toBeGreaterThan(-0.25);
    expect(Math.min(...slow)).toBeLessThan(-0.13);
    expect(Math.max(...slow.slice(21).map(Math.abs))).toBeLessThan(0.05);
    expect(Math.min(...release(30, 0))).toBeGreaterThan(0);
    expect(Math.min(...release(30, 2))).toBeLessThan(Math.min(...slow));
  });
});

function track(hz: number) {
  const reactions = startReactions();
  const advance = orbMotion();
  const step = () => {
    reactions.update(1 / hz);
    return advance(1 / hz, reactions, { x: 4, y: 0.3 });
  };
  reactions.setPointer(1300, 70);
  reactions.write();
  const frames = Array.from({ length: hz * 2 }, step);
  reactions.clearPointer();
  const released = Array.from({ length: hz * 3 }, step).at(-1);
  return { frames, released };
}

describe("Studio and activity", () => {
  it("reads each field from its own graph value without changing any other setting", () => {
    const holder = "sys.backdrop.backdrops.gradient-orbs";
    for (const [name, knob] of Object.entries(ORBS_MOTION)) {
      expect(GRADIENT_ORBS_KNOBS).toContain(knob);
      const field = knobFieldId(holder, knob.id);
      for (const v of [0, 0.65, 2, 80]) {
        const property = knobPropValue(knob, field, v);
        if (property === null) throw new Error("missing numeric property");
        const values = knobValues(GRADIENT_ORBS_KNOBS, holder, { [field]: [property] });
        expect(orbsLook(values)).toEqual({ ...look, [name]: Math.min(v, knob.max) });
      }
    }
    expect(orbsLook({ hue: 30 }).hue).toBeCloseTo(Math.PI / 6);
    expect(orbsLook({ glow: 1.5 }).glow).toBe(1.5);
  });

  it("turns off drift, breathing, colour evolution and travelling light separately", () => {
    const a = placeOrbs(pair, desktop, look, rest);
    const b = placeOrbs(pair, desktop, look, { ...rest, time: 8 });
    expect(a.rising.x).not.toBeCloseTo(b.rising.x, 3);
    expect(a.rising.lightX).not.toBeCloseTo(b.rising.lightX, 3);
    expect(a.hue).not.toBeCloseTo(b.hue, 3);
    const zero = orbsLook({ drift: 0, breathing: 0, "colour-shift": 0, "light-flow": 0 });
    const held = placeOrbs(pair, desktop, zero, rest);
    const later = placeOrbs(pair, desktop, zero, { ...rest, time: 86 });
    expect(held.rising).toEqual(later.rising);
    expect(held.departing).toEqual(later.departing);
    expect(held.hue).toBe(later.hue);
    expect(held.current).not.toBe(later.current);
  });

  it("eases the pointer in, shifts the nearest orb most and recovers within three seconds", () => {
    const { frames, released } = track(30);
    const held = frames.at(-1);
    if (!held || !released) throw new Error("no frames");
    expect(frames[0]?.x).toBeLessThan(held.x * 0.2);
    expect(held.x).toBeGreaterThan(0.9);
    expect(released.x).toBeLessThan(0.005);
    const pulled = placeOrbs(pair, desktop, look, held);
    const free = placeOrbs(pair, desktop, { ...look, pointer: 0 }, held);
    const shift = (id: "rising" | "departing") => Math.abs(pulled[id].x - free[id].x);
    expect(shift("rising")).toBeGreaterThan(shift("departing"));
    expect(shift("departing")).toBeGreaterThan(
      Math.abs((pulled.far[0]?.x ?? NaN) - (free.far[0]?.x ?? NaN)),
    );
    expect(shift("rising")).toBeLessThan(pulled.rising.r * 0.1);
    expect(pulled.rising.lightY).not.toBeCloseTo(free.rising.lightY, 2);
  });

  it("carries a write from the source into the air and on to the opposite limb", () => {
    const { frames, released } = track(120);
    const peak = (key: "warmth" | "afterglow" | "echo") => {
      const values = frames.map((f) => f[key]);
      return values.indexOf(Math.max(...values));
    };
    expect(peak("warmth")).toBeLessThan(peak("afterglow"));
    expect(peak("afterglow")).toBeLessThan(peak("echo"));
    expect(released?.warmth).toBeLessThan(0.05);
    const lit = frames[peak("warmth")];
    if (!lit) throw new Error("no pulse");
    const off = placeOrbs(pair, desktop, { ...look, pulse: 0 }, lit);
    expect(off.warmth + off.afterglow + off.echo).toBe(0);
    expect(placeOrbs(pair, desktop, look, lit).rising.r).toBeGreaterThan(off.rising.r);
  });

  it("holds under reduced motion and settles through typing, including the first write", () => {
    const reactions = startReactions();
    const step = orbMotion();
    reactions.setPointer(320, 110);
    expect(step(0, reactions, { x: 1, y: 0 })).toEqual(rest);
    const frames = Array.from({ length: 720 }, (_, i) => {
      // A keystroke delivers its write before the new editing state.
      if (i < 480 && i % 8 === 0) reactions.write();
      reactions.setEditing(i < 480);
      reactions.update(1 / 60);
      return step(1 / 60, reactions, { x: 1, y: 0 });
    });
    expect(Math.max(...frames.map((f) => f.warmth))).toBe(0);
    expect(frames[479]?.time).toBeLessThan(2);
    expect(frames[479]?.x).toBeLessThan(0.03);
    expect(frames.at(-1)?.time).toBeGreaterThan(4);
    expect(frames.at(-1)?.x).toBeGreaterThan(0.6);
  });

  it("keeps the same trajectory at 30 and 120 Hz", () => {
    const slow = track(30).frames;
    const fast = track(120).frames;
    for (const n of [15, 30, 45, 60]) {
      const a = slow[n - 1],
        b = fast[n * 4 - 1];
      if (!a || !b) throw new Error("missing frame");
      const pose = (m: typeof rest) => placeOrbs(pair, desktop, look, m).rising;
      const x = pose(a),
        y = pose(b);
      expect(Math.hypot(x.x - y.x, x.y - y.y)).toBeLessThan(x.r * 0.02);
      expect(Math.abs(x.r - y.r)).toBeLessThan(x.r * 0.02);
      expect(Math.abs(x.lightX - y.lightX)).toBeLessThan(0.02);
    }
  });
});
