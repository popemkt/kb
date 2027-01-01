import {
  Fn,
  floor,
  fract,
  uv,
  vec4,
  float,
  abs,
  max,
  min,
  mix,
  length,
  sin,
  cos,
  exp,
  smoothstep as s,
  sqrt,
  texture,
  vec2,
  vec3,
} from "three/tsl";
import { SKIFF } from "./painting";
import type { Texture } from "three/webgpu";

import { type F, type V, type RGB, type Tide, gauss, peak, position, sky, daylight } from "./light";

function surface(u: Tide, p: V, ether: RGB, sheet: Texture) {
  const z = p.y.sub(0.746).toVar(),
    x = p.x.sub(u.sun.x);
  const w = vec2(p.x.mul(3.83), 1.42)
    .div(max(0.06, z.add(0.104)))
    .toVar();
  const chop = u.flow(w.mul(vec2(1.36, 8.8)).add(u.time.mul(0.382))).toVar();
  // Long bands of sky between the waves on the day side. Both seas
  // reflect the same blue and break up the same sun path.
  const day = u.dark.oneMinus();
  const swell = u.flow(p.mul(vec2(2.8, 63)).add(u.time.mul(0.16))).x;
  const clear = s(-1.71, 2.25, p.x.add(swell.sub(0.5).mul(0.99)))
    .oneMinus()
    .mul(day);
  const color = mix(
    vec3(0.012, 0.078, 0.321),
    vec3(0.058, 0.56, 0.857),
    s(0.24, 0.692, chop.x),
  ).toVar();
  const shallows = mix(
    vec3(0.031, 0.393, 0.762),
    vec3(0.599, 0.903, 1.013),
    s(0.14, 0.778, chop.x.add(swell.sub(0.5).mul(0.3))),
  );
  color.assign(mix(color, shallows, clear));
  color.addAssign(s(0.662, 0.795, chop.x).mul(vec3(0.71, 0.87, 1)));
  color.addAssign(gauss(x.add(chop.y.sub(0.5).mul(1.77)).mul(3.1)).mul(vec3(1.02, 0.89, 0.78)));
  color.assign(mix(color, vec3(0.944, 0.96, 1.07), exp(max(z, 0).mul(-91)).mul(0.85)));
  const shade = mix(vec3(0.799, 0.994, 1.113), vec3(0.021, 0.089, 0.207), u.dark);
  const title = s(-0.78, 0.44, p.x)
    .oneMinus()
    .max(s(0.5, 0.78, u.zoom).oneMinus())
    .mul(s(0.741, 0.809, p.y));
  const calm = s(-1.06, 1.86, p.x)
    .oneMinus()
    .mul(s(0.738, 0.886, p.y))
    .mul(0.73)
    .max(title.mul(0.54));
  const reflectionMask = mix(calm, title.mul(0.826), u.dark).max(s(0.818, 0.97, p.y).mul(0.995));
  color.assign(mix(color, shade, reflectionMask));
  const fleet = vec2(
    p.x.add(u.zoom.mul(0.93).sub(0.587)).add(sin(u.time.mul(0.191)).mul(0.031)),
    p.y.sub(0.784).add(sin(u.time.mul(1.37)).mul(0.0023)),
  )
    .sub(u.tilt.mul(0.052))
    .toVar();
  const reflection = gauss(fleet.x.add(chop.x.sub(0.5).mul(0.12)).mul(48))
    .mul(s(0.78, 0.791, p.y))
    .mul(s(0.78, 0.873, p.y).oneMinus());
  color.assign(mix(color, vec3(0.71, 0.181, 0.153), reflection.mul(chop.x)));
  const angle = sin(u.time.mul(1.135)).mul(0.058);
  const bow = vec2(
    fleet.x.mul(cos(angle)).sub(fleet.y.mul(sin(angle))),
    fleet.y.mul(cos(angle)).add(fleet.x.mul(sin(angle))),
  );
  const distant = vec2(p.x.add(u.zoom.mul(0.705)), p.y.sub(0.758)).mul(4.17);
  const skiff = (at: V, level: number) =>
    texture(
      sheet,
      vec2(SKIFF.x, SKIFF.y)
        .add(at.mul(1220))
        .div(vec2(1280, 512))
        .clamp(vec2(0.638, 0.494), vec2(0.85, 0.96)),
    ).level(float(level));
  const launch = skiff(distant, 3.7),
    sail = skiff(bow, 1.42);
  const ocean = mix(ether, color, s(-0.002, 0.002, z));
  return mix(mix(ocean, launch.rgb, launch.a.mul(0.74)), sail.rgb, sail.a);
}
function shelf(u: Tide, p: V) {
  const x = p.x.div(u.zoom).toVar();
  const slope = max(x.add(1.326), 0);
  const roof = p.y
    .sub(0.471)
    .add(slope.mul(slope).mul(0.134))
    .add(sin(u.time.mul(0.253)).mul(0.013))
    .toVar();
  const depth = p.y
    .sub(0.598)
    .add(x.mul(0.078))
    .add(sin(u.time.mul(0.312)).mul(0.017))
    .toVar();
  // In the narrow end of the ellipse a step in x covers more water
  // than the radial coordinate suggests. Correct the falloff there
  // so the lip can wrap around the tip without flooding the interior.
  const point = vec2(x.sub(1.92).div(2.14), depth.div(0.143));
  const radial = length(point);
  const taper = s(-0.212, 0.129, x).oneMinus();
  const basin = radial.sub(1).mul(0.143).mul(taper.mul(3.08).add(1));
  return { roof, basin };
}
// A pearl leaves the lower sea after the flukes clear it.
// A touch releases a second one. The sky shows through the body and
// the sun-facing edge carries a crescent with a pin of white.
function exchange(u: Tide, p: V, sea: F, air: RGB) {
  const age = u.press.z;
  const rising = s(0.97, 4.83, u.age);
  const lift = vec2(
    sin(rising.mul(5))
      .mul(0.043)
      .sub(0.17)
      .sub(s(0, 0.38, rising).mul(0.196))
      .mul(u.zoom),
    rising.mul(-0.456).add(0.62),
  );
  const parcel = p.sub(lift);
  const hand = p.sub(u.press.xy).add(vec2(sin(age.mul(5)).mul(0.025), age.mul(age).mul(0.177)));
  const radius = s(0, 0.184, age)
    .mul(s(1.07, 1.82, age).oneMinus())
    .mul(0.023);
  const finger = hand.div(max(0.0001, radius));
  const idle = parcel.div(0.0127);
  const q = mix(
    idle,
    finger,
    s(0, 0.082, length(hand))
      .oneMinus()
      .mul(s(0, 0.004, radius)),
  ).mul(vec2(1, 0.807));
  const r = length(q);
  const rim = s(0.62, 0.88, r).mul(s(-0.21, 0.86, q.x.sub(q.y.mul(0.57))));
  const glint = gauss(length(q.sub(vec2(0.32, -0.53))).mul(4.2));
  const tone = mix(
    vec3(0.022, 0.276, 0.702),
    vec3(0.162, 0.927, 1),
    s(-0.3, 0.941, q.y.add(q.x.mul(0.43))),
  );
  const drop = tone.add(vec3(0.99, 0.87, 0.57).mul(glint.add(rim)));
  return mix(
    air,
    drop,
    s(0.818, 1.12, r)
      .oneMinus()
      .mul(s(-0.016, 0.011, sea)),
  );
}

