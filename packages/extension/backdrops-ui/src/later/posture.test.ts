import { describe, expect, it } from "vitest";
import { DOWN, WHO, type Someone } from "./clock";
import { BUILD, LARGE, posture, type Limb } from "./posture";
import { lineAt } from "./timetable";

const NAMES = ["her", "him"] as const;
/** A few thousandths of an hour: less than a frame, at any pace the picture keeps. */
const STEP = 0.0002;
const hours = (from: number, to: number, step = STEP) =>
  Array.from({ length: Math.floor((to - from) / step) }, (_, i) => from + i * step);

/** How far two places are from each other, along and up. */
const far = (
  [ax, ay]: readonly [number, number, ...number[]],
  [bx, by]: readonly [number, number, ...number[]],
) => Math.hypot(ax - bx, ay - by);
const held = (name: (typeof NAMES)[number], hour: number) =>
  posture(BUILD[name], WHO[name](hour), 0, 0);

/** Which way one of them is turned: along the deck, and toward the eye. */
const facing = (name: (typeof NAMES)[number], hour: number) => {
  const { way } = WHO[name](hour);
  return [Math.cos(way), Math.sin(way)] as const;
};

describe("the two of them", () => {
  it("move and never jump, from when they come to when they go", () => {
    for (const name of NAMES) {
      let was: Someone | null = null;
      for (const hour of hours(13.2, 20.4)) {
        const now = WHO[name](hour);
        if (was !== null && was.here && now.here) {
          expect(far(was.place, now.place), `${name} at ${hour}`).toBeLessThan(0.06);
          expect(Math.abs(was.way - now.way), `${name} at ${hour}`).toBeLessThan(0.1);
        }
        was = now;
      }
    }
  });

  it("turn to each other as they meet, and sit side by side", () => {
    // He is to the left of her.
    expect(WHO.him(17.25).place[0]).toBeLessThan(WHO.her(17.25).place[0]);
    expect(facing("him", 17.25)[0]).toBeGreaterThan(0.9);
    expect(facing("her", 17.25)[0]).toBeLessThan(-0.9);
    // On the bench they look out over the water, toward the eye.
    for (const name of NAMES) expect(facing(name, 18.5)[1], name).toBeGreaterThan(0.9);
  });

  it("go aboard before they are gone, and the doors shut on them", () => {
    for (const name of NAMES) {
      const last = WHO[name](20.2999);
      expect(last.here).toBe(true);
      // Past the side of the train, which stands with its doors shut.
      expect(last.place[0]).toBeLessThan(-5.2);
      expect(lineAt(20.2999).open).toBeLessThan(0.001);
      expect(WHO[name](20.31).here).toBe(false);
    }
    // He is in the train he comes by before its doors open.
    expect(WHO.him(17.036).place[0]).toBeLessThan(-5.2);
    expect(lineAt(17.036).open).toBeLessThan(0.001);
  });

  it("leave a foot that is down where it was put", () => {
    for (const name of NAMES) {
      for (const i of [0, 1] as const) {
        let was: { readonly at: number; readonly through: number } | null = null;
        for (const hour of hours(17.32, 17.47)) {
          const who = WHO[name](hour);
          const { stands, through } = who.treads[i];
          const at = who.place[0] + stands;
          if (was && through < DOWN && through >= was.through) {
            expect(Math.abs(at - was.at), `${name} at ${hour}`).toBeLessThan(1e-6);
          }
          was = { at, through };
        }
      }
    }
  });

  it("do not walk in step", () => {
    const apart = hours(17.36, 17.46).map((hour) => {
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
      const [x, z] = [(case_.at[0] + surge) * LARGE, case_.at[2] * LARGE];
      return [
        place[0] + x * Math.cos(way) - z * Math.sin(way),
        place[1] + x * Math.sin(way) + z * Math.cos(way),
      ] as const;
    };
    const down = hours(14.4, 15).find((hour) => WHO.her(hour).load.left);
    if (down === undefined) throw new Error("She never puts it down");
    // From her hand to the deck without a jump, and there it stays as she comes and goes.
    expect(far(at(down - STEP), at(down))).toBeLessThan(0.03);
    for (const hour of hours(down, 19.95, 0.01)) {
      expect(far(at(hour), at(down)), `at ${hour}`).toBeLessThan(0.001);
    }
  });

  it("keep their limbs as long as they are, and their feet on the deck", () => {
    const long = ({ root, bend, end }: Limb) => [far(root, bend), far(bend, end)] as const;
    for (const name of NAMES) {
      const leg = (BUILD[name].hips - 0.075) / 2;
      for (const hour of hours(17.1, 17.5, 0.0005)) {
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
      const strides = hours(17.36, 17.46).flatMap((hour) => {
        const { stands, next, through } = WHO[name](hour).treads[0];
        return through < 0.3 ? [(next - stands) / LARGE] : [];
      });
      expect(Math.min(...strides)).toBeGreaterThan(0.85);
      expect(Math.max(...strides)).toBeLessThan(1.45);
    }
  });
});
