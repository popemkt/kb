/**
 * The day, by the hour: what colour the sky, the light and the clouds are,
 * and where the sun and the moon stand. Stated once, here, on the CPU, and
 * baked into one small texture a shader reads at any hour (`dayStrip`), so a
 * picture that shows several hours at once reads each of them from the same
 * day as one that shows a single hour.
 *
 * Directions are in the sky's own axes: x right, y up, and -z ahead. Hours
 * run from 0 to 24 and wrap. Colours are display values, as a painter mixes
 * them; the scene that shows them takes them to light.
 */
import {
  ClampToEdgeWrapping,
  DataTexture,
  DataUtils,
  HalfFloatType,
  LinearFilter,
  RepeatWrapping,
  RGBAFormat,
} from "three/webgpu";
import { float, texture, vec2 } from "three/tsl";
import type { TslNode } from "@kb/scene-gpu";
import { lerp, smoothstep } from "../scene/math";
import { inkOf, type XYZ } from "./ink";

/** What is painted from the day, in the order each key hour lists it. */
export const INKS = [
  "zenith",
  "middle",
  "horizon",
  "sunlight",
  "lit",
  "body",
  "shade",
  "edge",
] as const;
export type Ink = (typeof INKS)[number];

/** What a strip holds by row: its inks, then where the light comes from (night in its alpha), the sun and the moon. */
const ROWS = [...INKS, "key", "sun", "moon"] as const;
type Row = (typeof ROWS)[number];

/** Key hours: overhead, halfway down, at the horizon, the light itself, then a cloud's lit, middle, shaded and edge. */
const KEYS: readonly (readonly [hour: number, inks: string])[] = [
  [0, "0c1740 1a3070 3a68a8 98b8ee 6694d0 3e67a8 1f3872 bcdaff"],
  [3.6, "121c50 283e84 5c7cba a2b8ec 7098d4 4c6eb2 284084 c4dcff"],
  [4.8, "263480 7068ae e69ea4 fabeac f0b0ae 9480b0 4a4a8c fed2b6"],
  [5.9, "3b5eb4 a698ce fdc08e ffcc98 fed6b2 dca6ac 7874b6 ffe4b6"],
  [7.2, "2c6ec6 88b8ea fbe8be ffecc6 fff8e8 d6def0 8aa6da fffdf2"],
  [10, "1c5ac0 4a9ce6 bee6f6 fdf6e2 fdfcf5 d2e2f4 84aade ffffff"],
  [14, "184eb2 3e8ede b2e0f4 fcf4da fdfcf4 cfdff2 7ca2da ffffff"],
  [15.1, "1f56b0 589cdc deecec fdeecb fdf8ea d6daea 8296d2 fff8e8"],
  [16, "2c5eb0 80a8d8 fbe2b2 ffdfa4 fdf1d8 e2c8ce 868ec8 ffefc0"],
  [17.3, "3c50a2 b29cbe ffbc66 ffb672 fed09c e09282 7264a2 ffe094"],
  [18.1, "383e90 9e68a0 fb8850 ffa060 f9ac84 ce707c 564888 ffc082"],
  [18.9, "25306e 684a94 de728a f59896 cf8098 7e4f8e 363272 f8a2a0"],
  [20, "111d4e 2b387e 7264aa a4a6e2 7c84c4 47509a 222c64 babcea"],
  [21.5, "0c1642 1a3072 3c68a8 96b4ea 668ece 3e66aa 203674 b6d4ff"],
  [24, "0c1740 1a3070 3a68a8 98b8ee 6694d0 3e67a8 1f3872 bcdaff"],
];

/** The hours in a day. */
const HOURS = 24;

const wrap = (hour: number) => ((hour % HOURS) + HOURS) % HOURS;

const PALETTE = KEYS.map(([hour, inks]) => ({ hour, inks: inks.split(" ").map(inkOf) }));

const blend = (a: XYZ, b: XYZ, t: number): XYZ => [
  lerp(a[0], b[0], t),
  lerp(a[1], b[1], t),
  lerp(a[2], b[2], t),
];
const unit = ([x, y, z]: XYZ): XYZ => {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
};

