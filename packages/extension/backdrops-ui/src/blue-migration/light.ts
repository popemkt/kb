import {
  sin,
  float,
  clamp,
  dot,
  exp,
  length,
  max,
  min,
  mix,
  smoothstep as s,
  texture,
  uniform,
  vec2,
  vec3,
} from "three/tsl";
import { Vector2, Vector3, Vector4, type Texture } from "three/webgpu";
import { linearFromSrgb, type TslNode } from "@kb/scene-gpu";
import type { Grounds } from "../gpu/gpu-scene";

export type F = TslNode<"float">;
export type V = TslNode<"vec2">;
export type RGB = TslNode<"vec3">;
export const gauss = (x: F) => exp(x.mul(x).negate());
export const peak = (d: F, width: number) =>
  d
    .mul(d)
    .div(width * width)
    .add(1)
    .reciprocal();
export function uniforms(noise: Texture) {
  const jitter = (p: V) => texture(noise, p.div(256)).level(float(0)).xy;
  const flow = (p: V) =>
    jitter(p)
      .mul(0.59)
      .add(jitter(p.yx.mul(vec2(-2.09, 2.09))).mul(0.28))
      .add(jitter(p.mul(4.57)).mul(0.13));
  return {
    time: uniform(0),
    dark: uniform(1),
    aspect: uniform(1),
    center: uniform(new Vector2()),
    zoom: uniform(1),
    sun: uniform(new Vector2()),
    body: uniform(new Vector4()),
    calf: uniform(new Vector4()),
    next: uniform(new Vector4()),
    tilt: uniform(new Vector2()),
    age: uniform(0),
    press: uniform(new Vector3(0, 0, 5)),
    wave: uniform(new Vector2()),
    light: uniform(0),
    stars: uniform(1),
    visible: uniform(new Vector3()),
    jitter,
    flow,
    glow: uniform(1),
    radiance: uniform(1),
  };
}
export type Tide = ReturnType<typeof uniforms>;

export const position = (u: Tide, at: V) =>
  vec2(at.x.sub(0.5).mul(u.aspect).sub(u.center.x), at.y.sub(u.center.y))
    .sub(u.tilt.mul(0.014))
    .toVar();
/** Day breaks above the upper sea. The same opening lights the
 * surface, submerged ice planes and shoulder. */
export function opening(u: Tide, p: V) {
  const x = p.x.div(u.zoom).add(0.89).add(p.y.mul(0.34));
  return gauss(x.mul(0.754)).mul(u.dark.oneMinus());
}

