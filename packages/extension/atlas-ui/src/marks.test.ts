// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { boxesOf, boxOf, placeAt, placeBadges, type Drawing, type Mark } from "./marks";

const box = (x: number, y: number, width = 100, height = 100) => ({ x, y, width, height });
const marks: readonly Mark[] = [
  { point: "pane", boxes: [box(0, 0, 500, 500)] },
  { point: "view", boxes: [box(0, 0, 500, 500)] },
  { point: "panel", boxes: [box(200, 200), box(350, 200)] },
];

/** An element that measures as `at`, holding `children`; written longer than it is drawn, as a cut name is. */
function element(at: ReturnType<typeof box>, ...children: HTMLElement[]): HTMLElement {
  const made = document.createElement("div");
  made.getBoundingClientRect = () => new DOMRect(at.x, at.y, at.width, at.height);
  made.append(...children);
  return made;
}

describe("boxOf", () => {
  const nothing = box(0, 0, 0, 0);

  it("goes round what is drawn inside an element laid out as nothing, however deep", () => {
    const section = element(
      nothing,
      element(box(10, 100, 200, 20), element(box(30, 100, 900, 20))),
      element(nothing, element(box(10, 130, 200, 30))),
      element(nothing),
    );
    expect(boxOf(section)).toEqual(box(10, 100, 200, 60));
  });
});

describe("placeBadges", () => {
  it("numbers in order, inside the top right corner, and moves one off another", () => {
    expect(placeBadges(marks, 0.5, 20)).toEqual([
      { point: "pane", number: 1, x: 230, y: 2 },
      { point: "view", number: 2, x: 210, y: 2 },
      { point: "panel", number: 3, x: 130, y: 90 },
    ]);
  });

  it("moves a badge once, wherever a fraction of a pixel puts them", () => {
    for (let step = 1; step < 4000; step++) {
      const at = [box(step * 0.37, 0)];
      const [first, second] = placeBadges(
        [
          { point: "pane", boxes: at },
          { point: "view", boxes: at },
        ],
        0.61,
        22,
      );
      expect(second?.x).toBe((first?.x ?? 0) - 22);
    }
  });
});

describe("a place on the drawing", () => {
  const drawing: Drawing = {
    marks,
    pieces: [
      { point: "panel", id: "days.today", box: box(210, 210, 40, 40) },
      { point: "panel", id: "days.week", box: box(360, 210, 40, 40) },
    ],
  };

  it("is the smallest thing drawn there: a contribution, then the point that holds it", () => {
    expect(placeAt(drawing, 220, 220)).toEqual({ point: "panel", id: "days.today" });
    expect(placeAt(drawing, 290, 290)).toEqual({ point: "panel" });
    expect(placeAt(drawing, 20, 20)).toEqual({ point: "pane" });
    expect(placeAt(drawing, 900, 20)).toBeNull();
  });

  it("is every box of a point, and a contribution's own alone", () => {
    expect(boxesOf(drawing, { point: "panel" })).toHaveLength(2);
    expect(boxesOf(drawing, { point: "panel", id: "days.week" })).toEqual([box(360, 210, 40, 40)]);
    expect(boxesOf(drawing, { point: "gone" })).toEqual([]);
  });
});
