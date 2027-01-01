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
  [0, "0a0f3a 172968 3d5c9c 7f9be8 7088c4 3b4f8c 1c2a5c a9c4ff"],
  [3.6, "0d1545 24367c 5b6fae 8fa6ee 7c90cc 465892 222f64 b4c6ff"],
  [4.8, "1c2c70 6a6cb0 e09aa8 ffb7a0 f2aeb0 8a78ac 40477f ffd2b0"],
  [5.9, "3059a8 a79ccc ffbf8c ffc890 ffd9b4 dd9fac 7078ae ffe6b0"],
  [7.2, "3579cb 9cc4ea ffeac0 fff0cc fffaea d3dcf0 8fa6d2 ffffff"],
  [10, "1f6fd6 5fb0f2 cdeffb fffbe8 ffffff d7e9f8 8fb6e0 ffffff"],
  [14, "1a63cc 4fa5ee c2e9fa fff8de ffffff d4e6f6 88aedb ffffff"],
  [16, "2a68c2 84b6e6 ffebbe ffe7ae fff6dc e6cfcc 8c9ecb fff2c8"],
  [17.3, "3b5cac cda2b6 ffc06a ffbf6a ffdca4 f0a58e 8269a4 ffe08c"],
  [18.1, "343f92 b96a9e ff8447 ff9650 ffb98a d76c86 5c468c ffc070"],
  [18.9, "222c78 74509f f4708a ff8f9a d987a4 8a5596 393778 ff9f9a"],
  [20, "101a52 343f8c 8163ac 9d9cf0 7f7fc4 494a90 222a63 b3b0ff"],
  [21.5, "0a1040 1b2c6e 445fa2 86a0ea 7289c6 3c508e 1c2a5e a9c4ff"],
  [24, "0a0f3a 172968 3d5c9c 7f9be8 7088c4 3b4f8c 1c2a5c a9c4ff"],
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

/** The moon crosses the same view at night, low enough to stand in it, under the words along its top. */
function moonAt(hour: number): XYZ {
  const u = (wrap(hour + 6) - 6) / 6;
  return towards(u * 0.7 - 0.1, Math.cos(u * 1.35) * 0.24 + 0.02);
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
    /** Where the light falls from at `hour`, for what is reckoned off the stage. */
    towards: (hour: number): XYZ => keyAt(hour, path),
    /** The key light's direction, and how much of the hour is night. */
    key: (hour: TslNode<"float">): TslNode<"vec4"> => read("key", hour),
    dispose: () => strip.dispose(),
  };
}
export type Day = ReturnType<typeof dayStrip>;
