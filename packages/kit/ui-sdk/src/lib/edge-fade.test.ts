/**
 * A scroller fades the edges past which more of its content lies
 * (`scrollEdgesOf`), and only those, across and down alike.
 */
import { describe, expect, it } from "vitest";
import { scrollEdgesOf } from "./edge-fade";

/** A scroller 800 long over content 1200 long, scrolled to `at`: across, down. */
const FITS = { scrollLeft: 0, scrollWidth: 800, clientWidth: 800 };
const FITS_DOWN = { scrollTop: 0, scrollHeight: 800, clientHeight: 800 };
const across = (at: number) =>
  scrollEdgesOf({ scrollLeft: at, scrollWidth: 1200, clientWidth: 800, ...FITS_DOWN });
const down = (at: number) =>
  scrollEdgesOf({ ...FITS, scrollTop: at, scrollHeight: 1200, clientHeight: 800 });

const NONE = { start: false, end: false, above: false, below: false };

describe("the edges a scroller hides more past", () => {
  it("are none when its content fits", () => {
    expect(scrollEdgesOf({ ...FITS, ...FITS_DOWN })).toEqual(NONE);
  });

  it("is the far one at rest, both in the middle, and the near one at the end", () => {
    expect(across(0)).toEqual({ ...NONE, end: true });
    expect(across(200)).toEqual({ ...NONE, start: true, end: true });
    expect(across(400)).toEqual({ ...NONE, start: true });
    expect(down(0)).toEqual({ ...NONE, below: true });
    expect(down(200)).toEqual({ ...NONE, above: true, below: true });
    expect(down(400)).toEqual({ ...NONE, above: true });
  });

  it("counts a pixel's slack as none, as a scroller may stop a fraction short of its end", () => {
    expect(across(399.5).end).toBe(false);
    expect(across(0.5).start).toBe(false);
    expect(down(399.5).below).toBe(false);
    expect(down(0.5).above).toBe(false);
  });
});
