/**
 * What a style sheet's colour paints, worked out as the browser works it
 * out: the opaque colour a value ends in, and the contrast between two (WCAG
 * 2). The contrast guard reads the design systems' sheets with it
 * (`lib/design-systems.test.ts`), as what a chip writes inline.
 */
import { oklchToRgb } from "@kb/ui-sdk";

/** An opaque sRGB colour, 0–255 per channel, as the browser paints it. */
export type Rgb = readonly [r: number, g: number, b: number];

export function rgbOf(color: string): Rgb {
  const rgb = oklchToRgb(color);
  if (rgb === null) throw new Error(`not an oklch colour: ${color}`);
  if (rgb.alpha < 1) throw new Error(`translucent colour in a contrast pair: ${color}`);
  return [rgb.r, rgb.g, rgb.b];
}

/** sRGB byte → linear light (WCAG 2 relative luminance). */
function linear(byte: number): number {
  const v = byte / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: Rgb): number {
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].toSorted((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

/** A colour in oklab with its alpha, the space `color-mix(in oklab, …)` interpolates in. */
interface Oklab {
  readonly l: number;
  readonly a: number;
  readonly b: number;
  readonly alpha: number;
}

/** An opaque sRGB colour, bytes per channel (fractions of one kept), in oklab. */
function rgbOklab([red, green, blue]: Rgb): Oklab {
  const [r, g, b] = [linear(red), linear(green), linear(blue)];
  const lms = [
    0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b,
    0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b,
    0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b,
  ].map(Math.cbrt);
  const [l, m, s] = [lms[0] ?? 0, lms[1] ?? 0, lms[2] ?? 0];
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    alpha: 1,
  };
}

export function hexOklab(hex: string): Oklab {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex);
  if (match === null) throw new Error(`not a 6-digit hex colour: ${hex}`);
  const [r = 0, g = 0, b = 0] = match.slice(1).map((byte) => Number.parseInt(byte, 16));
  return rgbOklab([r, g, b]);
}

function oklchOklab(value: string): Oklab {
  const match = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)$/.exec(value);
  if (match === null) throw new Error(`not an opaque oklch colour: ${value}`);
  const [l, c, h] = match.slice(1).map(Number);
  const radians = ((h ?? 0) * Math.PI) / 180;
  return { l: l ?? 0, a: (c ?? 0) * Math.cos(radians), b: (c ?? 0) * Math.sin(radians), alpha: 1 };
}

/** The top-level comma-separated arguments of a CSS function's body. */
function argsOf(body: string): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "(") depth++;
    else if (body[i] === ")") depth--;
    else if (body[i] === "," && depth === 0) {
      args.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  args.push(body.slice(start).trim());
  return args;
}

/**
 * The colour a CSS value paints, for the forms the page writes: hex, oklch,
 * `transparent`, `var(--token)` and `color-mix(in <space>, A [p], B [q])`, in
 * oklab (a chip) premultiplied as CSS Color 5 specifies, and in sRGB (an ink
 * at a level of text contrast) between two opaque colours, and the black or
 * white a ground takes (`--ink-limit`).
 */
export function cssOklab(value: string, token: (name: string) => string): Oklab {
  const v = value.trim();
  const ref = /^var\((--[\w-]+)\)$/.exec(v)?.[1];
  if (ref !== undefined) return cssOklab(token(ref), token);
  if (v === "transparent") return { l: 0, a: 0, b: 0, alpha: 0 };
  if (v.startsWith("#")) return hexOklab(v);
  const [, ground, even] =
    /^oklch\(from (.+) clamp\(0, \(([\d.]+) - l\) \* 1000, 1\) 0 0\)$/.exec(v) ?? [];
  if (ground !== undefined) {
    const over = (Number(even) - cssOklab(ground, token).l) * 1000;
    return { l: Math.min(Math.max(over, 0), 1), a: 0, b: 0, alpha: 1 };
  }
  if (v.startsWith("oklch(")) return oklchOklab(v);
  const [, space, mix] = /^color-mix\(\s*in (oklab|srgb)\s*,(.*)\)$/s.exec(v) ?? [];
  if (mix === undefined) throw new Error(`cannot evaluate colour: ${v}`);
  const stops = argsOf(mix).map((arg) => {
    const pct = /\s((?:var\(--[\w-]+\))|(?:[\d.]+%))$/.exec(arg);
    if (pct === null) return { color: cssOklab(arg, token), weight: null };
    const raw = pct[1] ?? "";
    const amount = raw.startsWith("var(") ? token(raw.slice(4, -1)) : raw;
    return {
      color: cssOklab(arg.slice(0, pct.index), token),
      weight: Number.parseFloat(amount) / 100,
    };
  });
  const [x, y] = stops;
  if (x === undefined || y === undefined || stops.length !== 2)
    throw new Error(`color-mix takes two colours: ${v}`);
  const px = x.weight ?? 1 - (y.weight ?? 0.5);
  const py = y.weight ?? 1 - px;
  if (space === "srgb") {
    const [from, to] = [oklabRgb(x.color), oklabRgb(y.color)];
    const at = (i: 0 | 1 | 2) => from[i] * px + to[i] * py;
    return rgbOklab([at(0), at(1), at(2)]);
  }
  const alpha = x.color.alpha * px + y.color.alpha * py;
  const channel = (k: "l" | "a" | "b") =>
    alpha === 0 ? 0 : (x.color[k] * x.color.alpha * px + y.color[k] * y.color.alpha * py) / alpha;
  return { l: channel("l"), a: channel("a"), b: channel("b"), alpha };
}

export function oklabRgb(color: Oklab): Rgb {
  const chroma = Math.hypot(color.a, color.b);
  const hue = ((Math.atan2(color.b, color.a) * 180) / Math.PI + 360) % 360;
  return rgbOf(`oklch(${color.l} ${chroma} ${hue})`);
}