// Return rain. Each lane holds one rising bead with its own phase,
// starting height, size and lateral drift.
function returnRain(u: Tide, p: V, depth: F) {
  const lane = p.x.div(u.zoom).add(0.97).mul(12);
  const id = floor(lane);
  const random = u.jitter(vec2(id.add(0.5), 1.5));
  const bias = u.jitter(vec2(id.add(0.5), 7.5));
  const phase = fract(u.time.mul(0.421).add(random.x.mul(3)));
  const side = lane
    .sub(id)
    .sub(0.5)
    .add(random.y.sub(0.5).mul(0.408))
    .add(bias.y.sub(0.5).mul(0.064).mul(phase));
  const near = gauss(id.sub(7).mul(0.179))
    .mul(s(-6, -3, u.age))
    .mul(s(2, 5, u.age).oneMinus());
  const offset = vec2(
    side.mul(u.zoom).div(12),
    depth.sub(phase.oneMinus().mul(bias.x.mul(0.141).add(0.058))),
  );
  const r = length(offset).div(bias.y.mul(0.93).add(0.39));
  const shine = peak(r, 0.0023).mul(1.53).add(peak(r, 0.0041).mul(0.165));
  // The glow must vanish before the neighbouring lane takes over.
  const fade = s(0.217, 0.487, abs(fract(lane).sub(0.5))).oneMinus();
  const color = mix(vec3(0.77, 1.05, 1.17), vec3(1.35, 0.739, 0.244), s(0.43, 0.48, bias.x));
  return color
    .mul(fade)
    .mul(shine)
    .mul(near)
    .mul(s(0, 0.29, phase))
    .mul(s(0.435, 0.546, p.y).oneMinus())
    .mul(s(-0.021, 0.013, depth));
}

