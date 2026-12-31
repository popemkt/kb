/**
 * Astral schematic's solids (`schematic.ts` says what they are): a wheel is its outline
 * (teeth or a plain rim) with its spokes' windows or its bore cut out,
 * extruded to its thickness; a hoop is a band about its axis, an arm a
 * tapered rule, a rod a cylinder, a body the disc a globe is drawn as.
 * Every flat one lies in its own XY plane, its axis +z, its thickness
 * centred on it: the shader reads its face in those coordinates
 * (`schematic-shader.ts`).
 *
 * - An outline is stated once, here (`wheelLayout`, `armProfile`): the solid
 *   is cut from it and the shader inks its edge from the same numbers, so
 *   the line lies on the solid's edge at any angle.
 * - Each solid has its **halo** (`haloGeometry`): a little more of the page
 *   about it, set just behind it, so a line that passes under breaks before
 *   it arrives. An engraver shows which of two crossing lines is nearer so.
 */
import {
  BufferGeometry,
  CircleGeometry,
  CylinderGeometry,
  ExtrudeGeometry,
  Float32BufferAttribute,
  Path,
  Shape,
} from "three/webgpu";
import { TAU } from "../scene/math";
import type { ArmShape, InkShape, Point, Solid, WheelShape } from "./schematic";

/** How far a halo reaches past its solid (the instrument's units). */
const HALO = 0.022;

/** How many segments a whole circle of radius `r` is drawn with: finer the larger, never coarse. */
const segmentsFor = (r: number) => Math.max(24, Math.round(Math.min(220, 150 * Math.sqrt(r))));

/** A tooth over its pitch (0–1 from a gap's centre): where its flank leaves the root, reaches the tip, leaves it and meets the root again. */
interface Tooth {
  readonly rise: number;
  readonly tip: number;
  readonly fall: number;
  readonly root: number;
}
const STRAIGHT: Tooth = { rise: 0.27, tip: 0.38, fall: 0.62, root: 0.73 };
const HOOKED: Tooth = { rise: 0.08, tip: 0.72, fall: 0.78, root: 0.8 };

/** A wheel's outline: its teeth (or a plain rim), its spokes' windows or its bore, all radii in its own units. */
export interface WheelLayout {
  readonly teeth: number;
  readonly tooth: Tooth;
  /** The rim's outer edge without teeth; with them, the tips and the roots. */
  readonly tip: number;
  readonly root: number;
  /** The spokes' windows: between the hub and the rim, each spoke `spoke` wide; none when `spokes` is 0. */
  readonly spokes: number;
  readonly hub: number;
  readonly rim: number;
  readonly spoke: number;
  /** A bore's radius; 0, none. */
  readonly inner: number;
}

/** The outline of `shape`, as its solid is cut and its face is inked. */
export function wheelLayout(shape: WheelShape): WheelLayout {
  const { radius, teeth, hooked } = shape;
  // About a tooth's pitch deep, an escape wheel's deeper.
  const pitch = teeth > 0 ? (TAU * radius) / teeth : 0;
  const depth = hooked ? pitch * 0.62 : Math.min(0.07, pitch * 0.82);
  return {
    teeth,
    tooth: hooked ? HOOKED : STRAIGHT,
    tip: radius + depth / 2,
    root: radius - depth / 2,
    spokes: shape.inner === 0 ? shape.spokes : 0,
    hub: shape.hub * radius,
    rim: shape.rim * radius - depth,
    spoke: shape.spoke * radius,
    inner: shape.inner,
  };
}

/** The outline of a toothed rim, counter-clockwise. */
function teethOutline(shape: Shape, { teeth, tooth, tip, root }: WheelLayout) {
  const step = TAU / teeth;
  const profile = [
    [0, root],
    [tooth.rise, root],
    [tooth.tip, tip],
    [tooth.fall, tip],
    [tooth.root, root],
  ] as const;
  let first = true;
  for (let i = 0; i < teeth; i++) {
    for (const [frac, r] of profile) {
      const t = (i + frac) * step;
      if (first) shape.moveTo(r * Math.cos(t), r * Math.sin(t));
      else shape.lineTo(r * Math.cos(t), r * Math.sin(t));
      first = false;
    }
  }
  shape.closePath();
}

