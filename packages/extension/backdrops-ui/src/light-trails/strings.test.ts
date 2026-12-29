import { describe, expect, it } from "vitest";
import { seededRng } from "../scene/rng";
import { FIRST, NODES, SPACING, layoutLanes } from "./lanes";
import { rayStrings, type Touch } from "./strings";
import { layoutStrands } from "./trails";

const fibres = layoutStrands(seededRng(7)).flatMap((strand) => strand.fibres);
const lanes = layoutLanes();
const untouched: Touch = { pointer: null, strength: 1, time: 0, fan: 1 };
type Rays = ReturnType<typeof rayStrings>;

/** What a ray holds, node by node: how far it is bent (0), or its glint (1). */
const row = ({ state }: Rays, ray: number, value: 0 | 1) =>
  Array.from({ length: NODES }, (_, i) => state[(ray * NODES + i) * 2 + value] ?? 0);
const most = (values: readonly number[]) => Math.max(...values.map(Math.abs));
const bends = (rays: Rays) => fibres.map((_, ray) => most(row(rays, ray, 0)));

/** Down across the sweep at `x` from `top` to `bottom` in `over` seconds, then still, for `seconds` in all; how far each ray ever came. */
function stroke(
  { over, seconds, dt = 1 / 60 }: { over: number; seconds: number; dt?: number },
  touch: Partial<Touch> = {},
  [top, bottom]: readonly [number, number] = [0.45, -0.4],
) {
  const rays = rayStrings(fibres, lanes);
  const peak = fibres.map(() => 0);
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    const y = top + (bottom - top) * Math.min(1, (t + dt) / over);
    rays.advance(dt, { ...untouched, pointer: { x: -0.4, y }, ...touch });
    bends(rays).forEach((bend, ray) => {
      peak[ray] = Math.max(peak[ray] ?? 0, bend);
    });
  }
  return { rays, peak };
}

describe("a stroke across the rays", () => {
  it("plucks each it crosses to a reach of its own, as far slowly as in a flick", () => {
    const [slow, flick] = [
      stroke({ over: 1.2, seconds: 1.5 }).peak,
      stroke({ over: 0.12, seconds: 0.4 }).peak,
    ];
    const crossed = fibres.flatMap((_, ray) => ((slow[ray] ?? 0) > 0.01 ? [ray] : []));
    expect(crossed.length).toBeGreaterThan(8);
    for (const ray of crossed) {
      expect(slow[ray]).toBeLessThan(0.094);
      expect(flick[ray]).toBeGreaterThan((slow[ray] ?? 0) * 0.5);
      expect(flick[ray]).toBeLessThan((slow[ray] ?? 0) * 1.5);
    }
    expect(new Set(crossed.map((ray) => slow[ray]?.toFixed(3))).size).toBeGreaterThan(5);
  });

  it("leaves the next ray of the same trail alone until it gets there", () => {
    const main = fibres.flatMap(({ trail }, ray) => (trail === "main" ? [ray] : []));
    const { peak } = stroke({ over: 0.5, seconds: 0.5 }, {}, [0.3, 0.085]);
    const came = main.filter((ray) => (peak[ray] ?? 0) > 0);
    expect(came.length).toBeGreaterThan(0);
    expect(came.length).toBeLessThan(main.length);
  });

  it("pulls a ray only close by", () => {
    const { rays } = stroke({ over: 0.12, seconds: 0.15 });
    const ray = bends(rays).reduce((best, bend, i, all) => (bend > (all[best] ?? 0) ? i : best), 0);
    const bend = row(rays, ray, 0);
    const at = bend.findIndex((v) => Math.abs(v) === most(bend));
    const far = bend.filter((_, i) => Math.abs(i - at) * SPACING > 0.7);
    expect(most(far)).toBeLessThan(most(bend) * 0.1);
  });

  it("bends them the same at 8 ms a frame and at 33 ms", () => {
    const [fine, coarse] = [120, 30].map((rate) =>
      bends(stroke({ over: 0.3, seconds: 0.4, dt: 1 / rate }).rays),
    );
    fine?.forEach((bend, ray) => {
      expect(Math.abs(bend - (coarse?.[ray] ?? 0))).toBeLessThan(0.004);
    });
  });

  it("is over in three seconds, though the pointer stays", () => {
    const { rays } = stroke({ over: 0.3, seconds: 5 });
    expect(rays.advance(1 / 60, untouched)).toBe(false);
    expect(most([...rays.state])).toBe(0);
  });

  it("lets them go each at a moment of its own, however fast it was", () => {
    const rays = rayStrings(fibres, lanes);
    const gone = new Map<number, number>();
    for (let i = 0; i < 30; i++) {
      const y = 0.45 - 0.85 * Math.min(1, i / 6);
      rays.advance(1 / 60, { ...untouched, pointer: { x: -0.4, y } });
      fibres.forEach((_, ray) => {
        if (!gone.has(ray) && most(row(rays, ray, 1)) > 0) gone.set(ray, i);
      });
    }
    expect(new Set(gone.values()).size).toBeGreaterThan(5);
  });

  it("bends them round, with no corner where they were held", () => {
    const { rays } = stroke({ over: 0.12, seconds: 0.2 });
    fibres.forEach(({ from, to, fade }, ray) => {
      const bend = row(rays, ray, 0);
      // Where a ray has faded out, so has any corner in it.
      const lit = (i: number) => {
        const s = FIRST + i * SPACING;
        return Math.max(0, Math.min(1, (s - from) / fade, (to - s) / fade));
      };
      const corners = bend.map(
        (v, i) => lit(i) * ((bend[i - 1] ?? 0) + (bend[i + 1] ?? 0) - 2 * v),
      );
      expect(most(corners)).toBeLessThan(most(bend) * 0.35 + 1e-6);
    });
  });

  it("does nothing on arriving, or with the pluck at zero", () => {
    expect(most(stroke({ over: 1, seconds: 0.5 }, {}, [0.1, 0.1]).peak)).toBe(0);
    expect(most(stroke({ over: 0.3, seconds: 0.5 }, { strength: 0 }).peak)).toBe(0);
  });
});

describe("a ray let go", () => {
  it("sends a glint down itself and no other", () => {
    const { rays, peak } = stroke({ over: 0.2, seconds: 0.25 });
    const lit = () => fibres.map((_, ray) => row(rays, ray, 1));
    const places = lit().map((glint) => glint.indexOf(most(glint)));
    for (let i = 0; i < 20; i++) rays.advance(1 / 60, untouched);
    lit().forEach((glint, ray) => {
      if (peak[ray] === 0) expect(most(glint)).toBe(0);
      else if (most(glint) > 0.05)
        expect(FIRST + glint.indexOf(most(glint)) * SPACING).toBeGreaterThan(
          FIRST + (places[ray] ?? 0) * SPACING + 0.2,
        );
    });
  });

  it("springs back at once when the pointer leaves with it", () => {
    const { rays } = stroke({ over: 1, seconds: 1 }, {}, [0.3, 0.155]);
    const before = most(bends(rays));
    for (let i = 0; i < 120; i++) rays.advance(1 / 60, untouched);
    expect(before).toBeGreaterThan(0.004);
    expect(most(bends(rays))).toBeLessThan(before * 0.05);
  });
});
