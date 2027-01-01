import { expect, it } from "vitest";
import { seededRng } from "../scene/rng";
import { cloudSea, cluster, CROWN, heap, ordersSeen, SEA } from "./billows";

it("draws a billow to the order that can be told apart, from itself alone to all it carries", () => {
  const all = cluster(seededRng(1)).length;
  const sizes = [0.1, 1, 2, 4, 8, 16, 32, 64];
  const orders = sizes.map(ordersSeen);
  expect(orders[0]).toBe(1);
  expect(orders.at(-1)).toBe(all);
  for (const [i, order] of orders.entries())
    expect(order).toBeGreaterThanOrEqual(orders[i - 1] ?? 1);
});

it("keeps the sea's towers as low as the sea is drawn, or a side of one would stand there without its top", () => {
  /** A cloud's half width against its width, and how far a billow's own small ones stand out of it. */
  const [half, out] = [0.47, 1.3];
  for (let seed = 1; seed < 60; seed++) {
    for (const { y, r } of heap("tower", seededRng(seed))) {
      expect((y + r * out) * half * 1.06).toBeLessThan(CROWN);
    }
    for (const { kind, foot, width } of cloudSea(seededRng(seed))) {
      if (kind === "tower") expect(foot + width * CROWN).toBeLessThan(SEA.over + 0.031);
    }
  }
});
