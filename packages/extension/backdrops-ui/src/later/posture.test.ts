import { describe, expect, it } from "vitest";
import { DOWN, NAMES, walksOf, WHO, type Someone, type Who } from "./clock";
import { facing as faces, nowAt, PACE, RINGS, STRETCH } from "./plan";
import { BUILD, posture, type Limb } from "./posture";
import { lineAt } from "./timetable";

/** The two who came to meet. */
const BOTH = ["her", "him"] as const;
/** A fortieth of a second, in hours: about as far as one frame is from the next. */
const STEP = PACE / 40;
const hours = (from: number, to: number, step = STEP) =>
  Array.from({ length: Math.floor((to - from) / step) }, (_, i) => from + i * step);

/** How far two places are from each other, along and up. */
const far = (
  [ax, ay]: readonly [number, number, ...number[]],
  [bx, by]: readonly [number, number, ...number[]],
) => Math.hypot(ax - bx, ay - by);
const held = (name: Who, hour: number) => posture(BUILD[name], WHO[name](hour), 0, 0);

/** Which way one of them is turned: along the deck, and toward the eye. */
const facing = (name: Who, hour: number) => {
  const { way } = WHO[name](hour);
  return [Math.cos(way), Math.sin(way)] as const;
};

/** A walk of somebody's that is as long as a few strides and told from its first step to its last. */
const longest = (name: Who) => {
  const [first, ...rest] = walksOf(name);
  if (!first) throw new Error(`${name} goes nowhere`);
  return rest.reduce((most, walk) => (walk.over > most.over ? walk : most), first);
};

