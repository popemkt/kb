import {
  attribute,
  fwidth,
  float,
  Fn,
  mix,
  screenUV,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { DoubleSide, MeshBasicNodeMaterial, Vector2, type Matrix4 } from "three/webgpu";
import type { TslNode } from "@kb/scene-gpu";
import { gnoise } from "../gpu/noise";
import { binding } from "./binding";
import type { Cord } from "./silk";
import { SHORE } from "./loom";

type F = TslNode<"float">;

export function lighting() {
  return {
    dark: uniform(1),
    time: uniform(0),
    rim: uniform(1),
    pulse: uniform(0),
    warmth: uniform(0),
    stars: uniform(1),
    spread: uniform(1),
    water: uniform(1),
    size: uniform(new Vector2(960, 360)),
    hook: uniform(new Vector2(180, 0)),
    matrices: new Array<Matrix4>(),
    camera: uniform(0),
    seed: uniform(7),
  };
}

export type Light = ReturnType<typeof lighting>;

export function locus(u: Light) {
  return screenUV
    .mul(u.size)
    .sub(vec2(u.size.x.mul(0.5), 0))
    .sub(u.hook);
}

function stroke(u: Light) {
  // Absolute signed distance, radius, blur and material coordinate.
  const fiber = attribute("yarn", "vec4");
  const info = attribute("dye", "vec4");
  const cross = fiber.x.div(fiber.y.max(0.001)).clamp(-1, 1);
  const warmth = smoothstep(0, 0.085, info.w.sub(u.pulse).abs()).oneMinus().mul(u.warmth);
  return {
    cross,
    d: fiber.x,
    r: fiber.y,
    sigma: fiber.z,
    length: fiber.w,
    key: info.x,
    value: info.y,
    phase: info.z,
    signal: info.w,
    warmth,
  };
}
type Dye = ReturnType<typeof stroke>;

/** A broken reflection on the individual plies, and a continuous grazing
 * light across the whole bundle. Attenuate detail finer than a pixel. */
function plait(u: Light, a: Dye, key: F) {
  const { cross, value, phase, warmth } = a;
  const p = locus(u);
  const across = phase.add(key.mul(cross).mul(0.586)).clamp(-1, 1);
  const grazing = key.mul(cross);
  // Follow the two sides of each V in material coordinates. These
  // octaves are filtered independently as they approach a device pixel.
  const edgeOfBraid = a.key.add(cross.mul(0.586)).abs();
  const chevron = a.length
    .mul(0.94)
    .sub(edgeOfBraid.mul(5.7))
    .add(a.length.mul(0.23).sin().mul(0.44));
  const fine = cross.mul(12.5).add(chevron.mul(0.79)).add(a.length.mul(0.44).sin());
  const yarn = chevron.sin().mul(smoothstep(4.5, 1.7, fwidth(chevron)));
  const strand = fine.sin().mul(smoothstep(5.8, 1.3, fwidth(fine)));
  const crown = float(1).sub(cross.mul(cross)).max(0).sqrt();
  const scatter = yarn.mul(0.24).add(strand.mul(0.16)).add(crown.mul(0.46)).add(0.57);
  const edge = smoothstep(0.27, 0.87, across);
  const nap = smoothstep(0.14, 0.84, grazing.add(yarn.mul(0.21)));
  const hot = smoothstep(29, -63, p.x).mul(0.91).add(0.11);
  const shade = vec3(0.093, 0.0018, 0.013).mul(scatter);
  const body = vec3(0.79, 0.009, 0.025)
    .mul(smoothstep(-0.68, 0.81, across).mul(scatter).mul(0.91).add(nap.mul(0.21)))
    .mul(hot.mul(0.68).add(0.37));
  const spark = yarn.mul(0.78).add(strand.mul(0.38)).add(grazing.mul(0.52));
  const sheenBreak = a.length.mul(0.376).add(phase.mul(2.75)).sin().mul(0.38).add(0.68);
  const sparkle = smoothstep(0.45, 1.24, spark).mul(crown).mul(sheenBreak);
  const sheen = nap.mul(edge.add(0.17)).add(edge.mul(edge)).mul(yarn.mul(0.37).add(0.72));
  const transmission = smoothstep(-105, -257, p.x).mul(0.32);
  const rim = sheen.add(sparkle).mul(hot.mul(hot)).add(transmission);
  const reflected = smoothstep(0.41, 0.97, cross.abs()).mul(yarn.mul(0.35).add(0.71));
  const glow = vec3(2.04, 0.54, 0.147)
    .mul(rim)
    .add(vec3(0.175, 0.032, 0.026).mul(reflected))
    .add(vec3(0.92, 0.46, 0.35).mul(sparkle).mul(0.11))
    .mul(u.rim);
  const glimmer = across.mul(4.1).add(a.length.mul(0.23)).sin().mul(0.16).add(0.84);
  const fire = warmth
    .mul(vec3(2.55, 0.67, 0.21))
    .mul(glimmer)
    .mul(nap.add(0.21))
    .mul(value);
  return vec4(shade.add(body).add(glow).mul(value).add(fire), 1);
}

function coverage(d: F, r: F, w: F) {
  const width = w.max(0.001);
  const edge = d.abs().sub(r);
  return smoothstep(width.negate(), width, edge)
    .oneMinus()
    .mul(r.div(width.mul(0.72)).min(1));
}

function floss(u: Light, a: Dye) {
  const { d, r, sigma, phase, warmth } = a;
  const flare = a.length.mul(0.058).add(phase).sin().mul(0.33).add(0.48);
  const colour = vec3(0.88, 0.075, 0.019).add(
    vec3(1.2, 0.43, 0.13).mul(flare.mul(u.rim).add(warmth)),
  );
  return vec4(colour, coverage(d, r, sigma));
}

function unfocused(u: Light, a: Dye) {
  const { d, r, key, value, phase, sigma, warmth } = a;
  const t = d.div(r.add(sigma));
  const end = a.length.min(phase.sub(a.length));
  const caps = smoothstep(0, sigma.mul(2.3), end);
  const shape = smoothstep(3, 11, r);
  const width = r.mul(mix(float(1), smoothstep(0, r, end).mul(0.52).add(0.48), shape));
  const profile = caps.mul(
    smoothstep(width.sub(sigma.mul(1.55)), width.add(sigma.mul(1.55)), d.abs()).oneMinus(),
  );
  const gradient = t.mul(key).mul(0.46).add(0.5);
  const shine = gradient
    .mul(gradient)
    .mul(value)
    .mul(
      a.length
        .mul(0.57)
        .sin()
        .mul(0.17)
        .mul(smoothstep(8, 2, sigma))
        .add(0.91),
    );
  const tint = vec3(0.043, 0.002, 0.009).add(
    vec3(1.19, 0.126, 0.064).mul(shine.mul(u.rim).mul(smoothstep(15, 3, sigma).mul(0.7).add(0.3))),
  );
  const split = smoothstep(6, 21, sigma).mul(t.mul(t));
  const color = tint
    .add(vec3(0.039, 0.0035, 0.031).mul(split))
    .add(vec3(0.21, 0.048, 0.012).mul(warmth).mul(shine));
  const rose = vec3(0.67, 0.067, 0.121).add(shine.mul(0.12));
  const visibility = mix(smoothstep(16, 2, sigma).mul(0.43).add(0.23), float(0.97), u.dark);
  return vec4(mix(rose, color, u.dark), profile.mul(r.div(sigma.mul(1.4)).min(1)).mul(visibility));
}

function filament(u: Light, a: Dye) {
  const { d, r, phase, sigma, value, warmth } = a;
  const alpha = coverage(d, r, sigma);
  const glint = a.length.mul(0.038).sub(u.time.mul(1.22)).add(phase).sin().max(0).pow(26);
  const soft = smoothstep(2, 5, sigma);
  const rose = mix(vec3(0.44, 0.002, 0.034), vec3(0.93, 0.012, 0.073), soft);
  const ruby = mix(rose, vec3(0.83, 0.012, 0.024), u.dark);
  const glimmer = smoothstep(2.1, 0, a.length.add(6.8).abs());
  const hot = vec3(2.5, 0.68, 0.21)
    .mul(warmth)
    .mul(smoothstep(7, 1.2, sigma))
    .add(vec3(0.4, 0.085, 0.018).mul(glint))
    .add(vec3(1.32, 0.32, 0.062).mul(glimmer).mul(value).mul(u.dark.mul(0.75).add(0.25)));
  const thread = mix(
    value
      .sqrt()
      .mul(1.08)
      .add(0.34)
      .mul(mix(float(1), float(0.32), soft)),
    value,
    u.dark,
  );
  const fade = smoothstep(0, 0.22, screenUV.y).mul(0.36).add(0.64);
  // Against the bright paper the tone curve swallows a defocused
  // edge. Keep a denser centre in the upper haze, still under the
  // same frame feather as the finer strands alongside it.
  const ink = alpha.mul(thread.add(warmth).min(1)).mul(fade);
  const haze = smoothstep(0.265, 0.058, screenUV.y).mul(u.dark.oneMinus()).mul(soft);
  const silk = smoothstep(1.06, 0, d.abs().div(sigma.add(r))).mul(0.46);
  return vec4(ruby.add(hot), mix(ink, silk.max(ink), haze));
}

export function waterNoise(x: F, y: F, time: F) {
  const v = y.abs().mul(0.4).add(1).log().mul(15).mul(y.sign());
  const sweep = vec2(x.mul(0.037), v.sub(time.mul(0.65)));
  const swell = gnoise(sweep);
  const ripple = gnoise(sweep.mul(vec2(3.4, 2.7)).add(vec2(swell, time.mul(2.2))));
  return swell.mul(0.68).add(ripple.mul(0.32));
}

function mirror(u: Light, a: Dye) {
  const { d, phase, value } = a;
  const surface = locus(u).y;
  const offset = surface.sub(a.length);
  const y = offset.max(0);
  const near = smoothstep(SHORE, SHORE + 49, a.length);
  const noise = waterNoise(d.add(phase.mul(236)), offset, u.time);
  const wave = noise.sub(0.5);
  const age = a.key;
  // The reflection begins at the pin. The wake surrounds it on both
  // sides, foreshortened toward the horizon and broken by the chop.
  const radius = vec2(d, offset.mul(near.mul(-2.08).add(4.93))).length();
  const crest = radius.add(wave.mul(3.6)).sub(age.mul(near.mul(29).add(26)));
  const attenuation = age
    .mul(-2.6)
    .exp()
    .mul(smoothstep(0, 0.11, age))
    .mul(a.signal);
  const wake = crest
    .abs()
    .mul(-0.16)
    .exp()
    .mul(crest.mul(0.58).cos().add(1))
    .mul(attenuation)
    .mul(smoothstep(31, 17, radius))
    .mul(smoothstep(SHORE, SHORE + 1.8, surface))
    .mul(smoothstep(-3, 3, offset).mul(0.4).add(0.6))
    .mul(value.min(1).sqrt().mul(0.73).add(0.27))
    .mul(noise);
  const scatter = wave.abs().mul(y.mul(0.8).add(4));
  const pos = d.sub(wave.mul(y.mul(0.24).add(3)));
  const width = scatter.add(0.96);
  const alpha = pos
    .abs()
    .div(width)
    .mul(-1.35)
    .exp()
    .mul(smoothstep(0.39, 0.67, noise));
  const rim = smoothstep(4, 0, y)
    .mul(d.abs().mul(-0.73).exp())
    .add(y.mul(-1.9).sub(d.abs().mul(-0.31).negate()).exp().mul(0.32));
  const depth = smoothstep(32, 101, y.div(near.mul(0.82).add(0.57)))
    .oneMinus()
    .mul(0.89)
    .add(0.11);
  const glint = smoothstep(0.65, 0.77, noise);
  const strength = mix(value.sqrt().mul(0.73).add(0.18), value, u.dark);
  const fire = mix(
    mix(vec3(0.59, 0.017, 0.068), vec3(0.97, 0.014, 0.038), u.dark),
    vec3(1.8, 0.56, 0.1),
    smoothstep(1.9, 2.5, value),
  );
  return vec4(
    fire.add(glint.mul(0.22)),
    alpha
      .add(rim)
      .mul(depth)
      .mul(strength)
      .mul(smoothstep(-0.6, 0, offset))
      .add(wake.mul(0.31))
      .mul(u.water)
      .min(1),
  );
}

const dyes = { floss, mist: unfocused, filament, mirror };

export function material(layer: Cord["layer"], u: Light) {
  const solid = layer === "plait";
  const bound = u.matrices.length ? binding(u) : undefined;
  const mat = new MeshBasicNodeMaterial({
    side: DoubleSide,
    transparent: !solid,
    depthWrite: solid,
  });
  mat.forceSinglePass = true;
  if (bound) mat.positionNode = bound.position;
  mat.fragmentNode = Fn(() => {
    const silk = stroke(u);
    if (solid && bound) return plait(u, silk, bound.key);
    if (solid) throw Error("A braid needs a binding");
    const shade = dyes[layer](u, silk);
    if (layer === "floss") return shade;
    const side = screenUV.x.min(screenUV.x.oneMinus());
    const edge = smoothstep(0.018, 0.135, side);
    return vec4(shade.rgb, shade.a.mul(edge));
  })();
  return mat;
}
