import { expect, it } from "vitest";
import { seededRng } from "../scene/rng";
import { cluster, ordersSeen } from "./billows";

it("draws a billow to the order that can be told apart, from itself alone to all it carries", () => {
  const all = cluster(seededRng(1)).length;
  const sizes = [0.1, 1, 2, 4, 8, 16, 32, 64];
  const orders = sizes.map(ordersSeen);
  expect(orders[0]).toBe(1);
  expect(orders.at(-1)).toBe(all);
  for (const [i, order] of orders.entries())
    expect(order).toBeGreaterThanOrEqual(orders[i - 1] ?? 1);
});
