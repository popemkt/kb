import { describe, expect, it } from "vitest";
import { thumbOf } from "./scrollbars";

describe("a scrollbar's thumb", () => {
  it("is as much of its track as the scroller shows of its content", () => {
    expect(thumbOf({ view: 400, content: 1600, at: 0 })).toEqual({
      length: 100,
      start: 0,
      perPixel: 4,
    });
  });

  it("reaches the track's end with the content's", () => {
    const { length, start } = thumbOf({ view: 400, content: 1600, at: 1200 });
    expect(start + length).toBe(400);
  });

  it("stays long enough to grab however long the content, and still reaches the end", () => {
    const { length, start } = thumbOf({ view: 400, content: 400_000, at: 399_600 });
    expect(length).toBe(24);
    expect(start + length).toBe(400);
  });
});