// A shoal threads through the water ahead of the calf. Each fish
// swims to the left a little faster than the mother, then dives.
function shoal(u: Tide, p: V, c: RGB) {
  const along = p.x.sub(u.body.x).div(u.zoom);
  const swim = along.add(u.age.mul(0.036));
  const lane = swim.mul(8.6).add(s(0.536, 0.837, swim).mul(2.78));
  const noise = u.jitter(vec2(floor(lane).add(0.5), 71.5)).toVar();
  const run = fract(lane).sub(0.543).add(noise.x.sub(0.5).mul(0.39)).div(13);
  const path = along.sub(0.489);
  const y = p.y
    .sub(u.body.y)
    .add(0.012)
    .sub(path.mul(0.193))
    .sub(path.mul(path).mul(0.27))
    .add(noise.y.sub(0.5).mul(0.068))
    .add(sin(u.time.mul(1.81).add(lane.mul(2))).mul(0.005));
  const size = noise.y.mul(0.55).add(0.71);
  const fin = vec2(run.div(0.0112), y.div(0.0042).div(u.zoom.mul(0.43).add(0.57))).div(size);
  const body = length(fin);
  const fork = abs(fin.y);
  const tail = fork.sub(fin.x.sub(0.686).mul(1.25)).max(fin.x.sub(1.3).sub(fork.mul(0.319)));
  const shape = s(-0.36, 0.36, min(body.sub(0.89), tail))
    .oneMinus()
    .mul(s(0.393, 0.488, abs(fract(lane).sub(0.5))).oneMinus());
  const group = s(0.295, 0.522, along)
    .mul(s(0.947, 1.17, along).oneMinus())
    .mul(s(-3.36, -1.32, u.age))
    .mul(s(3.81, 6.31, u.age).oneMinus());
  const color = mix(
    vec3(1.13, 0.541, 0.089),
    vec3(1.27, 0.917, 0.38),
    s(-0.53, 0.94, fin.y.negate()),
  );
  return mix(c, color, shape.mul(group));
}

