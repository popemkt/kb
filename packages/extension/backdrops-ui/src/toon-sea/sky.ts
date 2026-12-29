/** The sky occupies just the strip above the horizon. The ocean samples
 * this same picture, so the terminator, passing clouds and sunset colours
 * all have a single position in the world. */
import {
  Fn,
  abs,
  exp,
  dot,
  float,
  floor,
  fract,
  length,
  mix,
  sin,
  sign,
  smoothstep,
  texture,
  texture3D,
  Loop,
  If,
  Break,
  max,
  uv,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import type { Data3DTexture, Texture } from "three/webgpu";
import { fbm4, hash2, hash } from "../gpu/noise";
import {
  fromLight,
  gaussian,
  HORIZON,
  source,
  type F,
  type Sea,
  type V2,
  type V3,
} from "./toon-sea-shader";

function stars(p: V2, t: F) {
  const grid = p.mul(13.7).toVar();
  const cell = floor(grid).toVar();
  const seed = hash(cell).toVar();
  const dist = length(fract(grid).sub(hash2(cell).mul(0.78).add(0.11))).toVar();
  const twinkle = sin(t.mul(1.65).add(seed.mul(143)))
    .mul(0.16)
    .add(0.79);
  return gaussian(dist.mul(seed.mul(-24).add(49)))
    .mul(twinkle)
    .mul(smoothstep(0.36, 1, seed));
}

/** Integrate the lit density in depth. Shear increases with altitude,
 * so a tower rolls over while the anchored shelf barely moves. */
function bankAt(u: Sea, bank: Data3DTexture, p: V2, scale: V2, detail: V2) {
  const pos = vec2(p.x.div(scale.x).add(0.5), p.y.div(scale.y)).toVar();
  const light = float(0).toVar(),
    alpha = float(0).toVar();
  If(
    abs(pos.x.sub(0.5)).lessThan(0.52).and(pos.y.greaterThan(-0.04)).and(pos.y.lessThan(1)),
    () => {
      const shear = sin(pos.x.mul(19).add(u.wind.mul(9))).mul(0.021);
      const turn = vec2(u.tilt.x.mul(0.034).add(shear), u.tilt.y.mul(0.049)).toVar();
      const path = pos
        .add(detail.mul(vec2(0.015, 0.036)))
        .add(vec2(shear.mul(pos.y), 0))
        .toVar();
      Loop({ start: 0, end: 22, type: "int", condition: "<" }, ({ i }) => {
        const z = float(i).add(0.5).div(22).toVar();
        const place = path.add(turn.mul(z.sub(0.5)));
        const sample = texture3D(bank, vec3(place, z)).level(float(0)).toVar();
        const layer = sample.r.mul(0.86).mul(alpha.oneMinus()).toVar();
        light.addAssign(layer.mul(sample.g));
        alpha.addAssign(layer);
        If(alpha.greaterThan(0.993), () => {
          Break();
        });
      });
    },
  );
  const column = light.div(max(0.01, alpha)).toVar();
  const tone = column.add(pos.y.mul(0.078)).add(detail.y.mul(0.12)).toVar();
  return vec4(cloudColour(u, tone, alpha), smoothstep(0.19, 0.85, alpha)).toVar();
}

/** Both the banks and detached curls catch the same peach or silver rim. */
function cloudColour(u: Sea, tone: F, alpha: F) {
  const sunlit = smoothstep(0.57, 0.995, tone);
  const day = mix(vec3(0.242, 0.387, 0.775), vec3(0.792, 0.739, 0.946), smoothstep(0.0, 0.42, tone))
    .add(vec3(0.211, 0.064, -0.254).mul(smoothstep(0.37, 0.7, tone)))
    .add(vec3(0.023, 0.185, 0.33).mul(sunlit));
  const night = mix(vec3(0.019, 0.045, 0.118), vec3(0.243, 0.324, 0.533), tone).add(
    vec3(0.47, 0.51, 0.54).mul(sunlit.mul(sunlit)),
  );
  const sheen = smoothstep(0.32, 0.77, tone).mul(smoothstep(1, 0.48, alpha));
  const fringe = mix(vec3(0.12, 0.15, 0.21), vec3(0.39, 0.46, 0.58), u.dark);
  return mix(day, night, u.dark).add(fringe.mul(sheen));
}

function floatingTufts(
  u: Sea,
  tufts: Texture,
  sky: V3,
  sample: { st: V2; detail: V2; across: F; above: F },
) {
  const { st, detail, across, above } = sample;
  const p = st.add(detail.mul(vec2(0.033, 0.072)).div(vec2(u.aspect, 1))).toVar();
  const density = texture(tufts, p).level(float(0)).r.toVar();
  const colour = sky.toVar();
  If(density.greaterThan(0.007), () => {
    const curl = fbm4(vec2(across.mul(121), above.mul(143)).sub(u.time.mul(1.16))).sub(0.46);
    const fibres = fbm4(vec2(across.mul(254), above.add(across.mul(0.27)).mul(90))).sub(0.46);
    const dx = mix(0.006, -0.006, smoothstep(-0.2, 0.2, across)).div(u.aspect);
    const edge = vec2(dx, 0.012);
    const side = texture(tufts, p.sub(edge))
      .level(float(0))
      .r.sub(texture(tufts, p.add(edge)).level(float(0)).r);
    // The moon gives softer, broader silver light than direct daylight.
    const contrast = mix(1, 0.48, u.dark);
    const halo = density.mul(curl.mul(1.61).add(fibres.mul(1.73)).mul(contrast).add(1)).toVar();
    const alpha = smoothstep(0, 1, halo.max(0).sqrt())
      .mul(u.calm.oneMinus())
      .mul(smoothstep(0.012, 0.054, above));
    const lit = side
      .mul(0.25)
      .add(curl.mul(0.62))
      .add(fibres.mul(0.35))
      .mul(contrast)
      .add(0.63)
      .add(density.mul(0.19))
      .clamp(0, 1)
      .toVar();
    // A small tuft transmits light through its core. Soften the silver
    // fringe to keep it from reading as a hollow soap bubble at night.
    const down = cloudColour(u, lit, alpha.mul(0.62).add(0.38));
    const soft = mix(down, vec3(0.39, 0.51, 0.76), u.dark.mul(0.32));
    colour.assign(mix(sky, soft, alpha.mul(0.73)));
  });
  return colour;
}

export function skyFragment(u: Sea, bank: Data3DTexture, gust: Texture, tufts: Texture) {
  return Fn(() => {
    const st = uv();
    const above = st.y.mul(1 - HORIZON);
    const at = vec2(st.x, above.add(HORIZON));
    const delta = fromLight(u, at).toVar();
    const r = length(delta).toVar();
    const across = delta.x.sub(u.tilt.x.mul(0.026)).toVar();
    const daylight = mix(vec3(0.63, 0.89, 1), vec3(0.047, 0.57, 0.975), st.y);
    const night = mix(vec3(0.16, 0.32, 0.58), vec3(0.012, 0.048, 0.175), st.y);
    const sky = mix(daylight, night, u.dark).toVar();
    sky.addAssign(
      vec3(0.96, 0.98, 1)
        .mul(stars(vec2(across, above), u.time))
        .mul(u.dark)
        .mul(smoothstep(0.07, 0.22, above)),
    );
    // Swept ice clouds follow the wind, with finer structure in the east.
    const wisps = fbm4(
      vec2(
        across.mul(1.92).sub(u.wind),
        above
          .sub(across.mul(0.079))
          .add(sin(across.mul(2)).mul(0.034))
          .mul(44),
      ),
    );
    sky.addAssign(
      vec3(0.32, 0.23, 0.14)
        .mul(smoothstep(0.495, 0.72, wisps))
        .mul(smoothstep(0.08, 0.32, above))
        .mul(u.dark.mul(-0.89).add(1)),
    );
    const distance = fbm4(vec2(across.mul(4).sub(u.wind), above.mul(13)));
    const low = smoothstep(0.013, 0.001, above.sub(distance.mul(distance).mul(0.16))).mul(
      smoothstep(0.08, 0.84, abs(across)),
    );
    sky.assign(mix(sky, mix(vec3(0.94, 0.958, 1), vec3(0.084, 0.19, 0.41), u.dark), low));
    const detail = vec2(
      fbm4(vec2(across.mul(15).sub(u.wind.mul(3)), above.mul(18).sub(u.wind))),
      fbm4(vec2(across.mul(23).add(6).sub(u.wind.mul(5)), above.mul(26).sub(u.wind.mul(4)))),
    )
      .sub(0.5)
      .toVar();
    // Vary the pressure boundary at two scales so that even a resting
    // fingertip separates individual tufts of vapour.
    const curl = vec2(
      distance,
      fbm4(vec2(across.mul(7).add(u.wind), above.mul(9).sub(u.wind))),
    ).sub(0.5);
    const span = u.brush.min(1.35);
    const eddies = span.sqrt();
    const air = st.add(
      detail
        .mul(vec2(0.128, 0.29))
        .add(curl.mul(vec2(0.16, 0.34)))
        .mul(eddies)
        .div(vec2(u.aspect, 1)),
    );
    const pressure = texture(gust, air).r.mul(u.calm.oneMinus()).toVar();
    const dx = vec2(span.mul(0.023).div(u.aspect), 0);
    const dy = vec2(0, span.mul(0.059));
    const grad = vec2(
      texture(gust, air.add(dx)).r.sub(texture(gust, air.sub(dx)).r),
      texture(gust, air.add(dy)).r.sub(texture(gust, air.sub(dy)).r),
    ).toVar();
    const push = grad
      .mul(0.076)
      .add(vec2(grad.y, grad.x.negate()).mul(0.038))
      .mul(span)
      .mul(u.calm.oneMinus());
    const contact = vec2(at.x.mul(u.aspect), at.y).add(push);
    const left = bankAt(u, bank, contact.sub(u.left.xy), u.left.zw, detail);
    const right = bankAt(u, bank, contact.sub(u.right.xy), u.right.zw, detail);
    const base = above.add(0.01).add(u.tilt.y.mul(0.008)).add(push.y);
    const distant = bankAt(
      u,
      bank,
      vec2(
        across
          .sub(sin(across.mul(4)).mul(0.071))
          .sub(u.wind.mul(0.036))
          .div(2.17)
          .fract()
          .sub(0.5),
        base,
      ),
      vec2(1, sin(across.mul(5.5)).mul(0.056).add(0.161).mul(u.clouds)),
      detail,
    );
    sky.assign(mix(sky, distant.rgb, distant.a.mul(smoothstep(0.75, 1.49, abs(across))).mul(0.77)));
    // The same eddies that shape the bank leave thin scraps of vapour
    // across a fresh opening, particularly along a narrow brush stroke.
    const wispsLeft = smoothstep(-0.13, 0.19, detail.y.add(curl.x.mul(0.46)));
    const torn = pressure.mul(detail.x.mul(2.05).add(detail.y.mul(0.76)).add(0.89));
    const cut = smoothstep(0.1, 0.89, torn).mul(wispsLeft.mul(-0.46).add(1)).toVar();
    const rim = source(u).mul(cut.mul(0.47).mul(u.dark.mul(-0.26).add(1)));
    sky.assign(mix(sky, right.rgb.add(rim), right.a.mul(cut.oneMinus())));
    sky.assign(mix(sky, left.rgb.add(rim), left.a.mul(cut.oneMinus())));
    sky.assign(
      mix(
        sky,
        mix(vec3(0.593, 0.835, 0.991), vec3(0.19, 0.32, 0.565), u.dark),
        exp(above.mul(-23)).mul(0.92),
      ),
    );

    const lifted = floatingTufts(u, tufts, sky, { st, detail, across, above });
    return vec4(illuminate(u, lifted, delta, r), 1);
  })();
}

function illuminate(u: Sea, colour: V3, delta: V2, r: F) {
  const sky = colour.toVar();
  // A little earthshine fills the unlit part of the moon. Only the
  // unoccluded crescent emits light into the lens.
  const radius = mix(0.039, 0.063, u.dark);
  const disc = smoothstep(radius.add(0.0016), radius.sub(0.0016), r).toVar();
  const surge = u.contactGain;
  // In projection each chord of the sphere is lit up to the same
  // fraction of its width. The terminator goes through a straight line
  // at quarter moon and curves the other way as light reaches the centre.
  const along = dot(delta, vec2(3, -2)).div(Math.sqrt(13)).toVar();
  const across = dot(delta, vec2(2, 3)).div(Math.sqrt(13));
  const chord = max(0, radius.mul(radius).sub(across.mul(across))).sqrt();
  const facing = along.mul(sign(u.moon.x)).toVar();
  const terminator = facing.add(chord.mul(u.moon.y));
  const lit = mix(
    float(1),
    smoothstep(-0.00155, 0.00155, terminator).mul(smoothstep(0, 0.23, u.radiance)),
    u.dark,
  ).toVar();
  const halo = vec3(1, 0.529, 0.162)
    .mul(gaussian(r.mul(10)))
    .mul(0.386)
    .add(
      vec3(1, 0.42, 0.24)
        .mul(exp(r.mul(-5.4)))
        .mul(0.316),
    );
  const shafts = fbm4(
    vec2(delta.x.div(abs(delta.y).add(0.055)).mul(4.4).add(u.wind), u.wind.mul(0.3)),
  );
  const rays = smoothstep(0.05, 0.18, r)
    .mul(gaussian(r.mul(2.25)))
    .mul(shafts.add(0.1).mul(surge.mul(mix(1.32, 3.6, u.dark)).add(0.88)))
    .mul(u.flare);
  sky.assign(
    mix(sky, vec3(0.95, 0.687, 0.428), gaussian(r.mul(6.4)).mul(u.dark.oneMinus()).mul(0.66)),
  );
  sky.addAssign(
    mix(
      halo,
      source(u)
        .mul(exp(r.mul(-10)))
        .mul(0.51)
        .mul(mix(0.46, 1, u.radiance)),
      u.dark,
    ),
  );
  const flash = gaussian(r.mul(6))
    .mul(0.57)
    .add(gaussian(r.sub(u.contact.mul(0.21).add(0.031)).mul(44)).mul(0.088));
  const spark = mix(vec3(0.27, 0.102, 0.024), source(u), u.dark);
  sky.addAssign(spark.mul(flash).mul(surge).mul(u.flare));
  sky.addAssign(source(u).mul(rays.mul(mix(0.145, 0.056, u.dark))));
  sky.addAssign(
    source(u)
      .mul(gaussian(r.sub(radius).mul(58)))
      .mul(mix(1, smoothstep(-0.024, 0.034, terminator), u.dark))
      .mul(0.134)
      .mul(u.radiance),
  );
  sky.assign(
    mix(
      sky,
      mix(
        vec3(0.133, 0.226, 0.406)
          .add(vec3(0.92, 1.27, 1.58).mul(r))
          .mul(smoothstep(0, 1, u.radiance)),
        vec3(1.41, 1.33, 1.23),
        lit,
      ),
      disc,
    ),
  );
  return sky;
}
