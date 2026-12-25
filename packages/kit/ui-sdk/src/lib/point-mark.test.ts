import { Window } from "happy-dom";
import { beforeAll, describe, expect, it } from "vitest";
import {
  CONTRIBUTION_MARK_SELECTOR,
  contributionMark,
  contributionsMarkedOn,
  POINT_MARK_SELECTOR,
  pointMark,
  pointsMarkedOn,
} from "./point-mark";

beforeAll(() => {
  (globalThis as Record<string, unknown>).document = new Window().document;
});

const [Shelf, Pane] = [{ name: "ui.shelf" }, { name: "ui.pane" }];
const marked = (mark: Readonly<Record<string, string>>) => {
  const element = document.createElement("div");
  for (const [name, value] of Object.entries(mark)) element.setAttribute(name, value);
  return element;
};

describe("a mark", () => {
  it("names every point a box draws", () => {
    const box = marked(pointMark(Shelf, Pane));
    expect(box.matches(POINT_MARK_SELECTOR)).toBe(true);
    expect(pointsMarkedOn(box)).toEqual(["ui.shelf", "ui.pane"]);
  });

  it("names every contribution an element draws, whatever its id is written with", () => {
    const shown = [
      { point: "ui.shelf", id: "kit.today" },
      { point: "ui.pane", id: "a b=c/d" },
    ];
    const piece = marked(contributionMark([Shelf, "kit.today"], [Pane, "a b=c/d"]));
    expect(piece.matches(CONTRIBUTION_MARK_SELECTOR)).toBe(true);
    expect(piece.matches(POINT_MARK_SELECTOR)).toBe(false);
    expect(contributionsMarkedOn(piece)).toEqual(shown);
  });

  it("is read from an unmarked element as nothing", () => {
    expect(pointsMarkedOn(marked({}))).toEqual([]);
    expect(contributionsMarkedOn(marked({}))).toEqual([]);
  });
});