/** A circle as a path (a hole runs clockwise). */
function circle(path: Path, r: number, segments: number, clockwise: boolean) {
  for (let i = 0; i <= segments; i++) {
    const t = ((clockwise ? -i : i) / segments) * TAU;
    if (i === 0) path.moveTo(r * Math.cos(t), r * Math.sin(t));
    else path.lineTo(r * Math.cos(t), r * Math.sin(t));
  }
}

/** The window between the spokes at `from` and `to`: an annular sector, clockwise, the spokes' width left either side. */
function spokeWindow(from: number, to: number, { hub, rim, spoke }: WheelLayout, segments: number) {
  const path = new Path();
  const near = [from + spoke / 2 / hub, to - spoke / 2 / hub] as const;
  const far = [from + spoke / 2 / rim, to - spoke / 2 / rim] as const;
  const n = Math.max(6, Math.round((segments * (far[1] - far[0])) / TAU));
  for (let i = 0; i <= n; i++) {
    const t = near[0] + ((near[1] - near[0]) * i) / n;
    if (i === 0) path.moveTo(hub * Math.cos(t), hub * Math.sin(t));
    else path.lineTo(hub * Math.cos(t), hub * Math.sin(t));
  }
  for (let i = 0; i <= n; i++) {
    const t = far[1] - ((far[1] - far[0]) * i) / n;
    path.lineTo(rim * Math.cos(t), rim * Math.sin(t));
  }
  path.closePath();
  return path;
}

/** `outline` as a plate `thickness` thick, centred on its plane. */
function plate(outline: Shape, thickness: number): BufferGeometry {
  const geometry = new ExtrudeGeometry(outline, {
    depth: thickness,
    bevelEnabled: false,
    curveSegments: 1,
  });
  geometry.translate(0, 0, -thickness / 2);
  return geometry;
}

function wheelGeometry(shape: WheelShape): BufferGeometry {
  const segments = segmentsFor(shape.radius);
  const layout = wheelLayout(shape);
  const outline = new Shape();
  if (layout.teeth > 0) teethOutline(outline, layout);
  else circle(outline, layout.tip, segments, false);
  if (layout.inner > 0) {
    const bore = new Path();
    circle(bore, layout.inner, segments, true);
    outline.holes.push(bore);
  }
  for (let i = 0; i < layout.spokes; i++) {
    const step = TAU / layout.spokes;
    outline.holes.push(spokeWindow(i * step, (i + 1) * step, layout, segments));
  }
  return plate(outline, shape.thickness);
}

/**
 * An arm's outline: its half-width at each station along it, from its tail
 * (-x) through its pivot to its tip (+x); the outline is symmetric about x.
 * A ridged one swells a little past its pivot, as a hand does.
 */
export function armProfile({
  length,
  tail,
  width,
  tip,
  ridged,
}: ArmShape): readonly (readonly [number, number])[] {
  const w = width / 2;
  const foot = tail > 0 ? tail : w;
  return ridged
    ? [
        [-foot, w * 0.3],
        [length * 0.3, w],
        [length, w * tip],
      ]
    : [
        [-foot, w],
        [length, w * tip],
      ];
}

/** `profile` as an outline, `grown` outward on every side. */
function armOutline(profile: ReturnType<typeof armProfile>, grown: number): Shape {
  const outline = new Shape();
  const last = profile.length - 1;
  const grownAt = profile.map(
    ([x, y], i) => [i === 0 ? x - grown : i === last ? x + grown : x, y + grown] as const,
  );
  grownAt.toReversed().forEach(([x, y], i) => {
    if (i === 0) outline.moveTo(x, y);
    else outline.lineTo(x, y);
  });
  for (const [x, y] of grownAt) outline.lineTo(x, -y);
  outline.closePath();
  return outline;
}

/** A band about +z, centred on its plane; the shader draws both of its faces. */
function hoopGeometry(radius: number, width: number): BufferGeometry {
  const geometry = new CylinderGeometry(radius, radius, width, segmentsFor(radius), 1, true);
  geometry.rotateX(Math.PI / 2);
  return geometry;
}

/** A rod along +z from its foot. */
function rodGeometry(length: number, radius: number): BufferGeometry {
  const geometry = new CylinderGeometry(radius, radius, length, 14, 1);
  geometry.rotateX(Math.PI / 2);
  geometry.translate(0, 0, length / 2);
  return geometry;
}

