import { describe, expect, it } from "vitest";
import { markAt, placeBadges, type Mark } from "./marks";

const box = (x: number, y: number, width = 100, height = 100) => ({ x, y, width, height });
const marks: readonly Mark[] = [
  { point: "pane", boxes: [box(0, 0, 500, 500)] },
  { point: "view", boxes: [box(0, 0, 500, 500)] },
  { point: "panel", boxes: [box(200, 200)] },
];

describe("marks", () => {
  it("numbers in order and moves a badge off one it would cover", () => {
    expect(placeBadges(marks, 0.5, 22)).toEqual([
      { point: "pane", number: 1, x: 0, y: 0 },
      { point: "view", number: 2, x: 22, y: 0 },
      { point: "panel", number: 3, x: 100, y: 100 },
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
      expect(second?.x).toBe((first?.x ?? 0) + 22);
    }
  });

  it("answers a press with the smallest box that holds it", () => {
    expect(markAt(marks, 250, 250)).toBe("panel");
    expect(markAt(marks, 20, 20)).toBe("pane");
    expect(markAt(marks, 900, 20)).toBeNull();
  });
});