// GAP [[01MB834J22D5QEH9Z9R3B0FKZ4]] The day side also gives the
// page's dark breadcrumb ink a bright ground.
export function daylight(u: Tide, p: V, wet: RGB, roof: F) {
  const local = p.x.div(u.zoom).add(0.65);
  const t = u.time.mul(0.083);
  const beam = local.div(p.y.add(0.418)).add(sin(t.mul(3)).mul(0.019));
  const shaft = u.flow(vec2(beam.mul(5.1), t)).x.toVar();
  const rays = u.jitter(vec2(beam.mul(49), t.negate())).y;
  const surface = u.flow(vec2(local.mul(8).add(t), p.y.mul(65).sub(shaft))).x;
  const penumbra = shaft.sub(0.49).mul(0.58).add(rays.sub(0.5).mul(0.103));
  const aperture = opening(u, p).toVar();
  const lit = aperture
    .mul(0.59)
    .add(0.41)
    .mul(u.dark.oneMinus())
    .mul(s(-0.015, 0.012, roof).oneMinus());
  const depth = p.y.add(aperture.oneMinus().mul(0.063)).sub(penumbra.mul(0.242));
  // A broad penumbra between the sunward shallows and the luminous lip.
  const clear = mix(vec3(0.732, 0.954, 1.252), vec3(0.233, 0.761, 1.187), s(0.047, 0.258, depth));
  const blue = mix(clear, vec3(0.068, 0.435, 0.935), s(0.196, 0.39, depth));
  const deep = mix(blue, vec3(0.036, 0.209, 0.561), s(-0.238, -0.096, roof));
  const day = deep.add(vec3(0.26, 0.153, 0.101).mul(penumbra)).add(
    vec3(0.79, 0.45, 0.25)
      .mul(gauss(p.y.mul(9)))
      .mul(surface.sub(0.44)),
  );
  return wet.add(
    day
      .sub(vec3(0.027, 0.061, 0.203))
      .mul(lit)
      .mul(wet.mul(-0.91).add(1).clamp()),
  );
}
// Light through the bank. Trace toward the sun through successively
// wider footprints. A thin cap transmits warm light, a thick one turns
// violet at its base. Directional shading follows its smoothed normal.
function clouds(u: Tide, bank: Texture, q: V, dye: V, air: RGB) {
  const pos = q
    .add(u.flow(q.mul(34)).sub(0.5).mul(0.012))
    .add(u.jitter(q.mul(94)).sub(0.5).mul(0.0018));
  const at = vec2(pos.x.mul(0.2).add(0.5), pos.y).toVar();
  const normal = texture(bank, at).level(float(1.28)).toVar();
  const toward = u.sun.sub(q).sub(vec2(0, 0.152)).normalize().toVar();
  const step = toward.mul(vec2(0.2, 1));
  const near = texture(bank, at.add(step.mul(0.018)))
    .level(float(2.7))
    .toVar();
  const far = texture(bank, at.add(step.mul(0.061)))
    .level(float(4.4))
    .toVar();
  const light = dot(normal.xy.sub(normal.a.mul(0.5)).mul(2), toward);
  const facing = light.add(dye.x.sub(0.5).mul(0.162));
  const shelter = near.z.sub(normal.z).mul(1.23).add(far.z.sub(normal.z).mul(0.55));
  const lit = facing.sub(shelter).add(near.a.oneMinus().mul(0.42));
  const lavender = mix(vec3(0.305, 0.399, 0.797), vec3(0.648, 0.739, 0.985), s(-0.54, 0.32, lit));
  const sun = mix(
    vec3(0.876, 0.854, 1),
    vec3(1.43, 1.29, 0.978).sub(vec3(0, 0.263, 0.194).mul(gauss(q.x.add(1.81).mul(1.95)))),
    s(0.245, 0.76, lit),
  );
  const body = mix(lavender, sun, s(0.12, 0.46, lit));
  const haze = s(0.543, 0.79, q.y).mul(0.85);
  const veil = mix(body, vec3(0.687, 0.824, 1.06), haze);
  return mix(air, veil, normal.a);
}

export function sky(u: Tide, bank: Texture, p: V) {
  const q = vec2(p.x.add(sin(u.time.mul(0.065)).mul(0.036)), p.y).toVar();
  const dye = u.flow(q.mul(vec2(2.8, 24))).toVar();
  const feather = u.flow(q.mul(vec2(1.6, 10)).add(dye)).toVar();
  const c = mix(vec3(0.127, 0.089, 0.483), vec3(0.074, 0.39, 0.857), s(-0.08, 0.58, p.y)).toVar();
  c.assign(
    mix(c, vec3(0.96, 0.978, 1.05), s(0.456, 0.771, p.y.add(feather.y.sub(0.49).mul(0.11)))),
  );
  c.addAssign(s(0.57, 0.94, feather.x).mul(vec3(0.22, 0.204, 0.127)));
  c.assign(clouds(u, bank, q, dye, c));
  const ray = p.sub(u.sun).div(u.zoom.mul(0.65).add(0.35)).toVar(),
    d = max(length(ray), 0.001).toVar();
  const angle = ray.div(d);
  const beam = u
    .jitter(angle.mul(17).add(u.time.mul(0.055)))
    .x.mul(0.59)
    .add(u.jitter(angle.mul(75).sub(u.time.mul(0.027))).x.mul(0.41))
    .toVar();
  c.addAssign(
    vec3(1, 0.86, 0.55)
      .mul(u.radiance)
      .mul(
        peak(d, 0.092)
          .mul(0.547)
          .add(peak(d, 0.031).mul(1.19))
          .add(peak(d, 0.243).mul(beam).mul(0.34)),
      ),
  );
  c.addAssign(vec3(0.25, 0.15, 0.105).mul(peak(ray.y, 0.003)).mul(peak(ray.x, 0.47)));
  return c;
}
export function expose(c: RGB, u: Tide, grounds: Grounds, p: V) {
  // Preserve the colour of a bright reflection before the display
  // transform. Only the direct solar disc goes through at full energy.
  const high = max(c.sub(0.857), vec3(0));
  const roll = min(c, vec3(0.857)).add(high.mul(0.15).div(high.add(0.15)));
  const disc = gauss(length(p.sub(u.sun)).mul(9.8).div(u.zoom.mul(0.65).add(0.35)));
  const linear = linearFromSrgb(clamp(mix(roll, c, disc), 0, 1.6)).toVar();
  return mix(grounds.paint(min(linear, vec3(1))), linear, u.dark);
}
