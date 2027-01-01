import {
  Fn,
  If,
  abs,
  float,
  log2,
  screenSize,
  screenUV,
  sin,
  cos,
  exp,
  mix,
  smoothstep as s,
  texture,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import type { Texture } from "three/webgpu";
import type { TslNode, PictureSampler } from "@kb/scene-gpu";
import { type F, type V, type RGB, type Tide, gauss, position, expose, opening } from "./light";
import { SPINE } from "./painting";
import type { Grounds } from "../gpu/gpu-scene";

// Refraction follows the barrel, the meniscus clings more strongly
// at the silhouette. The chin scatters the warm surface light.
function soaked(skin: RGB, d: F, local: V, upper: F) {
  const blue = mix(
    vec3(0.044, 0.296, 0.5),
    vec3(0.049, 0.169, 0.381),
    s(0.13, 0.23, skin.b).oneMinus(),
  );
  const seam = s(0.39, 0.67, skin.b.sub(skin.g));
  const wet = mix(
    skin.mul(vec3(0.17, 0.38, 0.45)).add(vec3(0.043, 0.146, 0.387)),
    skin.mul(vec3(0.717, 0.609, 0.562)).add(blue),
    upper,
  ).toVar();
  wet.assign(mix(wet, vec3(0.015, 0.043, 0.174), s(0.077, 0.126, skin.b).oneMinus().mul(upper)));
  wet.assign(mix(wet, vec3(0.15, 0.91, 1.1), seam.mul(upper)));
  wet.assign(
    mix(
      wet,
      vec3(1.12, 0.98, 0.845),
      s(0.64, 0.94, skin.r)
        .mul(upper)
        .mul(s(-0.25, 0, d)),
    ),
  );
  const line = s(0.15, 0.998, sin(local.x.mul(48).add(local.y.mul(11))))
    .oneMinus()
    .max(s(0.015, 0.068, abs(local.y)))
    .mul(upper)
    .max(upper.oneMinus().mul(0.108));
  const cyan = vec3(0.08, 0.76, 1)
    .mul(exp(abs(d).mul(-36)))
    .mul(upper.mul(0.52).add(0.1));
  const shoulder = gauss(local.x.sub(0.351).mul(14)).mul(s(0.014, 0.068, local.y));
  const foam = vec3(0.55, 0.998, 1.11)
    .mul(gauss(d.mul(382)))
    .mul(line)
    .mul(shoulder.mul(-0.72).add(1));
  const amber = s(0.026, 0.241, skin.r.sub(skin.g)).mul(s(-0.13, 0.136, skin.g.sub(skin.b)));
  const gold = mix(wet, vec3(1.39, 0.83, 0.218), amber);
  return mix(skin, gold.add(cyan), s(-0.002, 0.002, d).oneMinus()).add(foam);
}
function whale(u: Tide, sheet: Texture, p: V, pose: TslNode<"vec4">, d: F) {
  const a = pose.w,
    delta = p.sub(pose.xy).div(pose.z);
  const x = delta.x
    .mul(cos(a))
    .add(delta.y.mul(sin(a)))
    .toVar();
  const beat = u.time.mul(pose.z.div(u.zoom).mul(-0.83).add(2.01));
  const result = vec4(0).toVar();
  const localY = delta.y
    .mul(cos(a))
    .sub(delta.x.mul(sin(a)))
    .toVar();
  If(x.greaterThan(-0.032).and(x.lessThan(1.228)).and(abs(localY).lessThan(0.264)), () => {
    const wave = sin(x.mul(5.8).add(1.31).sub(beat)).mul(0.045).mul(x.mul(x));
    const y = localY.sub(wave).toVar();

    const at = vec2(x.mul(1000).add(SPINE.x).div(1280), y.mul(1000).add(SPINE.y).div(512)).toVar();
    const level = log2(float(1740).div(screenSize.y.mul(pose.z)));
    const skin = texture(sheet, at).level(level).toVar();
    // The flipper has its own pivot and trails the shoulder by half a beat.
    const hinge = vec2(0.262, 0.03);
    const arm = vec2(x, y).sub(hinge);
    const turn = sin(beat.sub(0.62)).mul(0.182);
    const fin = vec2(
      arm.x.mul(cos(turn)).add(arm.y.mul(sin(turn))),
      arm.y.mul(cos(turn)).sub(arm.x.mul(sin(turn))),
    ).add(hinge);
    const flap = texture(
      sheet,
      vec2(110, 325)
        .add(fin.mul(820))
        .div(vec2(1280, 512))
        .clamp(vec2(0.21, 0.623), vec2(0.51, 0.965)),
    ).level(level);
    const cover = skin.a.mul(
      s(0.584, 0.602, at.y)
        .oneMinus()
        .min(
          s(0.45, 0.467, at.y)
            .oneMinus()
            .max(s(0.598, 0.634, at.x).oneMinus()),
        ),
    );
    const alpha = cover.add(flap.a.mul(cover.oneMinus()));
    const pigment = mix(skin.rgb, flap.rgb, flap.a.max(cover.oneMinus()));
    const meniscus = d.sub(gauss(y.mul(14)).mul(0.009)).toVar();
    const upper = s(0.312, 0.418, p.y.add(p.x.div(u.zoom).mul(0.244))).oneMinus();
    const wet = soaked(pigment, meniscus, vec2(x, y), upper);
    const day = opening(u, p).mul(upper);
    const incident = day.mul(s(0.303, 0.793, pigment.g));
    result.assign(
      vec4(
        wet
          .mul(
            vec3(1).sub(
              vec3(0, 0.369, 0.207)
                .mul(day)
                .mul(s(0.24, 0.8, pigment.g).oneMinus()),
            ),
          )
          .add(vec3(0.319, 0.106, 0.02).mul(incident))
          .add(
            vec3(0.8, 1, 0.99)
              .mul(day)
              .mul(alpha.oneMinus())
              .mul(s(-0.062, -0.036, y).oneMinus()),
          ),
        alpha,
      ),
    );
  });
  return result;
}
export function migration(u: Tide, world: PictureSampler, sheet: Texture, grounds: Grounds) {
  return Fn(() => {
    const p = position(u, screenUV);
    const field = world(screenUV).toVar();
    const c = field.rgb.toVar();
    const d = field.a;
    const near = p.sub(u.tilt.mul(vec2(0.036, 0.024)));
    // Depth takes the indigo flank first. The throat still catches
    // light long after the rest of the animal has gone into the blue.
    const sink = (skin: TslNode<"vec4">, visibility: F) => {
      const light = s(0.29, 0.86, skin.r);
      const blue = mix(vec3(0.027, 0.067, 0.191), vec3(0.028, 0.175, 0.446), s(-0.51, 0.32, p.x));
      const distance = s(-3.81, -1.62, p.x.div(u.zoom)).oneMinus();
      const amount = s(0.1, 0.96, visibility.sub(distance.mul(0.85)).add(light.mul(0.233)));
      const pigment = mix(blue, skin.rgb, amount);
      c.assign(mix(c, pigment, skin.a.mul(s(0, 0.69, visibility))));
    };
    const far = vec4(
      sin(u.time.mul(0.064)).mul(0.194).sub(1.018).mul(u.zoom),
      sin(u.time.mul(0.14)).mul(0.019).add(0.567),
      u.zoom.mul(0.181),
      cos(u.time.mul(0.157)).mul(0.109),
    );
    const pilgrim = whale(u, sheet, p, far, float(0.2));
    c.assign(mix(c, vec3(0.142, 0.379, 0.73).add(pilgrim.rgb.mul(0.43)), pilgrim.a.mul(0.61)));
    // The two adults occupy opposite halves during the handover.
    // Evaluate the drawing only once, whichever one the ray meets.
    const east = u.visible.z.greaterThan(0).and(near.x.greaterThan(0));
    const mother = whale(u, sheet, near, east.select(u.next, u.body), d);
    const calf = whale(u, sheet, near, u.calf, d);
    sink(calf, u.visible.y);
    sink(mother, east.select(u.visible.z, u.visible.x));
    return expose(c, u, grounds, p);
  })();
}
