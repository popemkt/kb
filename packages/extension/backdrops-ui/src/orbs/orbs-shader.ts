/** Gradient orbs, painted back to front in one pass. All lengths are in
 * frame heights, or local radii within a sphere. The colours are mixed in
 * display space so a trace of warm light doesn't bleach a blue shadow. */
import {
  Fn,
  dot,
  exp,
  float,
  fwidth,
  length,
  mix,
  uv,
  vec4,
  screenUV,
  smoothstep,
  uniform,
  vec2,
  vec3,
} from "three/tsl";
import { Matrix3, Vector2, Vector3, Vector4 } from "three/webgpu";
import type { PictureSampler, TslNode } from "@kb/scene-gpu";
import type { Grounds } from "../gpu/gpu-scene";
import { gnoise } from "../gpu/noise";
import { orbOptics } from "./orbs";

type F = TslNode<"float">;
type V2 = TslNode<"vec2">;
type V3 = TslNode<"vec3">;

function sphere() {
  return {
    body: uniform(new Vector3(0, 0, 1)),
    light: uniform(new Vector2(0, 1)),
    contact: uniform(new Vector4(1, 0, 0, 0)),
  };
}

// Only build a shader node for the bodies present in this composition.
const plane = (count: number) =>
  Array.from({ length: count }, () => uniform(new Vector4(0, 0, 1, 0)));

export function orbUniforms(far: number, foreground: number) {
  return {
    rising: sphere(),
    departing: sphere(),
    far: plane(far),
    foreground: plane(foreground),
    aspect: uniform(1),
    dark: uniform(1),
    glow: uniform(1),
    air: uniform(1),
    fluff: uniform(1),
    current: uniform(0),
    bridge: uniform(0),
    warmth: uniform(0),
    afterglow: uniform(0),
    echo: uniform(0),
    turn: uniform(new Matrix3()),
  };
}

type Uniforms = ReturnType<typeof orbUniforms>;
const sq = (x: F) => x.mul(x);
const cloud = (q: V2) => exp(dot(q, q).negate());
const ink = (u: Uniforms, night: V3, day: V3) => mix(day, night, u.dark);

/** Along the diagonal the opposite limb tugs gently at the silhouette.
 * This same patch of surface receives the light crossing the gap. */
function surface(p: V2, own: Uniforms["rising"], other: Uniforms["rising"]) {
  const local = p.sub(own.body.xy).div(own.body.z).toVar();
  const radial = local.div(length(local).max(0.001)).toVar();
  // A finger on the face pushes into the page. Near the silhouette
  // the same pressure pushes across it, into the body of the orb.
  const radius = length(own.contact.xy).toVar();
  const rim = smoothstep(0.63, 0.94, radius).toVar();
  const spot = local.sub(own.contact.xy).mul(5.4).toVar();
  const indent = cloud(spot).mul(own.contact.z).mul(rim.oneMinus()).toVar();
  const slope = dot(spot, own.light).mul(1.52).add(0.29);
  const direction = own.contact.xy.div(radius.max(0.01));
  const tangent = vec2(direction.y.negate(), direction.x);
  const offset = dot(radial, tangent).toVar();
  const arc = dot(radial, direction).oneMinus().max(0).mul(15).toVar();
  const hollow = exp(arc.negate()).mul(own.contact.z).mul(rim).toVar();
  // Return displaced material in two broad shoulders, a little more
  // on the side facing the light. Sample the light in material space.
  const bank = dot(own.light, tangent).mul(offset).mul(1.08).add(1);
  const ridge = exp(arc.mul(-0.72))
    .mul(arc)
    .mul(0.72)
    .mul(own.contact.w)
    .mul(rim)
    .mul(bank)
    .toVar();
  const press = hollow.sub(ridge).toVar();
  const q = local.div(press.oneMinus()).toVar();
  const d = length(q).toVar();
  const across = p.sub(other.body.xy).div(other.body.z);
  const facing = exp(sq(length(across).sub(0.93)).mul(-3.5)).toVar();
  const along = dot(q, own.light).toVar();
  const side = dot(q, vec2(own.light.y, own.light.x.negate())).toVar();
  return {
    q,
    radial,
    d,
    facing,
    along,
    side,
    hollow,
    ridge,
    tangent,
    offset,
    indent,
    slope,
    spot,
    height: p.y,
  };
}

type Surface = ReturnType<typeof surface>;

/** Keep the source incandescent when the body and the atmosphere change hue. */
function warm(u: Uniforms, colour: V3) {
  return mix(colour, u.turn.mul(colour), 0.24);
}

