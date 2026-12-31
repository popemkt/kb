/** The short names the compositions list their parts by: each shape with what most of its kind share. */
import type {
  ArmShape,
  Drive,
  HoopShape,
  InkShape,
  LineShape,
  Metal,
  Part,
  RodShape,
  Shape,
  StarShape,
  StarTone,
  Stroke,
  WheelShape,
} from "./schematic";

type Rest<S, K extends keyof S> = Partial<Omit<S, "kind" | K>>;

export const wheel = (
  radius: number,
  metal: Metal,
  rest: Rest<WheelShape, "radius" | "metal"> = {},
): WheelShape => ({
  kind: "wheel",
  radius,
  metal,
  weight: 1,
  inner: 0,
  teeth: 0,
  hooked: false,
  spokes: 0,
  hub: 0.17,
  rim: 0.86,
  spoke: 0.07,
  thickness: 0.05,
  engravings: [],
  ...rest,
});

/** A flat ring from `inner` out to `radius`. */
export const ring = (
  radius: number,
  inner: number,
  metal: Metal,
  rest: Rest<WheelShape, "radius" | "metal" | "inner"> = {},
): WheelShape => wheel(radius, metal, { inner, thickness: 0.012, ...rest });

export const hoop = (
  radius: number,
  width: number,
  metal: Metal,
  rest: Rest<HoopShape, "radius" | "width" | "metal"> = {},
): HoopShape => ({ kind: "hoop", radius, width, metal, weight: 1, engravings: [], ...rest });

export const arm = (
  length: number,
  width: number,
  metal: Metal,
  rest: Rest<ArmShape, "length" | "width" | "metal"> = {},
): ArmShape => ({
  kind: "arm",
  length,
  width,
  metal,
  weight: 0.8,
  tail: 0,
  tip: 1,
  ridged: false,
  thickness: 0.02,
  ...rest,
});

export const rod = (length: number, radius: number, metal: Metal): RodShape => ({
  kind: "rod",
  length,
  radius,
  metal,
  weight: 1,
});

export const body = (radius: number, metal: Metal): Extract<Shape, { kind: "body" }> => ({
  kind: "body",
  radius,
  metal,
  weight: 0.9,
});

export const ink = (metal: Metal, strokes: readonly Stroke[]): InkShape => ({
  kind: "ink",
  metal,
  strokes,
});

export const line = (
  run: LineShape["run"],
  metal: Metal,
  rest: Rest<LineShape, "run" | "metal"> = {},
): LineShape => ({ kind: "line", run, metal, weight: 0.8, style: "solid", alpha: 1, ...rest });

export const star = (
  size: number,
  tone: StarTone,
  rest: Rest<StarShape, "size" | "tone"> = {},
): StarShape => ({ kind: "star", size, tone, across: 0.62, angle: 0, ...rest });

export const group = (
  children: readonly Part[],
  rest: Partial<Omit<Part, "children">> = {},
): Part => ({
  shape: { kind: "group" },
  at: [0, 0, 0],
  children,
  ...rest,
});

export const tick = (ratio: number, every = 1): Drive => ({ kind: "tick", ratio, every });
