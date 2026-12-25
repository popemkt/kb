import { expect, it } from "vitest";
import { clearRoom } from "./graph-room";

const box = (left: number, top: number, width: number, height: number) => ({
  left,
  top,
  width,
  height,
});
const toolbar = box(800, 12, 188, 36);

it("starts below the toolbar while no legend stands", () => {
  expect(clearRoom({ width: 1000, height: 700 }, toolbar, null)).toEqual({ top: 56, left: 12 });
});

it("starts beside a tall legend, or below a low one, whichever leaves more", () => {
  const wide = { width: 1000, height: 700 };
  expect(clearRoom(wide, toolbar, box(12, 12, 150, 300))).toEqual({ top: 56, left: 170 });
  expect(clearRoom(wide, toolbar, box(12, 12, 150, 60))).toEqual({ top: 80, left: 12 });
});

it("clears a folded legend under a phone's toolbar", () => {
  const phone = { width: 390, height: 700 };
  const { top, left } = clearRoom(phone, box(150, 12, 228, 36), box(12, 56, 90, 28));
  expect({ top, left }).toEqual({ top: 92, left: 12 });
});
