/** How the ground is painted: what its maps say it is, its grain finer than they tell, and the lamps of its towns. */
import { Mesh, MeshBasicNodeMaterial } from "three/webgpu";
import {
  Fn,
  attribute,
  float,
  max,
  mix,
  smoothstep,
  texture,
  varying,
  vec2,
  vec3,
} from "three/tsl";
import { gnoise } from "../gpu/noise";
import type { Show } from "../open-sky/easel";
import { lit, pointOf, type F, type Setting } from "./air";
import type { Ground } from "./ground";

/** The line a brush leaves, where `of` passes `past`. */
const edge = (past: number, of: F): F => smoothstep(past - 0.03, past + 0.03, of);

/** A land's round in units, for grain that is as fine across it as along. */
const ROUND = 60;

export function land(setting: Setting, show: Show, { ground, facing, ink }: Ground): Mesh {
  const material = new MeshBasicNodeMaterial();
  material.fog = false;
  const spot = varying(attribute<"vec3">("spot", "vec3"));
  material.colorNode = Fn(() => {
    const point = pointOf(setting);
    const { far, at } = point;
    const faced = texture(facing, spot.xy).toVar();
    const told = texture(ink, spot.xy).toVar();
    const normal = faced.xyz.mul(2).sub(1).normalize().toVar();
    // Tufts and stones: seen near by, gone before they could shimmer.
    const pixel = setting.u.pixel.mul(far).toVar();
    const q = vec2(spot.x.mul(ROUND), at.x.add(at.z)).toVar();
    const grain = gnoise(q.mul(3.1))
      .sub(0.5)
      .mul(smoothstep(0.3, 0.1, pixel))
      .add(
        gnoise(q.mul(8.7))
          .sub(0.5)
          .mul(smoothstep(0.1, 0.03, pixel)),
      )
      .toVar();
    const base = told.rgb.mul(grain.mul(0.3).add(1)).toVar();
    // Where nothing grows, rock: laid down in beds one on another, each a little darker or lighter, and split.
    const green = told.g.sub(max(told.r, told.b)).toVar();
    const rock = smoothstep(0.05, 0.01, green)
      .mul(smoothstep(0.1, 0.02, told.b.sub(told.r)))
      .mul(smoothstep(0.34, 0.12, pixel))
      .toVar();
    const bent = gnoise(q.mul(0.55)).mul(1.7);
    const bed = gnoise(vec2(q.x.mul(0.35), spot.z.mul(3.1).add(bent))).toVar();
    const split = gnoise(vec2(q.x.mul(2.7).add(bent), spot.z.mul(0.8))).toVar();
    base.mulAssign(
      edge(0.42, bed).mul(0.16).add(edge(0.6, bed).mul(0.14)).sub(0.14).mul(rock).add(1),
    );
    base.mulAssign(edge(0.7, split).mul(-0.16).mul(rock).add(1));
    // Where something does, it grows in patches.
    const patch = gnoise(q.mul(0.9))
      .mul(0.7)
      .add(gnoise(q.mul(2.9)).mul(0.3))
      .toVar();
    base.mulAssign(
      mix(
        vec3(1, 1, 1),
        mix(vec3(0.8, 0.9, 0.92), vec3(1.1, 1.06, 0.86), edge(0.5, patch)),
        smoothstep(0.03, 0.12, green)
          .mul(smoothstep(0.5, 0.2, pixel))
          .mul(0.8),
      ),
    );
    const graze = point.look.dot(normal).negate().clamp(0, 1);
    return show(
      lit(setting, point, {
        base,
        normal: normal.add(vec3(grain, grain.negate(), grain).mul(0.16)).normalize(),
        open: faced.w,
        inside: graze.mul(3.6),
        // Standing water, in the paddies, is the sky's.
        gloss: smoothstep(0.12, 0.3, max(told.b.sub(told.r), float(0))).mul(0.8),
        town: told.w,
        foot: mix(float(0.35), float(1.15), smoothstep(0.4, 0.75, gnoise(q.mul(1.3)))),
      }),
    );
  })();
  const mesh = new Mesh(ground, material);
  mesh.frustumCulled = false;
  return mesh;
}