function fibres(u: Uniforms, s: Surface, depth: number) {
  const { q, d } = s;
  // The nap follows the body, parting to either side of the brush.
  // Broad curls turn the finer fibres. Filter those finer than a texel
  // before they can alias as the head shrinks or the meter steps down.
  const parted = q
    .sub(s.tangent.mul(s.offset.mul(s.hollow).mul(0.39)))
    .sub(s.spot.mul(s.indent).mul(0.35))
    .toVar();
  const tuft = gnoise(parted.mul(23)).sub(0.5).toVar();
  const nap = mix(parted, s.radial, 0.5).add(tuft.mul(0.025)).toVar();
  const pixel = fwidth(q.x).max(fwidth(q.y)).toVar();
  const fibre = (scale: number) =>
    gnoise(nap.mul(scale))
      .sub(0.5)
      .mul(smoothstep(0.48, 1.26, pixel.mul(scale)).oneMinus());
  const down = fibre(73).add(fibre(145).mul(0.7)).toVar();
  const loft = u.fluff
    .mul(1.5)
    .div(u.fluff.add(0.5))
    .mul(s.hollow.add(s.indent).mul(-4.1).add(1))
    .toVar();
  const height = smoothstep(-0.22, 0.045 + depth * 0.25, s.height);
  const velvet = smoothstep(0.49, 1, d).mul(height);
  const pile = tuft
    .mul(0.014)
    .add(down.mul(0.038))
    .mul(loft)
    .mul(height)
    .mul(1 - depth * 0.19);
  const fleece = tuft.mul(0.042).add(down.mul(0.094)).mul(loft).mul(velvet);
  return { loft, pile, fleece };
}

/** A shallow source under the rising limb, a deeper, grazing one across the
 * departing limb. Heat falls off more slowly along the tangent. */
