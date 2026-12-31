import { describe, expect, it } from "vitest";
import { variation } from "../scene/seed";
import { ambient, type AmbientTable } from "./ambient";

type Kind = "often" | "seldom";
const TABLE: AmbientTable<Kind> = {
  often: { gap: [24, 75], lasts: 3 },
  seldom: { gap: [55, 110], lasts: 21 },
};

/** The sky's events over ten minutes for `seed`. */
function eventsOf(seed: number) {
  const sky = ambient(TABLE, variation(seed).stream, 0);
  const out: string[] = [];
  for (let t = 0; t < 600; t += 0.5) {
    for (const h of Object.values(sky.at(t))) out.push(`${h.kind}@${h.at.toFixed(3)}`);
  }
  return out;
}

describe("ambient", () => {
  it("comes rarely: each kind about as often as its gaps allow over an hour", () => {
    const sky = ambient(TABLE, variation(9).stream, 0);
    const seen = new Map<Kind, Set<number>>();
    for (let t = 0; t < 3600; t += 1 / 30) {
      for (const happening of Object.values(sky.at(t))) {
        const set = seen.get(happening.kind) ?? new Set<number>();
        set.add(happening.at);
        seen.set(happening.kind, set);
      }
    }
    for (const kind of ["often", "seldom"] as const) {
      const { gap, lasts } = TABLE[kind];
      const count = seen.get(kind)?.size ?? 0;
      expect(count).toBeGreaterThanOrEqual(Math.floor(3600 / (gap[1] + lasts)) - 1);
      expect(count).toBeLessThanOrEqual(Math.ceil(3600 / (gap[0] + lasts)) + 1);
    }
  });

  it("is the same sky for the same seed", () => {
    expect(eventsOf(3)).toEqual(eventsOf(3));
    expect(eventsOf(3)).not.toEqual(eventsOf(4));
  });
});
