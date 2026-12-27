/** Field display's one reader (DESIGN.md → Data model → field display). */
import { describe, expect, test } from "bun:test";
import {
  SYSTEM_IDS,
  fieldShowOf,
  fieldsInOrder,
  pinnedFirst,
  type PropValue,
} from "../src/index.ts";

const props = (entries: Record<string, PropValue[]>) => ({ props: entries });
const show = (v: string) => ({ [SYSTEM_IDS.showField]: [{ t: "ref" as const, v }] });
const refs = (...ids: string[]): PropValue[] => ids.map((v) => ({ t: "ref", v }));
const text = (v: string): PropValue[] => [{ t: "str", v }];
const PINNED = { [SYSTEM_IDS.pinnedField]: [{ t: "bool" as const, v: true }] };

describe("field display", () => {
  test("show reads its option, and anything else as always", () => {
    expect(fieldShowOf(show(SYSTEM_IDS.showNever))).toBe("never");
    expect(fieldShowOf(show(SYSTEM_IDS.showFilled))).toBe("filled");
    expect(fieldShowOf(show(SYSTEM_IDS.showHidden))).toBe("hidden");
    expect(fieldShowOf(show(SYSTEM_IDS.showTucked))).toBe("tucked");
    expect(fieldShowOf(show("sys.show.unknown"))).toBe("always");
    expect(fieldShowOf({})).toBe("always");
    expect(fieldShowOf(undefined)).toBe("always");
  });

  test("the old hidden checkbox reads as hidden where show names no option, and show beats it", () => {
    const hid = { [SYSTEM_IDS.hiddenField]: [{ t: "bool" as const, v: true }] };
    expect(fieldShowOf(hid)).toBe("hidden");
    expect(fieldShowOf({ ...hid, ...show(SYSTEM_IDS.showNever) })).toBe("never");
    expect(fieldShowOf({ ...hid, ...show("sys.show.unknown") })).toBe("hidden");
    expect(fieldShowOf({ [SYSTEM_IDS.hiddenField]: [{ t: "bool", v: false }] })).toBe("always");
  });

  test("pinned fields come first, each part keeping its order", () => {
    const nodes = new Map([
      ["a", props({})],
      ["b", props(PINNED)],
      ["c", props({})],
      ["d", props(PINNED)],
    ]);
    expect(
      pinnedFirst(
        ["a", "b", "c", "d", "x"],
        (id) => id,
        (id) => nodes.get(id),
      ),
    ).toEqual(["b", "d", "a", "c", "x"]);
  });

  describe("a node's fields in order", () => {
    // A tag whose template names c then a, one that extends it and brings e, and two pinned fields.
    const nodes = new Map([
      ["job", props({ [SYSTEM_IDS.fieldsField]: refs("c", "a") })],
      [
        "task",
        props({
          [SYSTEM_IDS.fieldsField]: refs("e", "p"),
          [SYSTEM_IDS.extendsField]: refs("job"),
        }),
      ],
      ["p", props(PINNED)],
      ["q", props(PINNED)],
    ]);
    const order = (held: Record<string, PropValue[]>) =>
      fieldsInOrder(props(held), (id) => nodes.get(id));
    const TASK = { [SYSTEM_IDS.typeField]: refs("task") };

    test("its tags' fields in their templates' order, held or not, then the others by id", () => {
      expect(order({ ...TASK, d: text("1"), a: text("2"), b: text("3") })).toEqual([
        "p",
        "e",
        "c",
        "a",
        "b",
        "d",
        SYSTEM_IDS.typeField,
      ]);
      expect(order({ d: text("1"), q: text("2"), b: text("3") })).toEqual(["q", "b", "d"]);
      expect(order({})).toEqual([]);
    });

    test("is the same whatever order the values were written in, and as they come and go", () => {
      const held = { ...TASK, d: text("1"), a: text("2"), e: text("3"), q: text("4") };
      const listed = order(held);
      expect(order(Object.fromEntries(Object.entries(held).toReversed()))).toEqual(listed);
      // A field its tags bring keeps its place while it is empty.
      const { a: _a, e: _e, ...emptied } = held;
      expect(order(emptied)).toEqual(listed);
    });
  });
});
