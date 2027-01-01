/**
 * Inks as a painter thinks of them: display colours, and the same colours by
 * how light, how strong and of what hue they look (OKLab and OKLCH), which
 * is where two are compared and one is mixed from another.
 */
import { clamp01 } from "../scene/math";

/** Red, green and blue as shown, 0–1; or three numbers along axes of any kind. */
export type XYZ = readonly [number, number, number];

/** `rrggbb` as an ink. */
export const inkOf = (hex: string): XYZ => [
  Number.parseInt(hex.slice(0, 2), 16) / 255,
  Number.parseInt(hex.slice(2, 4), 16) / 255,
  Number.parseInt(hex.slice(4, 6), 16) / 255,
];

const toLight = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLight = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/** An ink where distances are as the eye has them: lightness, then green to red, then blue to yellow. */
export function seen([r, g, b]: XYZ): XYZ {
  const [x, y, z] = [toLight(r), toLight(g), toLight(b)];
  const l = Math.cbrt(0.4122214708 * x + 0.5363325363 * y + 0.0514459929 * z);
  const m = Math.cbrt(0.2119034982 * x + 0.6806995451 * y + 0.1073969566 * z);
  const s = Math.cbrt(0.0883024619 * x + 0.2817188376 * y + 0.6299787005 * z);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function shownAs([light, a, b]: XYZ): XYZ {
  const l = (light + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (light - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (light - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    fromLight(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    fromLight(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    fromLight(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

/** How an ink looks: how light (0–1), how strong, and its hue (degrees). */
export interface Looks {
  readonly light: number;
  readonly strong: number;
  readonly hue: number;
}

export function looksOf(ink: XYZ): Looks {
  const [light, a, b] = seen(ink);
  return { light, strong: Math.hypot(a, b), hue: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 };
}

const fits = (ink: XYZ) => ink.every((v) => v >= -0.001 && v <= 1.001);

/** The ink that looks so, as strong as a screen can show it. */
export function inkThat({ light, strong, hue }: Looks): XYZ {
  const turn = (hue * Math.PI) / 180;
  const at = (c: number) => shownAs([light, Math.cos(turn) * c, Math.sin(turn) * c]);
  let c = strong;
  while (c > 0.001 && !fits(at(c))) c *= 0.96;
  const [r, g, b] = at(c);
  return [clamp01(r), clamp01(g), clamp01(b)];
}

/** A hue part of the way round to another, the short way. */
export const hueToward = (from: number, to: number, by: number): number =>
  (from + (((((to - from) % 360) + 540) % 360) - 180) * by + 360) % 360;