/** A globe of `radius` as the disc it is seen as, `drawn` wide: it stands toward the eye it faces (+z), so what runs through the globe is hidden and what rings it passes before it. */
const globe = (radius: number, drawn: number): BufferGeometry =>
  new CircleGeometry(drawn, 48).translate(0, 0, radius * 0.7);

export function solidGeometry(shape: Solid): BufferGeometry {
  switch (shape.kind) {
    case "wheel":
      return wheelGeometry(shape);
    case "hoop":
      return hoopGeometry(shape.radius, shape.width);
    case "arm":
      return plate(armOutline(armProfile(shape), 0), shape.thickness);
    case "rod":
      return rodGeometry(shape.length, shape.radius);
    case "body":
      return globe(shape.radius, shape.radius);
    default:
      return shape satisfies never;
  }
}

/** Flat triangles in the XY plane from corner triples. */
function flat(corners: readonly (readonly [number, number])[]): BufferGeometry {
  const geometry = new BufferGeometry();
  const position = new Float32Array(corners.length * 3);
  corners.forEach(([x, y], i) => position.set([x, y, 0], i * 3));
  geometry.setAttribute("position", new Float32BufferAttribute(position, 3));
  geometry.setAttribute(
    "normal",
    new Float32BufferAttribute(
      new Float32Array(corners.length * 3).map((_, i) => +(i % 3 === 2)),
      3,
    ),
  );
  return geometry;
}

/** Annuli about the origin, one mesh. */
function annuli(rings: readonly (readonly [inner: number, outer: number])[]): BufferGeometry {
  const corners: (readonly [number, number])[] = [];
  for (const [inner, outer] of rings) {
    const n = segmentsFor(outer);
    for (let i = 0; i < n; i++) {
      const at = (r: number, k: number) =>
        [r * Math.cos((k / n) * TAU), r * Math.sin((k / n) * TAU)] as const;
      const [a, b, c, d] = [at(inner, i), at(outer, i), at(outer, i + 1), at(inner, i + 1)];
      corners.push(a, b, c, a, c, d);
    }
  }
  return flat(corners);
}

/** A solid's halo: its outline, a little larger. */
export function haloGeometry(shape: Solid): BufferGeometry {
  switch (shape.kind) {
    case "wheel": {
      const { tip, inner, spokes, rim, hub } = wheelLayout(shape);
      const outer = tip + HALO;
      if (spokes > 0) {
        return annuli([
          [rim - HALO, outer],
          [0, hub + HALO],
        ]);
      }
      return annuli([[Math.max(0, inner - HALO), outer]]);
    }
    case "hoop":
      return hoopGeometry(shape.radius, shape.width + 2 * HALO);
    case "arm":
      return plate(armOutline(armProfile(shape), HALO), 0.001);
    case "rod":
      return rodGeometry(shape.length, shape.radius + HALO);
    case "body":
      return globe(shape.radius, shape.radius + HALO);
    default:
      return shape satisfies never;
  }
}

/** How far behind its solid a halo is set, away from the eye (the instrument's units): past its thickness at any turn it is drawn at. */
export function haloDepth(shape: Solid): number {
  switch (shape.kind) {
    case "wheel":
    case "arm":
      return shape.thickness * 1.1 + 0.012;
    case "hoop":
    case "body":
      return 0.012;
    case "rod":
      return 2 * shape.radius + 0.012;
    default:
      return shape satisfies never;
  }
}

/** Strokes as flat ribbons, one mesh; where a run bends, each segment runs on a little into the next. */
export function inkGeometry({ strokes }: InkShape): BufferGeometry {
  const corners: (readonly [number, number])[] = [];
  const ribbon = (a: Point, b: Point, width: number, lap: number) => {
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (d === 0) return;
    const [ux, uy] = [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
    const [px, py] = [(-uy * width) / 2, (ux * width) / 2];
    const [x0, y0, x1, y1] = [a[0] - ux * lap, a[1] - uy * lap, b[0] + ux * lap, b[1] + uy * lap];
    const [p, q, r, s] = [
      [x0 + px, y0 + py],
      [x0 - px, y0 - py],
      [x1 - px, y1 - py],
      [x1 + px, y1 + py],
    ] as const;
    corners.push(p, q, r, p, r, s);
  };
  for (const { points, width } of strokes) {
    points.slice(1).forEach((b, i) => {
      const a = points[i];
      if (a !== undefined) ribbon(a, b, width, points.length > 2 ? width * 0.3 : 0);
    });
  }
  return flat(corners);
}