function constellations(u: Tide, p: V, chart: Texture, shear: V, fold: V) {
  const t = u.time;
  const day = u.dark.oneMinus();
  const chartPos = vec2(p.x.div(u.zoom).add(2.637), p.y)
    .add(shear.mul(day.mul(0.025).add(0.004)))
    .add(vec2(sin(t.mul(0.31)).mul(0.028), 0));
  const marks = texture(chart, chartPos.div(vec2(2.5, 0.5))).level(day.mul(2.99).add(0.72));
  const spark = gauss(p.x.div(u.zoom).add(u.age.mul(0.327)).sub(0.58).mul(1.34))
    .mul(s(-0.3, 2, u.age))
    .mul(1.75);
  const brilliance = fold.x
    .mul(0.61)
    .add(0.205)
    .mul(u.dark)
    .add(spark)
    .add(u.light.mul(2.6))
    .mul(u.stars);
  const arc = marks.a.mul(s(0.132, 0.19, p.y)).mul(s(0.421, 0.495, p.y).oneMinus());
  return mix(vec3(0.6, 0.98, 1), marks.rgb, u.dark)
    .mul(arc)
    .mul(brilliance);
}
function water(u: Tide, p: V, air: RGB, chart: Texture) {
  const t = u.time;
  const shear = u
    .flow(p.mul(vec2(12, 31)).add(vec2(t.mul(0.28), t.mul(0.16))))
    .sub(0.5)
    .toVar();
  const { roof, basin } = shelf(u, p);
  const local = gauss(p.x.sub(u.body.x).sub(0.13).mul(5.1))
    .mul(gauss(p.y.sub(u.body.y).sub(0.04).mul(10)))
    .mul(u.visible.x);
  const path = p.x.div(u.zoom).add(0.478);
  const crest = gauss(abs(path).sub(u.age.sub(1).mul(0.381)).mul(3.97))
    .mul(s(0.393, 0.525, p.y).oneMinus())
    .mul(s(1, 1.83, u.age))
    .mul(s(2, 4.45, u.age).oneMinus());
  const hanging = roof.add(local.mul(0.027)).sub(crest.mul(0.012)).toVar();
  const boundary = min(hanging, basin).toVar();
  const d = boundary
    .add(shear.x.mul(0.011))
    .add(
      u
        .jitter(p.mul(vec2(120, 234)).add(t.mul(0.45)))
        .x.sub(0.5)
        .mul(0.004),
    )
    .toVar();
  const z = max(0, d.negate()).toVar(),
    thin = exp(z.mul(-26)).toVar();
  const ceiling = s(-0.4, 0.11, p.x.div(u.zoom))
    .oneMinus()
    .max(s(0.225, 0.39, p.y).oneMinus())
    .toVar();
  // Pull the caustics along the shelf, bunching them on the lip.
  const fold = u.flow(vec2(p.x.mul(4).add(t.mul(0.123)), z.mul(13).sub(t.mul(0.065)))).toVar();
  const v = vec2(p.x.mul(8).add(t.mul(0.248)), sqrt(z.add(0.0001)).mul(31))
    .add(fold.mul(1.45))
    .add(shear.mul(0.342))
    .toVar();
  const cells = (at: V) => {
    const sample = u
      .jitter(at.add(u.flow(at.mul(0.63).add(t.mul(0.071))).mul(2)).add(t.mul(0.052)))
      .toVar();
    return peak(sample.x.sub(sample.y), 0.091);
  };
  const lace = cells(v)
    .mul(0.69)
    .add(cells(v.mul(2.64)).mul(0.34))
    .toVar();
  const pulse = peak(p.x.sub(u.wave.x.mul(1.13)).add(1.72), 0.217)
    .mul(u.wave.y)
    .mul(2.25);
  const light = u.glow.add(pulse);
  const teal = vec3(0.008, 0.9, 0.982);
  const caustic = lace
    .mul(0.265)
    .mul(s(0.1, 0.25, p.y).mul(0.152).add(thin))
    .mul(light)
    .toVar();
  const body = mix(vec3(0.024, 0.309, 0.781), vec3(0.018, 0.026, 0.149), ceiling).toVar();
  body.addAssign(vec3(0.013, 0.044, 0.087).mul(shear.y.add(0.42)));
  body.addAssign(vec3(0.018, 0.178, 0.261).mul(fold.y).mul(z.mul(-10).exp()));
  body.assign(mix(body, teal, thin.mul(0.97).clamp()));
  body.addAssign(vec3(0.12, 1.16, 1.63).mul(caustic));
  const tide = vec3(0.25, 0.51, 0.35).mul(0.5).mul(thin).mul(lace).mul(u.glow);
  body.addAssign(tide);
  body.assign(daylight(u, p, body, hanging));
  body.addAssign(constellations(u, p, chart, shear, fold).mul(ceiling));
  const hand = p.sub(u.press.xy);
  const wave = length(hand).sub(u.press.z.mul(0.314));
  const rings = peak(wave, 0.023).mul(exp(u.press.z.mul(-1.44)));
  body.addAssign(vec3(0.16, 0.67, 1).mul(rings));
  const facing = s(0.18, 0.24, p.x.div(u.zoom).add(0.348))
    .mul(s(0.518, 0.574, p.y.add(p.x.div(u.zoom).mul(0.078))).oneMinus())
    .mul(s(0.359, 0.414, p.y.add(p.x.mul(0.1))))
    .toVar();
  const chop = u
    .flow(
      p
        .mul(vec2(29, 181))
        .add(shear)
        .add(vec2(t.mul(0.53), t.mul(1.29))),
    )
    .x.toVar();
  const reflection = peak(p.x.sub(u.sun.x), 0.237).toVar();
  const top = mix(vec3(0.03, 0.24, 0.574), vec3(0.049, 0.816, 1), s(0.23, 0.71, chop)).add(
    vec3(1.14, 1, 0.82).mul(s(0.665, 0.799, chop.add(reflection.mul(0.276)).add(thin.mul(0.124)))),
  );
  body.assign(mix(body, top, facing.mul(0.92)));

  // Spread the core out where the upper shelf meets the breadcrumb row.
  const band = s(0.088, 0.141, p.y).oneMinus();
  const focus = d.div(band.mul(2.3).add(1));
  const edge = exp(abs(focus).mul(-248))
    .mul(0.87)
    .add(gauss(focus.mul(451)))
    .mul(light)
    .toVar();
  const white = vec3(0.954, 1.05, 1.15).mul(edge).mul(band.mul(-0.38).add(1));
  const lit = mix(exchange(u, p, boundary, air), body, s(-0.0017, 0.0017, focus).oneMinus())
    .add(white)
    .add(
      vec3(0.06, 0.39, 0.423)
        .mul(exp(abs(d).mul(-54)))
        .mul(u.glow),
    );
  return {
    lit: lit.add(returnRain(u, p, hanging)),
    d: boundary.add(shear.x.mul(0.006)),
  };
}
export function oceans(u: Tide, bank: Texture, sheet: Texture, chart: Texture) {
  return Fn(() => {
    const p = position(u, uv());
    const heaven = sky(u, bank, p);
    const { lit, d } = water(u, p, surface(u, p, heaven, sheet), chart);
    const c = shoal(u, p, lit).toVar();
    const light = s(0.88, 1, p.y).mul(u.dark.oneMinus());
    c.assign(mix(c, vec3(0.792, 0.947, 1), light));
    return vec4(c, d);
  })();
}
