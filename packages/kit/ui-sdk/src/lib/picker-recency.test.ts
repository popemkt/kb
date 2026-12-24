import { expect, it } from "vitest";
import { notePick, recentPicks } from "./picker-recency";

it("remembers what a picker's user picked, most recent first, each picker apart", () => {
  notePick("f.test", "a");
  notePick("f.test", "b");
  notePick("f.test", "a");
  expect(recentPicks("f.test")).toEqual(["a", "b"]);
  expect(recentPicks("f.other")).toEqual([]);
});
