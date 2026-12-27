import { BUNDLED_DECLARATIONS } from "@kb/bundled";
import { describe, expect, it, vi } from "vitest";
import { present } from "@kb/model";
import { COLOR_TOKEN_FALLBACKS } from "@kb/contracts";
import { readTokenColor, oklchToRgb, toRenderableColor } from "@kb/ui-sdk";
import { PAGE_SHEETS } from "@/test-support/design-systems";

/**
 * Canvas consumers parse only hex and integer `rgb()`/`rgba()` (the strict
 * shape these patterns pin), so every token must arrive in it.
 */
const STRICT_RGB = /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/;
const STRICT_RGBA = /^rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*[\d.]+\s*\)$/;

describe("oklchToRgb", () => {
  it("converts the achromatic ends of the token ramp", () => {
    expect(oklchToRgb("oklch(1 0 0)")).toMatchObject({ r: 255, g: 255, b: 255 });
    expect(oklchToRgb("oklch(0 0 0)")).toMatchObject({ r: 0, g: 0, b: 0 });
  });

  it("round-trips a chromatic token close to its sRGB original", () => {
    // oklch(0.62 0.15 145) is the authored canvas green.
    const rgb = oklchToRgb("oklch(0.62 0.15 145)");
    const color = present(rgb, "oklch rgb");
    expect(color.g).toBeGreaterThan(color.r);
    expect(color.g).toBeGreaterThan(color.b);
    for (const channel of [color.r, color.g, color.b]) {
      expect(Number.isInteger(channel)).toBe(true);
      expect(channel).toBeGreaterThanOrEqual(0);
      expect(channel).toBeLessThanOrEqual(255);
    }
  });

  it("accepts percentage lightness, slash alpha, and `none`", () => {
    expect(oklchToRgb("oklch(100% 0 0)")).toMatchObject({ r: 255, g: 255, b: 255 });
    expect(oklchToRgb("oklch(0.5 0.1 200 / 0.4)")?.alpha).toBe(0.4);
    expect(oklchToRgb("oklch(0.5 none none)")).not.toBeNull();
  });

  it("clamps out-of-gamut conversions into byte range", () => {
    const rgb = oklchToRgb("oklch(0.9 0.4 20)");
    const color = present(rgb, "oklch rgb");
    for (const channel of [color.r, color.g, color.b]) {
      expect(channel).toBeGreaterThanOrEqual(0);
      expect(channel).toBeLessThanOrEqual(255);
    }
  });

  it("returns null for non-oklch input", () => {
    expect(oklchToRgb("rgb(1, 2, 3)")).toBeNull();
    expect(oklchToRgb("#ef4444")).toBeNull();
    expect(oklchToRgb("nonsense")).toBeNull();
  });
});

describe("toRenderableColor", () => {
  it("parses a colour once, however many nodes and links ask for it, at any alpha", () => {
    const colours = ["oklch(0.61 0.12 201)", "rgb(12, 34, 56)", "#1b2c3d", "not a colour"];
    const first = colours.map((colour) => toRenderableColor(colour, 0.5));
    const exec = vi.spyOn(RegExp.prototype, "exec");
    try {
      for (let i = 0; i < 50; i += 1) {
        expect(colours.map((colour) => toRenderableColor(colour, 0.5))).toEqual(first);
        expect(toRenderableColor("rgb(12, 34, 56)")).toBe("rgb(12, 34, 56)");
      }
      expect(exec).not.toHaveBeenCalled();
    } finally {
      exec.mockRestore();
    }
    expect(first).toEqual([
      toRenderableColor("oklch(0.61 0.12 201 / 0.5)"),
      "rgba(12, 34, 56, 0.5)",
      "rgba(27, 44, 61, 0.5)",
      null,
    ]);
  });

  it("emits only shapes polished can parse", () => {
    for (const input of [
      "oklch(0.98 0 0)",
      "oklch(0.21 0.01 250)",
      "rgb(12, 34, 56)",
      "rgba(12, 34, 56, 0.5)",
      "#ef4444",
      "#fff",
    ]) {
      const out = toRenderableColor(input);
      const color = present(out, "renderable color");
      expect(color, input).toMatch(color.startsWith("rgba") ? STRICT_RGBA : STRICT_RGB);
    }
  });

  it("never emits fractional channels, which polished rejects", () => {
    // Chrome serializes computed rgb with decimals in some paths.
    const out = toRenderableColor("rgb(12.5 34.4 56.6)");
    expect(out).toBe("rgb(13, 34, 57)");
  });

  it("applies an alpha override to an oklch token — the bug that silently dropped it", () => {
    expect(toRenderableColor("oklch(0.98 0 0)", 0.25)).toMatch(STRICT_RGBA);
    expect(toRenderableColor("oklch(0.98 0 0)", 0.25)).toContain(", 0.25)");
  });

  it("treats alpha >= 1 as opaque rgb", () => {
    expect(toRenderableColor("oklch(1 0 0)", 1)).toBe("rgb(255, 255, 255)");
  });

  it("reads what a mix in sRGB computes to, however small a channel and past either end", () => {
    // `color-mix(in srgb, …)` as Chrome serializes it (an ink at a level of text contrast).
    expect(toRenderableColor("color(srgb 0.105995 0.5 1)")).toBe("rgb(27, 128, 255)");
    expect(toRenderableColor("color(srgb 1.03 -0.02 3.5e-8 / 0.5)")).toBe("rgba(255, 0, 0, 0.5)");
    expect(toRenderableColor("oklch(0.5 1.2e-8 90)")).toBe(toRenderableColor("oklch(0.5 0 0)"));
  });

  it("returns null for input it cannot parse", () => {
    expect(toRenderableColor("color(display-p3 1 0 0)")).toBeNull();
    expect(toRenderableColor("rebeccapurple")).toBeNull();
  });
});

describe("the token fallbacks are bound to the stylesheets", () => {
  const fallbacks: Record<string, string> = {};
  Object.assign(
    fallbacks,
    COLOR_TOKEN_FALLBACKS,
    ...BUNDLED_DECLARATIONS.map((d) => d.colorTokens ?? {}),
  );
  for (const [token, fallback] of Object.entries(fallbacks)) {
    // A layer-1 token, so the design-system point's contract holds every
    // contributed system to setting it in both variants.
    it(`${token} is a layer-1 token, and its fallback renders`, () => {
      expect(PAGE_SHEETS.layer1.base.has(token)).toBe(true);
      expect(toRenderableColor(fallback)).not.toBeNull();
    });
  }
});

it("an undeclared token stays a CSS variable with a neutral fallback at render time", () => {
  expect(readTokenColor("--unprovided-test-token")).toBe("var(--unprovided-test-token, #737373)");
});
