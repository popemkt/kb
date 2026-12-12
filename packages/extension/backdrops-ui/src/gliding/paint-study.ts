import { PAINT_METHOD } from "@kb/backdrops";
import { knobValue } from "@kb/model";
import type { TslNode } from "@kb/scene-gpu";
import {
  Fn,
  If,
  abs,
  clamp,
  cos,
  dot,
  float,
  floor,
  fract,
  length,
  mix,
  screenUV,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { hash, hash2, gnoise } from "../gpu/noise";
import type { GpuBackdropInit, GpuLook } from "../gpu/gpu-scene";
import { mountGlidingScene } from "./gliding-scene";
import type { PainterlyUniforms } from "./painterly-post";
import { waterStrokeOffset, type WaterBrush, type GlidingUniforms } from "./gliding-shader";

type F = TslNode<"float">;
type V2 = TslNode<"vec2">;
type V3 = TslNode<"vec3">;
type Sample = (uv: V2) => V3;

// Use the selector's own ordering for GPU indices. Saved choices use stable IDs.
const methodIndex = (id: string) => PAINT_METHOD.options.findIndex((option) => option.id === id);
const paintMode = () => uniform(methodIndex(PAINT_METHOD.default));

const luma = (c: V3) => dot(c, vec3(0.22, 0.67, 0.11));

// One gesture per cell. XY locates the dab where the brush was loaded, Z is the
// footprint of its belly, and W is the paint transferred by its individual hairs.
// Staggered passes overlap. Each footprint ends inside its own cell.
const impression = Fn(([p, pitch, salt]: readonly [V2, F, F]) => {
  const angle = sin(salt.mul(2.5)).mul(0.72).sub(0.48);
  const axis = vec2(cos(angle), sin(angle)).toVar();
  const side = vec2(axis.y.negate(), axis.x);
  const span = vec2(pitch.mul(1.55), pitch.mul(0.57));
  const x = dot(p, axis).div(span.x).toVar();
  const sweep = (at: F) =>
    sin(at.mul(1.7).add(salt))
      .mul(0.72)
      .add(sin(at.mul(0.6)).mul(0.9));
  const grid = vec2(x, dot(p, side).div(span.y).sub(sweep(x)))
    .add(salt.mul(7.3))
    .toVar();
  const cell = floor(grid);
  const seed = hash2(cell.add(salt)).toVar();
  const fromCenter = fract(grid).sub(0.5).sub(seed.sub(0.5).mul(0.1)).toVar();
  const lift = fromCenter.y.add(sweep(x)).sub(sweep(x.sub(fromCenter.x)));
  const loadOffset = axis.mul(fromCenter.x.mul(span.x)).add(side.mul(lift.mul(span.y)));
  const turn = seed.x.sub(0.5).mul(0.55);
  const along = dot(fromCenter, vec2(cos(turn), sin(turn)))
    .mul(2.28)
    .toVar();
  const cross = dot(fromCenter, vec2(sin(turn).negate(), cos(turn)))
    .sub(along.mul(along).mul(seed.y.sub(0.5)).mul(0.3))
    .mul(3.15)
    .toVar();
  const fray = gnoise(vec2(cross.mul(13).add(seed.x), along.mul(4))).sub(0.5);
  const radius = abs(along.add(fray.mul(0.15)))
    .pow(4)
    .add(
      abs(cross)
        .mul(float(0.92).add(along.mul(0.25)))
        .pow(3),
    )
    .toVar();
  const belly = float(1)
    .sub(smoothstep(0.65, 1, radius))
    .toVar();
  const wobble = gnoise(vec2(along.mul(2.8).add(salt), cross.mul(1.9)));
  const hairs = cos(cross.mul(pitch.mul(0.23).add(4)).add(wobble.mul(3)))
    .mul(0.5)
    .add(0.5);
  const load = gnoise(vec2(along.mul(4).add(seed.x.mul(39)), floor(cross.mul(11))));
  const drag = hairs.mul(smoothstep(0.23, 0.67, load)).mul(belly);
  return vec4(loadOffset, belly, drag);
}).setLayout({
  name: "kbPaintImpression",
  type: "vec4",
  inputs: [
    { name: "p", type: "vec2" },
    { name: "pitch", type: "float" },
    { name: "salt", type: "float" },
  ],
});

// Mix the blue-green water pigments separately from the warm ivory and metal.
const pigment = Fn(([c]: readonly [V3]) => {
  const water = smoothstep(0.006, 0.065, c.b.sub(c.r)).mul(smoothstep(0, 0.035, c.g.sub(c.r)));
  const sea = vec3(c.r.mul(0.27), c.g.mul(0.67).add(c.b.mul(0.06)), c.b.mul(0.66));
  return mix(c, sea, water);
}).setLayout({ name: "kbGlidingPigment", type: "vec3", inputs: [{ name: "color", type: "vec3" }] });

// A brush picks up one pigment load at the centre of each dab. Only the
// drier parts of the moving wash expose individual hairs.
function seaBrush(
  ocean: GlidingUniforms,
  paper: PainterlyUniforms,
  mode: ReturnType<typeof paintMode>,
): WaterBrush {
  return (tone, flow, pigmentGrain) => {
    const result = tone.toVar();
    If(mode.equal(methodIndex("sea")), () => {
      const pos = screenUV
        .mul(vec2(ocean.aspect, 1))
        .add(waterStrokeOffset(ocean))
        .add(flow.mul(0.045))
        .mul(760)
        .toVar();
      const dry = smoothstep(0.5, 0.8, pigmentGrain).toVar();
      const strength = paper.brush;
      for (const [pitch, salt] of [
        [144, 2],
        [106, 3.4],
        [71, 7.1],
        [42, 1.5],
      ] as const) {
        const mark = impression(pos, float(pitch), float(salt)).toVar();
        const load = gnoise(pos.sub(mark.xy).mul(0.012).add(salt)).sub(0.5);
        const stroke = load
          .mul(mark.z)
          .mul(0.12)
          .add(mark.w.sub(mark.z.mul(0.21)).mul(dry).mul(0.11));
        result.addAssign(stroke.mul(strength));
      }
    });
    return result;
  };
}

function paintFinish(
  u: PainterlyUniforms,
  ocean: GlidingUniforms,
  method: ReturnType<typeof paintMode>,
) {
  return (sample: Sample) =>
    Fn(() => {
      const pixel = screenUV.div(u.texel).toVar();
      const waterPixel = pixel.add(waterStrokeOffset(ocean).div(u.texel.y)).toVar();
      const tooth = hash(floor(pixel)).sub(0.5).toVar();
      const grain = gnoise(pixel.mul(0.32)).sub(0.5).toVar();
      const scale = clamp(float(1).div(u.texel.y).div(760), 0.64, 1.5)
        .mul(mix(0.7, 1.3, clamp(u.brush.mul(0.5), 0, 1)))
        .toVar();
      const guide = (uv: V2) => pigment(sample(clamp(uv, vec2(0.001), vec2(0.999))));
      const out = vec3(0.011, 0.083, 0.1).toVar();

      If(method.equal(methodIndex("sea")), () => {
        out.assign(guide(screenUV));
      })
        .ElseIf(method.equal(methodIndex("bristle")), () => {
          // Approved study: crossing sweeps of broken bristles within the underlying wash.
          const wash = guide(screenUV).toVar();
          const drag = float(0).toVar();
          for (const [pitch, salt] of [
            [173, 2],
            [124, 3.4],
            [96, 7.1],
          ] as const) {
            const mark = impression(waterPixel, scale.mul(pitch), float(salt)).toVar();
            drag.addAssign(mark.w.sub(mark.z.mul(0.23)));
          }
          const edge = abs(luma(wash).sub(luma(guide(screenUV.add(u.texel.mul(vec2(1.5, -2)))))));
          const skip = smoothstep(0.035, 0.24, edge).mul(clamp(tooth.add(grain), 0, 1));
          out.assign(
            wash
              .mul(float(1).add(drag.mul(0.33)).sub(skip.mul(0.48)))
              .add(vec3(0.004, 0.015, 0.017).mul(drag)),
          );
        })
        .Else(() => {
          // Repaint on a dark ground. Each pass can deposit only the pigment picked up
          // at the centre of its own stroke. Gaps expose the previous layer.
          const dab = (position: V2, pitch: number, salt: number, wetness: number) => {
            const mark = impression(position, scale.mul(pitch), float(salt)).toVar();
            const color = guide(screenUV.sub(mark.xy.mul(u.texel))).toVar();
            const opacity = mark.z.mul(wetness).add(mark.w.mul(1 - wetness));
            const pickup = color.mul(float(0.92).add(mark.w.mul(0.34)));
            out.assign(mix(out, pickup, opacity));
          };
          for (const [pitch, salt] of [
            [114, 0.3],
            [96, 1.5],
            [72, 2.9],
            [51, 4.2],
            [37, 6.8],
          ] as const)
            dab(waterPixel, pitch, salt, 0.94);
          If(method.equal(methodIndex("strokes")), () => {
            for (const [pitch, salt] of [
              [30, 1.9],
              [20, 4.7],
              [15, 7.8],
              [9, 0.6],
              [5, 3.6],
            ] as const)
              dab(pixel, pitch, salt, 0.72);
            // A pointed brush picks out high-contrast details left unresolved by the flats.
            const nib = impression(pixel, scale.mul(3.2), float(2.3)).toVar();
            const tip = guide(screenUV.sub(u.texel.mul(nib.xy))).toVar();
            const error = length(tip.sub(out));
            const pressure = smoothstep(0.048, 0.4, error);
            out.assign(mix(out, tip, pressure.mul(nib.z.mul(0.84).add(nib.w.mul(0.16)))));
          });
        });
      return clamp(out.mul(float(1).add(tooth.mul(0.08).add(grain.mul(0.11)).mul(u.paper))), 0, 1);
    })();
}

export function mountPaintStudy(host: HTMLElement, init: GpuBackdropInit) {
  return mountGlidingScene(host, init, (paper, ocean) => {
    const mode = paintMode();
    return {
      brush: seaBrush(ocean, paper, mode),
      finish: paintFinish(paper, ocean, mode),
      setLook(look: GpuLook) {
        const choice = knobValue(look.knobs, PAINT_METHOD);
        mode.value = methodIndex(choice);
      },
    };
  });
}
