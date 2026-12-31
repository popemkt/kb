import { describe, expect, it } from "vitest";
import { keyGroups, keysIn, namedKeys, SHIPPED, storedKeys, withKey } from "./text-keys-order";

const known = (id: string) => (id === "gone" ? undefined : id);

describe("the order of a phone's keys", () => {
  it("is what kb ships while nothing is stored, and what is stored otherwise", () => {
    expect(keysIn(null)).toBe(SHIPPED);
    expect(keysIn("  ")).toBe(SHIPPED);
    expect(keysIn(" undo  | redo ")).toEqual(["undo", "|", "redo"]);
    expect(keysIn(storedKeys(SHIPPED))).toEqual(SHIPPED);
    expect(keyGroups(keysIn(storedKeys([])), (id) => id)).toEqual([]);
  });

  it("moves a key, puts one in and takes one off", () => {
    const keys = ["a", "b", "c"];
    expect(withKey(keys, "a", 0, 2)).toEqual(["b", "c", "a"]);
    expect(withKey(keys, "d", null, 1)).toEqual(["a", "d", "b", "c"]);
    expect(withKey(keys, "b", 1, null)).toEqual(["a", "c"]);
  });

  it("draws a line only between two groups, and passes over a key nothing answers to", () => {
    expect(keyGroups(["|", "a", "gone", "|", "|", "gone", "|", "b", "|"], known)).toEqual([
      ["a"],
      ["b"],
    ]);
    expect(namedKeys(["|", "a", "|"]).map(({ name }) => name)).toEqual(["|0", "a", "|1"]);
  });
});
