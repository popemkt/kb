/**
 * The drawing's bare lines (T1, `LineShape`): centre lines, orbits, the
 * lines of a constellation, and those a drawing carries from one view to
 * another. Each segment is an instanced quad drawn out on the page to its
 * line's width in pixels, so a line is as wide at any turn and size and
 * runs true through the depth between its ends: what lies nearer hides it.
 */
import {
  Fn,
  abs,
  cameraProjectionMatrix,
  cameraViewMatrix,
  float,
  fract,
  instancedDynamicBufferAttribute,
  length,
  max,
  min,
  mix,
  normalize,
  positionGeometry,
  screenUV,
  step,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import {
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedMesh,
  MeshBasicNodeMaterial,
  PlaneGeometry,
  type Vector3,
} from "three/webgpu";
import type { Grounds } from "../gpu/gpu-scene";
import type { textScrim } from "../gpu/text-scrim";
import type { LineStyle } from "./schematic";
import type { Rgb, F } from "../astral-shared/tsl";
import { nightInk } from "./schematic-shader";
import { past, stroke } from "./ink";
import type { AstralUniforms } from "./uniforms";

const STYLES: readonly LineStyle[] = ["solid", "dash", "axis", "dot"];

/** A line's segment as the page draws it this frame. */
interface Drawn {
  readonly from: Vector3;
  readonly to: Vector3;
  /** Against a contour of weight 1. */
  readonly weight: number;
  readonly style: LineStyle;
  readonly rgb: Rgb;
  readonly alpha: number;
  /** How far along its line it begins (frame units), so a broken line's dashes run on from segment to segment. */
  readonly along?: number;
}

/** How a line is broken at `at` CSS pixels along it: 1 where it is inked. */
function broken(style: F, at: F, ratio: F): F {
  /** Inked from `from` to `to` of every `period`. */
  const dash = (period: number, from: number, to: number): F => {
    const s = fract(at.div(period)).mul(period);
    return past(min(s.sub(from), float(to).sub(s)).mul(ratio));
  };
  const is = (i: number): F => step(abs(style.sub(i)), 0.5);
  return is(0)
    .add(is(1).mul(dash(7, 1, 5)))
    .add(is(2).mul(max(dash(23, 1, 15), dash(23, 18, 20))))
    .add(is(3).mul(dash(5, 1.5, 3)));
}

/** What a line keeps of its ink where the page's words stand on it (`textScrim`). */
export const besideWords = (scrim: ReturnType<typeof textScrim>): F =>
  scrim
    .under(vec2(screenUV.x, float(1).sub(screenUV.y)))
    .mul(0.8)
    .oneMinus();

const read = (attribute: InstancedBufferAttribute) =>
  instancedDynamicBufferAttribute<"vec4">(attribute, "vec4");

/** A layer of up to `capacity` segments, set each frame. */
export function lineLayer(
  u: AstralUniforms,
  grounds: Grounds,
  scrim: ReturnType<typeof textScrim>,
  capacity: number,
) {
  const count = Math.max(1, capacity);
  const four = () => {
    const attribute = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
    attribute.setUsage(DynamicDrawUsage);
    return attribute;
  };
  const [starts, ends, inks, runs] = [four(), four(), four(), four()];
  const a = read(starts);
  const b = read(ends);
  const ink = read(inks);
  const run = read(runs);

  const material = new MeshBasicNodeMaterial();
  material.transparent = true;
  material.depthWrite = false;
  const wide = a.w.mul(u.line);
  // A pixel past its edge on either side, for the line to fade in.
  const half = wide.mul(0.5).add(1);
  const reach = b.xy.sub(a.xy);
  const way = normalize(reach.add(vec2(1e-7, 0)));
  const at = mix(a.xyz, b.xyz, positionGeometry.x.add(0.5));
  const off = vec2(way.y.negate(), way.x).mul(positionGeometry.y.mul(2)).mul(half).mul(u.px);
  material.vertexNode = cameraProjectionMatrix
    .mul(cameraViewMatrix)
    .mul(vec4(at.add(vec3(off, 0)), 1));
  const across = varying(positionGeometry.y.mul(2).mul(half));
  const along = varying(run.x.add(length(reach).mul(positionGeometry.x.add(0.5))));
  const deep = varying(at.z);
  material.colorNode = Fn(() => {
    const haze = deep
      .negate()
      .div(u.hero.w.max(1e-4))
      .sub(u.recede.x)
      .div(u.recede.y)
      .clamp(0, 1)
      .mul(u.recede.z);
    const cover = stroke(across, wide).mul(broken(b.w, along.div(u.px).div(u.ratio), u.ratio));
    const night = grounds.ground.add(nightInk(ink.xyz, haze));
    const day = grounds.paint(ink.xyz);
    return vec4(
      mix(day, night, u.dark),
      cover
        .mul(ink.w)
        .mul(besideWords(scrim))
        .mul(mix(haze.mul(0.66).oneMinus(), float(1), u.dark)),
    );
  })();

  const quad = new PlaneGeometry(1, 1);
  const mesh = new InstancedMesh(quad, material, count);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  let drawn = 0;
  return {
    mesh,
    begin: () => {
      drawn = 0;
    },
    draw: ({ from, to, weight, style, rgb, alpha, along: start = 0 }: Drawn) => {
      if (drawn >= count || alpha <= 0.002) return;
      starts.setXYZW(drawn, from.x, from.y, from.z, weight);
      ends.setXYZW(drawn, to.x, to.y, to.z, STYLES.indexOf(style));
      inks.setXYZW(drawn, rgb[0], rgb[1], rgb[2], alpha);
      runs.setX(drawn, start);
      drawn += 1;
    },
    end: () => {
      mesh.count = drawn;
      mesh.visible = drawn > 0;
      for (const attribute of [starts, ends, inks, runs]) attribute.needsUpdate = true;
    },
    dispose: () => {
      material.dispose();
      quad.dispose();
      mesh.dispose();
    },
  };
}
export type LineLayer = ReturnType<typeof lineLayer>;
