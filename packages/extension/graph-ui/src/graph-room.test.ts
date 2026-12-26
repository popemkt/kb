import { expect, it } from "vitest";
import { drawingRoom } from "./graph-room";

const box = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});
const toolbar = box(800, 12, 188, 36);

it("stands below the toolbar while no legend stands", () => {
  const room = drawingRoom({ width: 1000, height: 700 }, [toolbar]);
  expect(room).toEqual({ top: 56, right: 12, left: 12 });
});

it("stands beside a tall legend, or below a low one, whichever leaves more", () => {
  const wide = { width: 1000, height: 700 };
  expect(drawingRoom(wide, [toolbar, box(12, 12, 150, 300)])).toEqual({
    top: 56,
    right: 12,
    left: 170,
  });
  expect(drawingRoom(wide, [toolbar, box(12, 12, 150, 60)])).toEqual({
    top: 80,
    right: 12,
    left: 12,
  });
});

it("stands between them in a low stage, where the toolbar's height is worth more than its width", () => {
  const low = { width: 1000, height: 140 };
  expect(drawingRoom(low, [toolbar, box(12, 12, 150, 100)])).toEqual({
    top: 12,
    right: 208,
    left: 170,
  });
});

it("clears a folded legend under a phone's toolbar", () => {
  const phone = { width: 390, height: 700 };
  const room = drawingRoom(phone, [box(150, 12, 228, 36), box(12, 56, 90, 28)]);
  expect(room).toEqual({ top: 92, right: 12, left: 12 });
});
