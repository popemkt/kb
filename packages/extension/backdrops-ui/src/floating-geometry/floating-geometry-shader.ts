/**
 * Thin glass, drawn back to front on the stage. The smoke behind it is
 * soft and inexpensive. Each sheet refracts that same picture. Only the
 * smoke trades resolution for time: faces and seams always see the device
 * pixel, including at the meter's floor.
 */
import {
  Discard,
  Fn,
  attribute,
  cross,
  dot,
  exp,
  float,
  length,
  mix,
  normalize,
  positionGeometry,
  screenUV,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { Matrix3, Vector2 } from "three/webgpu";
import { shoulder, type PictureSampler, type TslNode } from "@kb/scene-gpu";
import type { Grounds } from "../gpu/gpu-scene";
import type { textScrim } from "../gpu/text-scrim";
import { fbm4 } from "../gpu/noise";

type F = TslNode<"float">;
type V2 = TslNode<"vec2">;
type V3 = TslNode<"vec3">;
type V4 = TslNode<"vec4">;

const amber = vec3(1, 0.44, 0.16);
const champagne = vec3(1, 0.695, 0.386);
const lavender = vec3(0.53, 0.48, 1);
const sky = vec3(0.17, 0.41, 1);
const ice = vec3(0.71, 0.86, 1);
const paper = vec3(1, 1, 1);

export function glassUniforms(grounds: Grounds, scrim: ReturnType<typeof textScrim>) {
  return {
    grounds,
    scrim,
    span: uniform(new Vector2(1, 1)),
    origin: uniform(new Vector2()),
    key: uniform(new Vector2()),
    fill: uniform(new Vector2()),
    eye: uniform(new Vector2()),
    hue: uniform(new Matrix3()),
    time: uniform(0),
    pixel: uniform(1),
    lineArea: uniform(1),
    gold: uniform(1),
    inner: uniform(0),
    sweep: uniform(1),
    dark: uniform(1),
  };
}
type Glass = ReturnType<typeof glassUniforms>;

const square = (x: F) => x.mul(x);
const bell = (x: F) => exp(square(x).negate());
const glassPoint = (u: Glass) => screenUV.sub(u.origin).mul(u.span);
const underText = (u: Glass) => u.scrim.under(vec2(screenUV.x, screenUV.y.oneMinus()));

export function air(u: Glass): V4 {
  return Fn(() => {
    const p = glassPoint(u);
    const q = p.mul(vec2(0.004, 0.006)).add(vec2(u.time.mul(0.014), 0));
    const warp = fbm4(q.mul(1.32));
    const mist = fbm4(q.mul(1.8).add(warp.mul(1.6)))
      .mul(0.7)
      .add(warp.mul(0.3))
      .toVar();
    const rise = smoothstep(0.24, 0.96, screenUV.y.add(mist.sub(0.5).mul(0.17))).oneMinus();
    const smoke = smoothstep(0.21, 0.76, mist).mul(1.35).add(0.19);
    const distance = length(p.sub(u.key));
    const glow = exp(distance.div(-91)).add(exp(length(p.sub(u.fill)).div(-73)).mul(0.81));
    const smokeShade = bell(length(p.sub(u.key).sub(vec2(-21, 29)).mul(vec2(0.008, 0.02))));
    const haze = rise.mul(underText(u).mul(-0.55).add(1));
    const blue = vec3(0.0031, 0.011, 0.032).mul(smoke).mul(smokeShade.mul(-0.76).add(1));
    const bronze = vec3(0.019, 0.009, 0.006).mul(glow).mul(u.gold);
    const night = u.grounds.ground.add(
      blue
        .add(bronze)
        .add(amber.mul(exp(distance.div(-19))).mul(0.42))
        .mul(haze),
    );
    const day = u.grounds.page.mul(
      paper.sub(
        vec3(0.19, 0.14, 0.061)
          .mul(smoke)
          .add(vec3(0.1, 0.15, 0.31).mul(glow))
          .add(vec3(0.32, 0.29, 0.16).mul(smokeShade))
          .mul(haze),
      ),
    );
    return vec4(mix(u.grounds.paint(day), night, u.dark), mist);
  })();
}

/** Half-width of the soft lens footprint, in plate coordinates. */
function footprint(u: Glass, depth: F) {
  return u.pixel
    .mul(0.84)
    .add(smoothstep(0.21, 0.54, depth).oneMinus().mul(3.28))
    .add(smoothstep(1.02, 1.4, depth).mul(2.58));
}

const perpendicular = (v: V2) => vec2(v.y.negate(), v.x);
const a = attribute("cornerA", "vec4");
const b = attribute("cornerB", "vec4");
const c = attribute("cornerC", "vec4");
const d = attribute("cornerD", "vec4");
const quad = smoothstep(-1, 0, d.w);
const finish = attribute("finish", "vec4");
const depth = finish.z;
// Between the deep field and the sharp fragments, a soft layer of
// glass needs more absorption to hold its silhouette on paper.
const softGlass = smoothstep(0.19, 0.32, depth).mul(smoothstep(0.38, 0.42, depth).oneMinus());
const front = finish.w.clamp(0, 1);
const spine = finish.w.sub(1).max(0);
const rear = finish.w.negate().max(0);

/**
 * Conservative strips in the plane of the screen. The third point is B
 * for a seam. The extra space is outside the real silhouette, giving the
 * filter room all the way round a foreshortened plane or a sharp tip.
 */
export function strip(u: Glass, padding: number): V4 {
  return Fn(() => {
    const along = normalize(b.xy.sub(a.xy));
    const across = perpendicular(along);
    const v = c.xy.sub(a.xy);
    const x = dot(v, along);
    const y = dot(v, across);
    const x4 = dot(d.xy.sub(a.xy), along);
    const y4 = dot(d.xy.sub(a.xy), across);
    const pad = footprint(u, depth).mul(2.5).add(padding);
    const unit = positionGeometry.xy.add(0.5);
    const s = mix(
      x.min(0).min(x4).sub(pad),
      length(b.xy.sub(a.xy)).max(x).max(x4).add(pad),
      unit.x,
    );
    const t = mix(y.max(0).max(y4).add(pad), y.min(0).min(y4).sub(pad), unit.y);
    const uv = a.xy.add(along.mul(s)).add(across.mul(t)).div(u.span).add(u.origin);
    return vec4(uv.x.mul(2).sub(1), uv.y.mul(-2).add(1), 0.5, 1);
  })();
}

function exposure(u: Glass, p: V2) {
  const near = smoothstep(0.21, 0.59, depth);
  const distanceFade = smoothstep(0.14, 0.9, screenUV.y)
    .oneMinus()
    .mul(mix(float(0.42), float(0.62), u.dark));
  const mask = underText(u).mul(finish.w.abs().min(1).mul(0.37).sub(0.64)).add(1);
  const sweep = sin(u.time.mul(0.42).sub(dot(p, vec2(0.006, -0.003))));
  const travelling = bell(sweep.div(0.31)).mul(u.sweep).mul(near.mul(0.92).add(0.08));
  const presence = mix(near, float(0.54), softGlass.mul(u.dark.oneMinus()));
  return { veil: mix(distanceFade, float(1), presence).mul(mask), travelling };
}

/** Pre-multiplied transmittance plus emitted light. */
function transmit(u: Glass, day: V3, night: V3, density: F, coverage: F): V4 {
  const alpha = mix(float(1), density, u.dark);
  const colour = mix(u.grounds.paint(day), u.hue.mul(night), u.dark);
  return vec4(colour, alpha).mul(coverage);
}

function side(p: V2, from: V2, to: V2) {
  return dot(p.sub(from), perpendicular(normalize(to.sub(from))));
}

const blaze = (offset: F) => exp(offset.abs().mul(-13)).mul(smoothstep(-0.032, 0.016, offset));

function cornerLight(u: Glass, p: V2) {
  const pool = (v: V4) => {
    const r = length(p.sub(v.xy));
    return v.w.mul(
      exp(r.div(-26))
        .mul(0.76)
        .add(exp(r.div(-6.4)).mul(2.3))
        .add(exp(r.div(-1.64)).mul(1.94)),
    );
  };
  return pool(a).add(pool(b)).add(pool(c)).add(pool(d).mul(quad)).mul(u.gold);
}

function fanLight(u: Glass, p: V2, n: V3) {
  // Folded light follows the two hot corners. Each facet throws its own
  // tapered fan, narrowest at the vertex.
  const fan = (lamp: V2, direction: V2) => {
    const v = p.sub(lamp);
    const r = length(v);
    const w = r.mul(0.082).add(u.pixel.max(1.1));
    const across = dot(v, normalize(direction.add(n.xy.mul(0.31))));
    return bell(across.div(w)).mul(exp(r.div(-47)));
  };
  return fan(u.key, vec2(0.47, 0.88)).add(fan(u.fill, vec2(-0.95, 0.24)));
}

function facet(u: Glass, p: V2) {
  const normal = normalize(cross(b.xyz.sub(a.xyz), c.xyz.sub(a.xyz)));
  const n = normal.mul(normal.z.sign()).toVar();
  const distances = vec3(side(p, a.xy, b.xy), side(p, b.xy, c.xy), side(p, c.xy, d.xy))
    .mul(normal.z.sign())
    .toVar();
  const fourth = side(p, mix(c.xy, d.xy, quad), a.xy)
    .mul(normal.z.sign())
    .add(quad.oneMinus().mul(10000));
  const width = footprint(u, depth);
  // Two edges can cut the same pixel. Multiply their retained fractions
  // so four right angles at a shared vertex each cover a quarter. For
  // nearly edge-on faces the opposing cuts become parallel. Blend to
  // subtracting the outside fractions as the projected altitude vanishes.
  const inside = smoothstep(width.negate(), width, distances);
  const last = smoothstep(width.negate(), width, fourth);
  const thin = inside.x.add(inside.y).add(inside.z).add(last).sub(3).max(0);
  const area = inside.x.mul(inside.y).mul(inside.z).mul(last);
  const altitude = side(c.xy, a.xy, b.xy).abs();
  const coverage = mix(thin, area, smoothstep(0, width.mul(2), altitude));
  Discard(coverage.lessThanEqual(0));
  const bevel = distances.x.min(distances.y).min(distances.z).min(fourth).max(0);
  return { n, coverage, bevel };
}

function reflectionLines(u: Glass, from: V2, n: V3, mist: F) {
  // A narrow reflection from below. The echo on the other side
  // of the fold faces the other way.
  const angle = n.xy.mul(0.85).add(vec2(0.35, 0.92));
  const ray = dot(from, angle)
    .mul(0.012)
    .add(n.x.mul(0.5))
    .add(mist.mul(0.018))
    .add(sin(finish.y.add(u.time.mul(0.19))).mul(0.34));
  const flint = blaze(ray)
    .add(
      blaze(ray.add(0.38))
        .mul(0.41)
        .mul(bell(length(from).div(46))),
    )
    .add(
      blaze(ray.negate().add(0.14))
        .mul(0.4)
        .mul(bell(length(from).div(65))),
    );
  return flint;
}

function internalLight(u: Glass, p: V2, n: V3, caustics: F) {
  const splinter = (lamp: V2) => {
    const v = p.sub(lamp);
    const e = dot(v, vec2(0.42, 0.91).add(n.xy.mul(0.44)))
      .add(caustics.mul(2))
      .add(n.x.mul(28));
    return exp(length(v).div(-94)).mul(exp(e.abs().div(-5)).add(exp(e.add(12).abs().div(-1.95))));
  };
  return splinter(u.key).add(splinter(u.fill));
}

function reflectedSky(u: Glass, p: V2, n: V3, mist: F) {
  // The two faces of the glass reflect different strips of sky. The
  // back reflection runs obliquely across the front through the smoke.
  const from = p.sub(u.key).sub(u.eye.mul(37));
  const reflection = n.xy.mul(n.z).mul(2).add(from.mul(0.0043));
  const slant = dot(reflection, vec2(0.84, 0.54)).add(sin(u.time.mul(0.31)).mul(0.26));
  const back = dot(from, vec2(-0.31, 0.94))
    .mul(0.014)
    .add(dot(n.xy, vec2(0.86, -0.51)))
    .add(mist.mul(0.13))
    .add(sin(u.time.mul(0.26).add(finish.y)).mul(0.34));
  const window = bell(slant.sub(0.32).div(0.29)).add(bell(slant.add(0.61).div(0.073)).mul(0.65));
  const band = bell(back.div(0.24)).mul(smoothstep(-0.07, 0.03, back));
  return { from, reflection, slant, window, band };
}

export function pane(u: Glass, field: PictureSampler): V4 {
  return Fn(() => {
    const p = glassPoint(u);
    const { n, coverage, bevel } = facet(u, p);
    const { veil, travelling } = exposure(u, p);

    const refracted = field(screenUV.add(n.xy.mul(39).div(u.span)));
    const mist = refracted.a.sub(0.5);
    const { from, reflection, slant, window, band } = reflectedSky(u, p, n, mist);
    const fresnel = square(n.z.oneMinus());
    const facing = smoothstep(-0.3, 0.92, dot(n, vec3(0.42, -0.79, 0.45)));
    const lit = finish.x.mul(facing.mul(0.52).add(0.48));
    const flint = reflectionLines(u, from, n, mist);
    const caustics = field(screenUV.add(reflection.mul(0.047)).add(n.xy.mul(0.04))).a;
    const echo = internalLight(u, p, n, caustics);
    const scatter = smoothstep(0.18, 0.74, caustics).mul(1.03).add(0.38);
    const depthTint = mix(sky, lavender, smoothstep(-0.11, 1.03, reflection.y));
    const body = lit.mul(window.mul(0.092).add(fresnel.mul(0.095)).add(0.042));
    const gloss = lit
      .mul(
        band
          .mul(0.042)
          .add(travelling.mul(window.add(0.24)).mul(0.163))
          .add(flint.mul(0.085)),
      )
      .mul(scatter);
    const channel = exp(bevel.div(-9))
      .mul(0.22)
      .add(exp(bevel.div(-1.48)).mul(0.19));
    // Light continues through the waist when the frontmost joint
    // gives way to its neighbour. The angular position is unconstrained.
    const heart = front
      .mul(u.inner)
      .mul(u.gold)
      .mul(exp(length(p.sub(u.key)).div(mix(float(-10), float(-19), u.dark))));
    const heat = cornerLight(u, p).add(heart.mul(1.15));
    const caustic = heat
      .mul(finish.x)
      .mul(
        channel
          .add(band.mul(0.8))
          .add(window.mul(0.14))
          .add(flint.mul(1.06))
          .add(0.092)
          .add(echo.mul(1.04)),
      );
    const gathered = fanLight(u, p, n);
    const fire = heart
      .mul(0.41)
      .add(caustic.mul(scatter.mul(1.6).add(0.89)).add(gathered.mul(heat).mul(0.76)));
    const warm = mix(amber, champagne, smoothstep(0.49, 1.66, fire));
    const tint = mix(ice, warm, smoothstep(0.12, 0.43, heat));
    const paneLight = smoothstep(0.25, 1.28, finish.x);
    // A longer path through the waist filters out the warm sky.
    // Along the taper the blue recedes, revealing the far cuts.
    const path = smoothstep(0, 135, p.y.sub(u.key.y)).oneMinus();
    const shard = smoothstep(0.42, 0.51, depth).mul(front.add(rear).oneMinus());
    const flash = bell(n.z.sub(0.53).div(0.105)).mul(shard).mul(finish.x);
    const cutLight = mix(vec3(0.005, 0.009, 0.029), vec3(0.052, 0.14, 0.304), paneLight)
      .mul(front.mul(path.mul(0.81).add(0.16)).add(shard.mul(0.57)))
      .mul(slant.mul(0.64).add(0.97).clamp(0.43, 1.4))
      .mul(smoothstep(0.33, 1.6, heat).mul(-0.48).add(1));
    const night = refracted.rgb
      .mul(front.mul(0.34).add(0.22))
      .add(depthTint.mul(body).mul(scatter))
      .add(cutLight)
      .add(tint.mul(gloss.add(flash.mul(0.108))))
      .add(warm.mul(fire.div(fire.mul(0.39).add(1))));
    const density = facing
      .mul(-0.23)
      .add(0.6)
      .add(exp(bevel.div(-2.1)).mul(0.18));
    const cool = mix(vec3(0.09, 0.22, 0.45), vec3(0.19, 0.14, 0.34), facing);
    const frost = mix(
      shoulder(refracted.rgb),
      cool,
      finish.x.mul(0.72).add(fresnel.mul(0.31)).mul(scatter).add(channel.mul(0.39)).min(0.82),
    );
    const absorption = softGlass.mul(0.33);
    const charged = mix(
      mix(frost, cool, shard.mul(0.34).add(absorption)),
      mix(vec3(0.25, 0.36, 0.57), vec3(0.018, 0.056, 0.19), paneLight),
      front.mul(0.74),
    );
    const honey = smoothstep(
      0.033,
      0.68,
      caustic.add(channel.mul(heat).mul(0.42)).add(heart.mul(0.53)),
    );
    const ink = mix(charged, vec3(0.79, 0.33, 0.1), honey);
    const day = mix(
      ink,
      paper,
      gloss
        .mul(3.4)
        .add(body.mul(0.74))
        .add(flash.mul(0.26))
        .min(0.62)
        .add(smoothstep(0.81, 3, caustic))
        .min(1),
    );
    return transmit(
      u,
      day,
      night,
      density.sub(front.mul(0.14)),
      coverage
        .mul(veil)
        .mul(rear.mul(-0.44).add(1))
        .mul(mix(float(1), front.mul(-0.1).add(1), u.dark.oneMinus())),
    );
  })();
}

/**
 * Integral of a circular Gaussian along a finite segment. Unit tangent
 * and normal keep energy independent of slope. A smooth CDF at either end
 * avoids a round bead where many cut ends meet. The core carries a fixed
 * area in CSS pixels. Only the PSF, never its area, grows out of focus.
 */
export function seam(u: Glass): V4 {
  return Fn(() => {
    const p = glassPoint(u);
    const span = b.xy.sub(a.xy);
    const extent = length(span);
    const tangent = span.div(extent);
    const rel = p.sub(a.xy);
    const along = dot(rel, tangent);
    const off = dot(rel, perpendicular(tangent));
    // The polished ridge has a narrower physical bevel. Its filter
    // still spans a device pixel even at the lowest density.
    const sigma = length(vec2(footprint(u, depth).mul(0.62), spine.mul(-0.18).add(0.21)));
    const ends = (s: F) => {
      const r = s.mul(1.85);
      return smoothstep(r.negate(), r, along).sub(smoothstep(r.negate(), r, along.sub(extent)));
    };
    const line = (s: F) =>
      exp(square(off.div(s)).mul(-0.5))
        .mul(ends(s))
        .div(s.mul(2.50663));
    const core = line(sigma).mul(u.lineArea).mul(spine.mul(-0.22).add(1));
    const spill = line(sigma.add(1.65));
    const { veil, travelling } = exposure(u, p);
    const da = along.max(0);
    const db = extent.sub(along).max(0);
    const heat = a.w
      .mul(exp(da.div(-54)))
      .add(b.w.mul(exp(db.div(-54))))
      .mul(u.gold);
    const reflection = sin(
      along.mul(0.032).add(finish.y).add(u.time.mul(0.27)).sub(dot(u.eye, tangent)),
    )
      .mul(0.5)
      .add(0.5);
    const lit = smoothstep(0.16, 0.87, reflection.add(heat.mul(0.35)));
    const glint = square(square(reflection)).mul(finish.x).mul(travelling.mul(1.45).add(1));
    const wire = finish.x.mul(0.003).add(glint.mul(0.45));
    const colour = mix(lavender, champagne, reflection);
    const stripe = colour
      .mul(wire)
      .add(
        mix(amber, champagne, heat.min(1)).mul(heat).mul(finish.x).mul(glint.add(0.29)).mul(1.58),
      );
    // The two ends catch a tiny secondary reflection through the bevel.
    const pin = (v: V4) => {
      const r = length(p.sub(v.xy));
      const width = sigma.mul(1.48).max(0.68);
      return smoothstep(0.31, 0.72, v.w).mul(
        bell(r.div(width))
          .mul(1.2)
          .add(bell(r.div(width.mul(2.3))).mul(0.08)),
      );
    };
    const spark = pin(a)
      .add(pin(b))
      .mul(u.gold)
      .mul(glint.add(0.36))
      .mul(smoothstep(0.9, 1.36, depth).oneMinus());
    const fireline = spine
      .mul(core)
      .mul(bell(along.div(extent).sub(0.57).div(0.36)))
      .mul(u.gold);
    const night = champagne
      .mul(spark)
      .add(stripe.mul(core).mul(lit))
      .add(ice.mul(core).mul(front.mul(0.122).add(rear.mul(u.inner.mul(0.09).add(0.17)))))
      .add(champagne.mul(fireline).mul(1.24))
      .add(amber.mul(heat).mul(spill).mul(0.11).mul(lit));
    const edge = mix(vec3(0.045, 0.062, 0.19), vec3(0.73, 0.27, 0.085), heat.mul(3).min(1));
    const day = mix(
      edge,
      vec3(1, 0.91, 0.71),
      smoothstep(0.47, 1.14, heat.mul(finish.x).add(spine)),
    );
    const ink = core
      .mul(lit.max(0.38))
      .mul(glint.mul(0.53).add(0.16).add(heat.mul(0.38)))
      .min(1);
    return transmit(
      u,
      day,
      night,
      float(0),
      veil
        .mul(smoothstep(0.37, 0.55, depth))
        .mul(rear.mul(-0.66).add(1))
        .mul(
          mix(ink.add(front.add(rear).mul(core).mul(0.19)).add(fireline).min(1), float(1), u.dark),
        ),
    );
  })();
}
