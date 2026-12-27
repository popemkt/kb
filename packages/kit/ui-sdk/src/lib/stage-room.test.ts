import { describe, expect, it } from "vitest";
import { clearRooms } from "./stage-room";

const whole = { left: 10, top: 10, right: 390, bottom: 290 };
const box = (left: number, top: number, right: number, bottom: number) => ({
  left,
  top,
  right,
  bottom,
});

describe("the rooms of a stage clear of what stands over it", () => {
  it("are the whole of it where nothing stands", () => {
    expect(clearRooms(whole, [], 8)).toEqual([whole]);
    expect(clearRooms(whole, [box(400, 0, 500, 300)], 8)).toEqual([whole]);
  });

  it("keep the gap from every box, each as large as it can be", () => {
    // Tools down the left edge, a panel in the top right corner.
    const covered = [box(10, 100, 50, 200), box(300, 10, 390, 60)];
    const rooms = clearRooms(whole, covered, 8);
    expect(rooms).toContainEqual({ ...whole, left: 58, top: 68 });
    expect(rooms).toContainEqual({ ...whole, left: 58, right: 292 });
    expect(rooms).toContainEqual({ ...whole, bottom: 92, right: 292 });
    for (const room of rooms)
      for (const { left, top, right, bottom } of covered)
        expect(
          room.right <= left - 8 ||
            room.left >= right + 8 ||
            room.bottom <= top - 8 ||
            room.top >= bottom + 8,
        ).toBe(true);
  });

  it("are none where the boxes leave none", () => {
    expect(clearRooms(whole, [box(0, 0, 400, 300)], 8)).toEqual([]);
  });
});