function layer(u: Uniforms, s: Surface, behind: V3, depth: number): V3 {
  const { q, d, facing, along, side } = s;
  const exchange = facing.mul(u.bridge);
  const { loft, pile, fleece } = fibres(u, s, depth);
  const edge = d.sub(1).sub(exchange.mul(0.034)).sub(pile).toVar();
  const soft = fwidth(d)
    .add(u.dark.oneMinus().mul(0.009))
    .add(u.fluff.mul(0.029))
    .add(0.009 + depth * 0.003);
  const cover = smoothstep(soft.negate(), soft, edge).oneMinus();
  const source = mix(along, d, depth * 0.78).sub(0.941 + 0.148 * depth);
  const optical = sq(source)
    .mul(1.82 + depth * 8.8)
    .add(sq(side).mul(0.93 - 0.71 * depth))
    .toVar();
  const outside = edge.max(0);
  const fire = mix(u.warmth, u.echo, depth);
  const cream = ink(u, vec3(1.08, 0.925, 0.793), vec3(1, 0.97, 0.826));
  const coral = warm(u, ink(u, vec3(1.22, 0.35, 0.5), vec3(1.12, 0.4, 0.56)));
  // Blue air refracts the light past the limb. The peach light hugs the
  // source while a longer fan of colour escapes toward the upper right.
  const plume = cloud(vec2(source.sub(0.258).mul(1.26), side.sub(source.mul(0.37)).mul(2.4)));
  const fan = cloud(vec2(source.sub(0.28), side.sub(0.64).mul(1.42))).mul(0.45 - depth * 0.31);
  const spill = exp(optical.mul(-3.3))
    .mul(exp(outside.mul(-9)))
    .mul(0.61)
    .add(plume.mul(0.4))
    .mul(1 - 0.79 * depth)
    .mul(smoothstep(0.12, 0.56, side).oneMinus());
  const blueAir = u.turn.mul(ink(u, vec3(0.295, 0.55, 1), vec3(0.62, 0.7, 1)));
  const haze = mix(behind, blueAir, fan.mul(u.glow.mul(0.38).add(0.62)));
  const flame = warm(u, ink(u, vec3(1.41, 0.54, 0.48), vec3(1.1, 0.59, 0.46)));
  const rose = ink(u, vec3(0.86, 0.34, 0.91), vec3(1, 0.68, 0.85));
  const halo = mix(mix(flame, cream, exp(optical.mul(-4)).mul(0.65)), rose, depth);
  // Keep the falloff through bright spill, even at full Glow.
  const exposure = spill.mul(u.glow).mul(fire.mul(0.39).add(1));
  const extra = exposure.sub(0.56).max(0);
  const rolled = exposure.sub(sq(extra).div(extra.add(0.35)));
  const surround = mix(haze, halo, mix(exposure.min(0.88), rolled, u.dark));
  const cast = exp(outside.mul(-4)).mul(smoothstep(-0.6, 0.7, along).oneMinus());
  const shadedAir = mix(
    surround,
    u.turn.mul(ink(u, vec3(0.035, 0.055, 0.22), vec3(0.51, 0.54, 0.89))),
    cast.mul(0.31),
  );

  // Indigo over the long path through the centre, a violet shoulder high
  // on the left and cool light returning below the source.
  const blue = ink(u, vec3(0.183, 0.137, 0.445), vec3(0.6, 0.57, 0.94));
  const cobalt = ink(u, vec3(0.21, 0.235, 0.8), vec3(0.46, 0.61, 1));
  const violet = ink(u, vec3(0.553, 0.281, 0.93), vec3(0.77, 0.55, 0.99));
  const sky = ink(u, vec3(0.23, 0.504, 1), vec3(0.57, 0.66, 1));
  const body = mix(blue, cobalt, smoothstep(0.16, 1.15, d));
  const shoulder = mix(
    body,
    violet,
    smoothstep(0.44, 1.12, d).mul(smoothstep(-1.25, -0.3, side).oneMinus().mul(0.54).add(0.3)),
  );
  const transmission = smoothstep(0.83 + depth * 0.1, 1.04, d).mul(smoothstep(-0.51, 0.87, along));
  const edgeLit = mix(
    mix(shoulder, violet, smoothstep(0.33, 1, along).mul(0.6 * depth)),
    ink(u, vec3(0.88, 0.66, 1), vec3(1, 0.9, 0.99)),
    transmission.mul(0.49),
  );
  const refracted = cloud(vec2(q.x.sub(0.956).mul(3.5), q.y.sub(0.413).mul(3.55)));
  const luminous = u.glow.mul(0.14).add(0.86).add(fire.mul(0.17));
  const diffuse = exp(optical.mul(-3.65)).mul(luminous).min(1);
  const hot = exp(optical.mul(-7.59)).mul(luminous).min(1);
  const colour = mix(mix(u.turn.mul(edgeLit), coral, diffuse), cream, hot);
  const borrowed = warm(u, ink(u, vec3(1, 0.68, 0.86), vec3(1, 0.84, 0.92)));
  const lit = mix(
    mix(colour, u.turn.mul(sky), refracted.mul(hot.oneMinus()).mul(1 - depth)),
    borrowed,
    exchange.mul(smoothstep(0.62, 1.03, d)).mul(0.45),
  );

  // Compress the down in the hollow. Its shadow and the light caught
  // by the raised shoulders travel with the deformed silhouette.
  const fold = smoothstep(0.56, 0.91, d);
  const dip = s.slope.mul(s.indent).mul(3.8).toVar();
  // Blend the slopes through a rounded floor. The hollow picks up
  // violet from the body, the shoulders pick up cream from the source.
  const bowl = sq(dip)
    .add(sq(s.indent.mul(1.7)))
    .sqrt()
    .toVar();
  const dentShade = s.hollow.mul(fold).mul(1.86).add(bowl.add(dip).mul(0.5));
  const cool = ink(u, blue.mul(0.59), vec3(0.4, 0.34, 0.82));
  const shade = mix(lit, u.turn.mul(cool), dentShade);
  const lip = ink(u, u.turn.mul(vec3(0.57, 0.49, 1.25)), vec3(0.87, 0.86, 1.06));
  const cushion = mix(shade, lip, bowl.sub(dip).mul(0.79));
  const quilt = mix(cushion, cream, s.ridge.mul(fold).mul(2.65));
  const scatter = exp(sq(edge.mul(8)).negate())
    .mul(loft)
    .mul(0.14);
  const blush = mix(u.turn.mul(violet), cream, smoothstep(0.2, 0.92, along));
  const face = mix(quilt, blush, scatter).add(fleece.mul(hot.mul(-0.64).add(1)));
  const air = mix(shadedAir, face, scatter.mul(0.86));
  return mix(air, face, cover);
}

/** The field extends past both sides. Two scales of drifting haze turn
 * one another, so neither the sky nor its fall into the page tiles. */