/** One of the day's inks at `hour`. */
export function inkAt(ink: Ink, hour: number): XYZ {
  const h = wrap(hour);
  const row = INKS.indexOf(ink);
  const next = Math.max(
    1,
    PALETTE.findIndex((key) => key.hour >= h),
  );
  const from = PALETTE[next - 1];
  const to = PALETTE[next];
  const a = from?.inks[row];
  const b = to?.inks[row];
  if (!from || !to || !a || !b) throw new Error(`no ${ink} at ${hour}`);
  return blend(a, b, smoothstep(from.hour, to.hour, h));
}

/** How much of `hour` is night: 0 by day, 1 in the dark, over each twilight between. */
function nightAt(hour: number): number {
  const h = wrap(hour);
  return 1 - smoothstep(4.4, 6, h) * (1 - smoothstep(18.2, 19.8, h));
}

/** Where a picture has its sun at noon (radians right of ahead), and how far it swings from there to where it sets. */
export interface SunPath {
  readonly noon: number;
  readonly swing: number;
}

const towards = (azimuth: number, rise: number): XYZ =>
  unit([Math.sin(azimuth), rise, -Math.cos(azimuth)]);

function sunAt(hour: number, { noon, swing }: SunPath): XYZ {
  const u = (wrap(hour) - 12) / 6.3;
  return towards(noon + u * swing, 0.86 * Math.cos((u * Math.PI) / 2) - 0.005);
}

/** The moon crosses the same view at night, low enough to stand in it. */
function moonAt(hour: number): XYZ {
  const u = (wrap(hour + 6) - 6) / 6;
  return towards(u * 0.7 - 0.1, 0.36 * Math.cos(u * 1.35) + 0.02);
}

/** Where the light falls from: the sun, or at night the moon, turned from one to the other while neither is strong. */
function keyAt(hour: number, path: SunPath): XYZ {
  const night = smoothstep(0.3, 0.7, nightAt(hour));
  const sun = sunAt(hour, path);
  const [x, y, z] = blend([sun[0], Math.max(0.01, sun[1]), sun[2]], moonAt(hour), night);
  return unit([x, y, z]);
}

/** What a hand makes of each of the day's inks (`hand.ts`). */
type Mixing = (name: Ink, ink: XYZ) => XYZ;

/** Three and three quarter minutes to a column: finer than anything in the day moves. */
const COLUMNS = 384;

function bake(path: SunPath, mixed: Mixing) {
  const texels = new Uint16Array(COLUMNS * ROWS.length * 4);
  const rowAt = (row: Row, hour: number): readonly [number, number, number, number] => {
    if (row === "sun") return [...sunAt(hour, path), 0];
    if (row === "moon") return [...moonAt(hour), 0];
    if (row === "key") return [...keyAt(hour, path), nightAt(hour)];
    return [...mixed(row, inkAt(row, hour)), 1];
  };
  for (const [y, row] of ROWS.entries()) {
    for (let x = 0; x < COLUMNS; x++) {
      const texel = rowAt(row, ((x + 0.5) / COLUMNS) * HOURS).map((v) => DataUtils.toHalfFloat(v));
      texels.set(texel, (y * COLUMNS + x) * 4);
    }
  }
  return texels;
}

/** The day as a shader reads it: any row of it at any hour, the same hour at every pixel or not. */
export function dayStrip(path: SunPath, mixed: Mixing) {
  const strip = new DataTexture(bake(path, mixed), COLUMNS, ROWS.length, RGBAFormat, HalfFloatType);
  strip.wrapS = RepeatWrapping;
  strip.wrapT = ClampToEdgeWrapping;
  strip.magFilter = strip.minFilter = LinearFilter;
  strip.needsUpdate = true;
  const read = (row: Row, hour: TslNode<"float">) =>
    texture(strip, vec2(hour.div(HOURS), (ROWS.indexOf(row) + 0.5) / ROWS.length)).level(float(0));
  return {
    /** A row at `hour`: an ink's colour, or a direction (the key's with the night in its alpha). */
    at: (row: Row, hour: TslNode<"float">): TslNode<"vec3"> => read(row, hour).rgb,
    /** The key light's direction, and how much of the hour is night. */
    key: (hour: TslNode<"float">): TslNode<"vec4"> => read("key", hour),
    dispose: () => strip.dispose(),
  };
}
export type Day = ReturnType<typeof dayStrip>;