describe("everybody on the deck", () => {
  it("has done with one walk before the next", () => {
    for (const name of NAMES) {
      let done = -Infinity;
      for (const { at, over } of walksOf(name)) {
        expect(at, name).toBeGreaterThan(done);
        done = at + over;
      }
    }
  });

  it("move and never jump, from when they come to when they go", () => {
    for (const name of NAMES) {
      let was: Someone | null = null;
      const most = { gone: 0, turned: 0 };
      for (const hour of hours(13.3, 23.5)) {
        const now = WHO[name](hour);
        if (was !== null && was.here && now.here) {
          most.gone = Math.max(most.gone, far(was.place, now.place));
          most.turned = Math.max(most.turned, Math.abs(was.way - now.way));
        }
        was = now;
      }
      expect(most.gone, name).toBeLessThan(0.06);
      expect(most.turned, name).toBeLessThan(0.1);
    }
  });

  it("turn to each other as they meet, and sit side by side", () => {
    // He is to the left of her.
    expect(WHO.him(17.1).place[0]).toBeLessThan(WHO.her(17.1).place[0]);
    expect(facing("him", 17.1)[0]).toBeGreaterThan(0.9);
    expect(facing("her", 17.1)[0]).toBeLessThan(-0.9);
    // On the bench they look out over the water, toward the eye.
    for (const name of BOTH) expect(facing(name, 19)[1], name).toBeGreaterThan(0.9);
  });

  it("go aboard before they are gone, and the doors shut on them", () => {
    for (const name of BOTH) {
      const last = WHO[name](21.3449);
      expect(last.here).toBe(true);
      // Past the side of the train, which stands with its doors shut.
      expect(last.place[0]).toBeLessThan(-5.2);
      expect(lineAt(21.3449).open).toBeLessThan(0.001);
      expect(WHO[name](21.35).here).toBe(false);
    }
    // He is in the train he comes by before its doors open.
    expect(WHO.him(16.856).place[0]).toBeLessThan(-5.2);
    expect(lineAt(16.856).open).toBeLessThan(0.001);
  });

  it("leave a foot that is down where it was put", () => {
    for (const name of NAMES) {
      const { at: since, over, from, to } = longest(name);
      const way = [(to[0] - from[0]) / far(from, to), (to[1] - from[1]) / far(from, to)] as const;
      for (const i of [0, 1] as const) {
        let was: { readonly at: number; readonly through: number } | null = null;
        for (const hour of hours(since, since + over)) {
          const who = WHO[name](hour);
          const { stands, through } = who.treads[i];
          const at = (who.place[0] - from[0]) * way[0] + (who.place[1] - from[1]) * way[1] + stands;
          if (was && through < DOWN && through >= was.through) {
            expect(Math.abs(at - was.at), `${name} at ${hour}`).toBeLessThan(1e-6);
          }
          was = { at, through };
        }
      }
    }
  });

  it("do not walk in step", () => {
    const apart = hours(20.81, 20.95).map((hour) => {
      const turns = (WHO.her(hour).turn - WHO.him(hour).turn) / (Math.PI * 2);
      return ((turns % 1) + 1) % 1;
    });
    // Over one walk together their strides come to lie every way to each other.
    expect(Math.max(...apart) - Math.min(...apart)).toBeGreaterThan(0.8);
  });

  it("leave her case where she puts it down", () => {
    /** Where it is in the world. */
    const at = (hour: number) => {
      const { place, way } = WHO.her(hour);
      const { held: case_, surge } = held("her", hour);
      const { size } = BUILD.her;
      const [x, z] = [(case_.at[0] + surge) * size, case_.at[2] * size];
      return [
        place[0] + x * Math.cos(way) - z * Math.sin(way),
        place[1] + x * Math.sin(way) + z * Math.cos(way),
      ] as const;
    };
    const down = hours(14.4, 15).find((hour) => WHO.her(hour).load.left);
    if (down === undefined) throw new Error("She never puts it down");
    // From her hand to the deck without a jump, and there it stays as she comes and goes.
    expect(far(at(down - STEP), at(down))).toBeLessThan(0.03);
    for (const hour of hours(down, 20.72, 0.01)) {
      expect(far(at(hour), at(down)), `at ${hour}`).toBeLessThan(0.001);
    }
  });

  it("keep their limbs as long as they are, and their feet on the deck", () => {
    const long = ({ root, bend, end }: Limb) => [far(root, bend), far(bend, end)] as const;
    for (const name of NAMES) {
      const leg = (BUILD[name].hips - 0.075) / 2;
      for (const hour of hours(longest(name).at, longest(name).at + longest(name).over, 0.0005)) {
        const now = held(name, hour);
        if (WHO[name](hour).sit > 0) continue;
        for (const limb of now.legs) {
          const [thigh, shin] = long(limb);
          expect(Math.abs(thigh - leg), `${name} at ${hour}`).toBeLessThan(0.02);
          expect(Math.abs(shin - leg), `${name} at ${hour}`).toBeLessThan(0.02);
          expect(limb.end[1]).toBeGreaterThan(0.07);
          // A knee bends forward.
          expect(limb.bend[0]).toBeGreaterThan(limb.end[0] / 2 - 0.02);
        }
      }
    }
  });

  it("step as far as people of their size do", () => {
    for (const name of NAMES) {
      const { at, over } = longest(name);
      // At their pace: past the first strides, and before the last.
      const strides = hours(at + over * 0.3, at + over * 0.7).flatMap((hour) => {
        const { stands, next, through } = WHO[name](hour).treads[0];
        return through < 0.3 ? [(next - stands) / BUILD[name].size] : [];
      });
      expect(Math.min(...strides)).toBeGreaterThan(0.85);
      expect(Math.max(...strides)).toBeLessThan(1.45);
    }
  });

  it("are seen twice, as they are and as they will be", () => {
    const gate = RINGS[1];
    if (!gate) throw new Error("no gate stands in the deck");
    const [nx, , nz] = faces(gate.yaw, gate.pitch);
    /** Whether somebody is on the deck at an hour, on this side of the gate or beyond it. */
    const on = (name: Who, hour: number, beyond: boolean) => {
      const { here, place } = WHO[name](hour);
      const off = (place[0] - gate.x) * nx + (place[1] - gate.z) * nz;
      return here && off < 0 === beyond;
    };
    const twice = (dark: boolean) => {
      const seen = Array.from({ length: STRETCH }, (_, t) => nowAt(t, dark).hour);
      const both = seen.filter((hour) =>
        NAMES.some((name) => on(name, hour, false) && on(name, hour + 1, true)),
      );
      return both.length / seen.length;
    };
    expect(twice(false)).toBeGreaterThan(0.93);
    // The dark page has the last train, which they take once and for all.
    expect(twice(true)).toBeGreaterThan(0.68);
  });

  it("wave to themselves, and wave back an hour on", () => {
    for (const name of NAMES) {
      const waves = (hour: number) => {
        const { act } = WHO[name](hour);
        return act.name === "wave" && act.much > 0.9;
      };
      const atGate = hours(15, 21, 0.01).filter((hour) => {
        const { place } = WHO[name](hour);
        return waves(hour) && place[0] > 8.5 && place[0] < 11;
      });
      expect(atGate.length, name).toBeGreaterThan(10);
      const back = atGate.filter((hour) => waves(hour + 1) && facing(name, hour + 1)[0] < -0.9);
      expect(back.length / atGate.length, name).toBeGreaterThan(0.6);
    }
  });
});
