/** What is said of any two values (`datalog/values.ts`): whether they are one, and which stands first. */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  Entity,
  mapOf,
  plain,
  sameValue,
  setOf,
  totalOrder,
  type Value,
} from "../src/datalog/values.ts";

const NODES = ["a", "b"].map((id, i) => {
  const e = new Entity({ id, text: "", props: {}, children: [], createdAt: "", updatedAt: "" });
  e.standing = i;
  return e;
});

const { value } = fc.letrec<{ value: Value }>((tie) => {
  const few = fc.array(tie("value"), { maxLength: 3, depthIdentifier: "value" });
  return {
    value: fc.oneof(
      { depthIdentifier: "value", maxDepth: 2 },
      fc.constantFrom<Value>(undefined, false, true, 0, 1, -2.5, "", "a", "1", ...NODES),
      few,
      few.map(setOf),
      fc.array(fc.tuple(tie("value"), tie("value")), { maxLength: 2 }).map(mapOf),
    ),
  };
});

describe("the order of any two values", () => {
  test("is level where they are one and nowhere else, and the same from either side", () => {
    fc.assert(
      fc.property(value, value, (a, b) => {
        expect(totalOrder(a, b) === 0).toBe(sameValue(a, b));
        expect(Math.sign(totalOrder(a, b))).toBe(-Math.sign(totalOrder(b, a)) + 0);
      }),
      { numRuns: 2000 },
    );
  });

  test("puts any of them in one order, whatever order they came in", () => {
    const values = fc.array(value, { maxLength: 8 });
    const pair = values.chain((all) =>
      fc.tuple(fc.constant(all), fc.shuffledSubarray(all, { minLength: all.length })),
    );
    fc.assert(
      fc.property(pair, ([all, shuffled]) => {
        const listed = [all, shuffled].map((each) => each.toSorted(totalOrder).map(plain));
        expect(listed[0]).toEqual(listed[1] ?? []);
        expect(JSON.stringify(plain(setOf(all)))).toBe(JSON.stringify(plain(setOf(shuffled))));
      }),
      { numRuns: 1000 },
    );
  });
});
