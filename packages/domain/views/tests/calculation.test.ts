/** A table's calculations (DESIGN-UI.md → Calculations): what a column offers, and what one makes. */
import { describe, expect, test } from "bun:test";
import type { FieldType, PropValue } from "@kb/model";
import { calculate, calculationSetting } from "@kb/views";

const num = (v: number): PropValue => ({ t: "num", v });
const offered = (type: FieldType) => calculationSetting.choices(type).map(({ id }) => id);

describe("a column's calculations", () => {
  test("a number column offers none and all six, any other column none and count", () => {
    expect(offered("number")).toEqual(["none", "count", "sum", "average", "median", "min", "max"]);
    expect(offered("text")).toEqual(["none", "count"]);
    expect(offered("date")).toEqual(["none", "count"]);
  });

  test("count counts the rows that hold a value, of any type", () => {
    expect(calculate("count", [num(1), undefined, { t: "str", v: "x" }])).toBe(2);
  });

  test("the number calculations read the number values only", () => {
    const values = [num(4), undefined, num(1), { t: "str", v: "9" } as PropValue, num(10)];
    expect(calculate("sum", values)).toBe(15);
    expect(calculate("average", values)).toBe(5);
    expect(calculate("median", values)).toBe(4);
    expect(calculate("min", values)).toBe(1);
    expect(calculate("max", values)).toBe(10);
    expect(calculate("median", [num(1), num(2), num(3), num(10)])).toBe(2.5);
  });

  test("a number calculation with no number has no result", () => {
    expect(calculate("sum", [undefined, { t: "str", v: "a" }])).toBeNull();
  });

  test("a column picks from none and what it offers, and picking none drops its choice alone", () => {
    const held = { score: "sum", status: "count" } as const;
    expect(calculationSetting.picked(held, "score", "max")).toEqual({ ...held, score: "max" });
    const [none] = calculationSetting.choices("number");
    expect(calculationSetting.picked(held, "score", none?.id ?? "")).toEqual({ status: "count" });
    expect(calculationSetting.chosen(undefined)).toBe(none?.id ?? "");
  });
});