function atmosphere(u: Uniforms, p: V2) {
  const at = p.mul(vec2(0.63, 0.98)).add(vec2(u.current, 1.9));
  const slow = gnoise(at).sub(0.5).toVar();
  const fast = gnoise(at.mul(2.17).add(vec2(slow, u.current.mul(-1.3)))).sub(0.5);
  const mist = slow.add(fast.mul(0.42)).mul(u.air).toVar();
  const high = smoothstep(-0.45, 0.74, p.y.add(mist.mul(0.72)));
  const navy = ink(u, vec3(0.057, 0.078, 0.26), vec3(0.96, 0.965, 1));
  const blue = ink(u, vec3(0.072, 0.217, 0.515), vec3(0.74, 0.835, 1));
  const field = mix(navy, blue, high).add(vec3(0.093, 0.033, 0.155).mul(mist).mul(u.dark));
  return u.turn.mul(field);
}

/** Soft volumes at either end of the focus range. The same broad light
 * crosses their faces, seen through blue air in the distance and spilling
 * across the extreme edges of the frame in front of the pair. */
function defocused(u: Uniforms, p: V2, behind: V3, depth: keyof typeof orbOptics) {
  const { blur, warmth } = orbOptics[depth];
  const indigo = u.turn.mul(ink(u, vec3(0.105, 0.135, 0.53), vec3(0.42, 0.51, 0.94)));
  const violet = u.turn.mul(ink(u, vec3(0.45, 0.4, 0.99), vec3(0.66, 0.61, 1)));
  const peach = warm(u, ink(u, vec3(1.12, 0.54, 0.63), vec3(1.02, 0.69, 0.76)));
  return u[depth].reduce((air, body) => {
    const q = p.sub(body.xy).div(body.z).toVar();
    const d = length(q).toVar();
    const at = q.sub(vec2(body.x.mul(-2.8).clamp(-0.56, 0.56), 0.68));
    const heat = cloud(at.mul(1.99)).mul(u.glow.mul(0.25).add(0.75));
    const face = mix(indigo, violet, smoothstep(-0.81, 1.1, q.y.add(d.mul(0.48))));
    const colour = mix(face, peach, heat.mul(warmth));
    const veil = smoothstep(1 - blur, 1 + blur, d)
      .oneMinus()
      .mul(body.w);
    return mix(air, colour, veil);
  }, behind);
}

export function orbFragment(u: Uniforms): TslNode<"vec4"> {
  return Fn(() => {
    const p = vec2(uv().x.sub(0.5).mul(u.aspect), uv().y.sub(0.5)).toVar();
    const air = defocused(u, p, atmosphere(u, p), "far");
    const rising = surface(p, u.rising, u.departing);
    const departing = surface(p, u.departing, u.rising);
    const crossing = rising.facing.mul(departing.facing).mul(u.bridge).mul(0.72);
    const light = ink(u, vec3(0.74, 0.51, 0.88), vec3(1, 0.7, 0.79));
    const crossingLight = mix(air, warm(u, light), crossing.mul(u.glow).min(0.85));
    // A write spreads through the intervening air before arriving at
    // the other source. The three overlapping lobes have no wavefront.
    const pulse = mix(u.afterglow, u.echo, smoothstep(0.75, 2.1, rising.d));
    const between = mix(
      crossingLight,
      light,
      pulse.mul(0.31).mul(cloud(rising.q.add(departing.q).mul(0.39))),
    );
    const back = layer(u, departing, between, 1);
    const front = layer(u, rising, back, 0);
    // Dark air takes the colour out of the sinking sphere before the
    // field itself goes dark. Keep the same arc throughout the mist.
    const mist = smoothstep(0.157, 0.407, p.y.negate()).mul(u.dark);
    const rgb = defocused(u, p, mix(front, back, mist), "foreground")
      .max(0)
      .min(1);
    // One shallow slope through the whole field. Taper the incline on
    // wide pages so the mist always reaches paper before the last row.
    const tilt = smoothstep(-1.3, 1.3, p.x.sub(0.36)).sub(0.5).mul(0.066);
    const foot = mix(-0.456, -0.49, u.dark);
    const veil = smoothstep(foot, -0.055, p.y.add(tilt.mul(mist.oneMinus())));
    const pigment = rgb.pow(2.2);
    return vec4(pigment, veil);
  })();
}

export function orbFrame(u: Uniforms, picture: PictureSampler, { page, paint }: Grounds): V3 {
  return Fn(() => {
    const sky = picture(vec2(screenUV.x, float(1).sub(screenUV.y)));
    const colour = mix(page.mul(sky.rgb), sky.rgb, u.dark);
    return paint(mix(page, colour, sky.a));
  })();
}
