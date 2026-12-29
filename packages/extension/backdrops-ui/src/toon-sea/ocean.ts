/** A perspective grid with its rows distributed in projected depth.
 * The camera is one unit above the mean sea. Each strip can hide the
 * strip behind it. The same phase gives the displacement and both slopes
 * so even a thin line on the lip follows the swell. */
import { Mesh, NodeMaterial, PlaneGeometry } from "three/webgpu";
import {
  Fn,
  If,
  abs,
  clamp,
  cos,
  exp,
  float,
  floor,
  fract,
  max,
  min,
  mix,
  pow,
  sin,
  smoothstep,
  uv,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import type { PictureSampler } from "@kb/scene-gpu";
import type { Grounds } from "../gpu/gpu-scene";
import { gnoise, hash, hash2 } from "../gpu/noise";
import {
  HORIZON,
  expose,
  gaussian,
  fromLight,
  source,
  screen,
  type F,
  type Sea,
  type V2,
  type V3,
} from "./toon-sea-shader";

import { surface, wakeScale, seaPoint, project, incidence, FOCAL, WAKE_DEPTH } from "./surface";

/** Sparse four-point flashes on the glitter path. Cell centres stay
 * fixed over their short lifetime. The next highlights form downstream. */
function glintCell(u: Sea, p: V2) {
  const grid = p.toVar();
  const cell = floor(grid).toVar();
  const seed = hash(cell).toVar();
  const cycle = u.time.mul(seed.mul(0.166).add(0.316)).add(seed.mul(9.36)).toVar();
  const flash = pow(
    max(
      0,
      cos(
        fract(cycle)
          .sub(0.5)
          .mul(Math.PI * 2),
      ),
    ),
    7,
  );
  const centre = cell
    .add(
      hash2(cell.add(floor(cycle).mul(11.44)))
        .mul(0.53)
        .add(0.235),
    )
    .toVar();
  return { centre, offset: grid.sub(centre), flash: flash.toVar() };
}

function fourPoint(offset: V2, flash: F, depth: F) {
  const radius = abs(offset).mul(vec2(1, 0.588)).toVar();
  const star = exp(radius.x.add(radius.y).mul(-9.9).sub(radius.x.mul(radius.y).mul(1060)));
  return star
    .mul(flash)
    .mul(smoothstep(0, 0.13, depth))
    .mul(3.9);
}

/** A wake is a height perturbation to the mesh, in the same coordinates
 * as the swell. Differentiate its height in the simulation, then convert
 * both slopes to world space using X=x/depth and Z=FOCAL/depth. */
function disturbedSurface(u: Sea, x: F, depth: F, trail: PictureSampler) {
  return Fn(() => {
    const total = surface(u, x, depth).toVar();
    If(u.agitation.greaterThan(0.001), () => {
      const at = vec2(x.div(u.aspect).add(0.5), depth.div(WAKE_DEPTH).oneMinus()).toVar();
      const scale = wakeScale(depth);
      const gain = u.agitation
        .mul(smoothstep(0.03, 0.12, depth))
        .mul(scale.sqrt())
        .mul(0.074);
      function elevation(pos: V2) {
        const h = trail(pos).r.toVar();
        return h.div(abs(h).add(0.87)).mul(gain);
      }
      const step = scale.max(0.55);
      const dx = vec2(step.mul(0.011).div(u.aspect), 0),
        dz = vec2(0, step.mul(0.005 / WAKE_DEPTH));
      const hx = elevation(at.add(dx))
        .sub(elevation(at.sub(dx)))
        .div(step.mul(0.022))
        .toVar();
      const hd = elevation(at.sub(dz))
        .sub(elevation(at.add(dz)))
        .div(step.mul(0.01));
      const worldX = hx.mul(depth);
      const worldZ = x.mul(hx).add(depth.mul(hd)).mul(depth).div(-FOCAL);
      total.addAssign(vec3(elevation(at), worldX, worldZ));
    });
    return total;
  })();
}

/** Scattered flecks catch on the rising side of a wave. The water
 * darkens inside the trough and the plankton lingers along the stroke. */
function sprayLight(u: Sea, wake: V3, patch: { texture: F; pos: V2; body: V3; stretch: F }) {
  const { texture, pos, body, stretch } = patch;
  const rising = max(0, wake.g).toVar();
  const crest = rising.div(rising.add(0.068));
  const motes = gnoise(pos.mul(vec2(22, 35)).add(u.time.mul(0.2)));
  const scatter = smoothstep(0.59, 0.87, texture.add(motes.mul(0.61)));
  const film = wake.b.mul(0.56).add(crest.mul(0.42));
  const lip = max(0, wake.r).toVar();
  const hollow = max(0, wake.r.negate()).toVar();
  const spray = film.mul(scatter.mul(0.96).add(0.052));
  const nocturnal = vec3(0.11, 0.24, 0.37).add(vec3(0.026, 0.91, 0.77).mul(u.plankton));
  const light = mix(vec3(0.75, 0.81, 0.81), nocturnal, u.dark);
  // Spread the same light over the projected face. Otherwise a small
  // patch of luminous foam can stretch into a bright vertical stroke.
  const footprint = smoothstep(1.18, 3.52, stretch).mul(-0.74).add(1);
  const broken = smoothstep(0.14, 0.49, texture).mul(0.49).add(0.68);
  const cap = lip.div(lip.add(0.32)).mul(0.38).mul(footprint).mul(broken);
  const trough = body.mul(hollow.div(hollow.add(0.54)).mul(0.32));
  return light.mul(spray.add(cap)).sub(trough).mul(u.agitation);
}

/** Beyond the mesh's resolved wavelengths, little horizontal glints
 * break up the distant surface with a screen-space frequency limit. */
function capillaries(u: Sea, x: F, d: F, trough: V3) {
  const field = gnoise(vec2(x.mul(6.4), d.mul(136).sub(u.time.mul(0.92)))).toVar();
  const detail = gnoise(vec2(x.mul(21.7), d.mul(151).sub(u.time.mul(1.46))));
  const chopLight = smoothstep(0.55, 1.02, field.add(detail.mul(0.37)))
    .mul(0.551)
    .add(0.15);
  return mix(trough, mix(vec3(0.36, 0.757, 0.994), vec3(0.087, 0.208, 0.37), u.dark), chopLight);
}

interface Path {
  dx: F;
  d: F;
  across: F;
  grain: F;
  slope: F;
  facing: F;
}
function reflection(u: Sea, { dx, d, across, grain, slope, facing }: Path) {
  // A passing wave carries a sliver off the main reflection.
  const speck = gnoise(vec2(across.mul(8.6), d.mul(107).sub(u.time.mul(1.91)))).sub(0.5);
  const moonlight = u.contactGain;
  const offset = dx
    .sub(u.moon.x.mul(u.dark).mul(moonlight).mul(0.038))
    .add(slope.mul(0.71))
    .add(grain.mul(0.13))
    .add(speck.mul(0.157))
    .toVar();
  const stripe = abs(offset).div(d.mul(0.54).add(0.086)).toVar();
  const path = d.sub(u.contact.sub(0.14).mul(0.4)).add(speck.mul(0.038));
  const shaft = gaussian(path.mul(17)).mul(moonlight).mul(1.42);
  const jump = u.stir
    .mul(gaussian(d.sub(u.stir.mul(-0.54).add(0.5)).mul(10)))
    .add(shaft)
    .toVar();
  const lobe = gaussian(stripe.mul(0.9)).toVar();
  const pattern = abs(facing.sub(0.196).add(speck.mul(0.87))).add(stripe.mul(0.182));
  const spec = smoothstep(0.161, 0.079, pattern.sub(jump.mul(0.112))).toVar();
  const glint = glintCell(u, vec2(dx, d).mul(vec2(5.56, 8.86)));
  const scatter = fourPoint(glint.offset, glint.flash, d).mul(
    gaussian(dx.div(d.add(0.226)).mul(1.86)),
  );
  const shine = spec
    .mul(1.08)
    .add(lobe.mul(mix(0.118, 0.214, u.dark)))
    .add(scatter.mul(jump.mul(3.4).add(1)).mul(smoothstep(0.18, 0.74, lobe).mul(0.76).add(0.24)))
    .mul(u.glitter)
    .mul(u.radiance)
    .mul(u.calm.mul(-0.68).add(1))
    .mul(jump.mul(0.53).add(1));
  return mix(vec3(1.26, 0.61, 0.266), vec3(0.824, 0.9, 1), u.dark).mul(shine);
}

/** Let the last swells taper at different depths in the same frame of
 * reference as the moving surface. The strongest glints end first. */
function dissolve(at: V2, across: F, height: F, grain: F) {
  const shore = at.y
    .add(height.mul(0.144))
    .add(grain.mul(0.023))
    .add(sin(across.mul(4.5)).mul(0.023));
  return smoothstep(0.018, 0.319, shore);
}

function colony(u: Sea, pos: V2) {
  return smoothstep(0.394, 0.631, gnoise(pos.mul(vec2(0.82, 0.75)).add(u.wind))).mul(u.plankton);
}

/** A glint sits on one point of a moving swell. Evaluate the light
 * there once across its whole cell, so a thin crest cannot clip an arm.
 * Reserve room either side of a typical lit shoulder for the rise. */
function planktonStar(u: Sea, across: F, d: F) {
  const spacing = vec2(8.8, 13.2);
  const drift = vec2(u.wind.mul(3), 9);
  const cell = glintCell(u, vec2(across, d).mul(spacing).add(drift));
  const centre = cell.centre.sub(drift).div(spacing).toVar();
  const brightness = float(0).toVar();
  If(
    cell.flash
      .mul(u.sparks)
      .greaterThan(0.001)
      .and(centre.y.greaterThan(0.06))
      .and(centre.y.lessThan(0.35)),
    () => {
      const depth = centre.y.div(0.88);
      const wave = surface(u, centre.x, depth).toVar();
      const below = depth.mul(wave.x.oneMinus()).toVar();
      const slope = abs(incidence(centre.x, below, wave));
      const light = gaussian(slope.sub(0.19).mul(7.4)).mul(smoothstep(0.054, 0.222, wave.x));
      const pos = seaPoint(u, centre.x, mix(below, depth, 0.18));
      const shift = below.sub(centre.y).mul(spacing.y).toVar();
      const offset = cell.offset.sub(vec2(0, shift));
      const room = smoothstep(0.18, 0.04, abs(shift));
      const glow = colony(u, pos).mul(smoothstep(0.025, 0.38, light));
      const star = fourPoint(offset, cell.flash, below);
      brightness.assign(
        star
          .mul(u.sparks)
          .mul(glow)
          .mul(room)
          .mul(smoothstep(0.35, 0.25, below)),
      );
    },
  );
  return brightness;
}

/** A few living points in each luminous patch. Use the same four-point
 * optics as the glitter path in smaller cells on the crest. */
function planktonLight(u: Sea, patch: { through: F; plankton: F; noisePos: V2; across: F; d: F }) {
  const { through, plankton, noisePos, across, d } = patch;
  const light = vec3(0).toVar();
  If(u.dark.mul(u.plankton).greaterThan(0), () => {
    const points = smoothstep(0.658, 0.748, gnoise(noisePos.mul(vec2(26, 26))));
    light.assign(vec3(0.27, 1.37, 1.15).mul(through).mul(points).mul(plankton));
    const star = planktonStar(u, across, d);
    light.addAssign(vec3(0.63, 1.35, 1.23).mul(star));
  });
  return light;
}

export function ocean(u: Sea, sky: PictureSampler, trail: PictureSampler, grounds: Grounds) {
  const material = new NodeMaterial();
  // Spend the most vertices toward the horizon where projected crests
  // are closest together. The near edge overscans even at maximum swell.
  // Draw the near strips first so a hidden facet can fail the depth
  // test before its light, particles and reflection have to be shaded.
  const depth = uv().y.mul(uv().y.mul(0.69).add(0.56));
  const across = float(0.5).sub(uv().x).mul(u.aspect);
  const field = disturbedSurface(u, across, depth, trail);
  const interpolated = varying(field);
  material.vertexNode = Fn(() => {
    const rise = project(depth, field.x);
    return vec4(
      float(1).sub(uv().x.mul(2)),
      rise.mul(2).sub(1),
      float(0.96).sub(depth.mul(0.6)),
      1,
    );
  })();
  material.fragmentNode = Fn(() => {
    const at = screen();
    const d = float(HORIZON).sub(at.y).max(0).toVar();
    // Project the small brush marks onto the wave face without squeezing
    // a high frequency texture through the fold at a grazing angle.
    const pos = seaPoint(u, across, max(0.067, mix(d, depth, 0.18)));
    const dx = fromLight(u, at).x.toVar();
    const h = interpolated.x;
    const noisePos = pos.add(vec2(0, u.time.mul(0.216)));
    const stroke = gnoise(noisePos.mul(vec2(2.41, 8.23))).toVar();
    const chop = gnoise(noisePos.mul(vec2(9, 23))).toVar();
    const grain = stroke
      .add(chop.mul(0.59))
      .sub(0.795)
      .mul(smoothstep(0.066, 0.32, d))
      .toVar();
    const facing = incidence(across, d, interpolated).add(grain.mul(0.047)).toVar();
    const grazing = abs(facing).toVar();
    const height = h.add(grain.mul(0.07)).toVar();
    const depthTint = smoothstep(0, 0.61, d.add(height.mul(0.56)).add(grain.mul(0.09)));
    const trough = mix(vec3(0.022, 0.322, 0.557), vec3(0.004, 0.095, 0.238), u.dark);
    const body = mix(
      trough,
      mix(vec3(0.007, 0.595, 0.622), vec3(0.007, 0.205, 0.336), u.dark),
      depthTint,
    ).toVar();
    body.mulAssign(facing.mul(-0.3).add(1.075).max(0.55));
    const mirrored = sky(
      vec2(at.x.add(interpolated.y.mul(0.21).div(u.aspect)), clamp(grazing.mul(1.7), 0.018, 1)),
    ).rgb;
    const sheen = exp(grazing.mul(-6.2)).mul(0.36).add(0.065);
    const water = mix(body, mirrored, sheen).toVar();
    const ink = vec3(0.41, 0.65, 0.88).mul(mix(0.156, 0.081, u.dark));
    water.addAssign(ink.mul(smoothstep(0.315, 0.236, facing).add(grain.mul(0.57))));
    // Backlit shoulders and a thin, broken cap on the leading edge.
    const peak = smoothstep(0.054, 0.222, height).toVar();
    const clear = smoothstep(0.237, 0.351, at.y).toVar();
    const lip = grazing.sub(0.078).toVar();
    const crest = gaussian(lip.mul(13.9))
      .mul(smoothstep(-0.051, 0.105, height))
      .mul(clear);
    const through = gaussian(grazing.sub(0.19).mul(7.4)).mul(peak).toVar();
    const plankton = colony(u, pos).mul(clear).toVar();
    const foamLight = mix(vec3(-0.118, 0.246, 0.057), vec3(0, 0.524, 0.466).mul(plankton), u.dark);
    water.addAssign(foamLight.mul(through));
    const broken = smoothstep(
      0.465,
      0.798,
      stroke.add(chop.mul(0.41)).add(u.foam.sub(1).mul(0.24)),
    );
    const cap = crest
      .mul(broken)
      .mul(min(u.foam, 1).mul(smoothstep(0.038, 0.157, d)))
      .toVar();
    water.assign(mix(water, mix(vec3(1, 1.07, 1.11), vec3(0.47, 0.706, 0.961), u.dark), cap));
    water.addAssign(planktonLight(u, { through, plankton, noisePos, across, d }));
    If(d.lessThan(0.124), () => {
      const horizon = capillaries(u, across, d, trough);
      water.assign(mix(horizon, water, smoothstep(0.014, 0.124, d)));
    });
    water.addAssign(
      reflection(u, { dx, d, across, grain, slope: interpolated.y, facing }).mul(clear),
    );
    If(u.agitation.greaterThan(0.001), () => {
      const wake = trail(vec2(at.x, depth.div(WAKE_DEPTH).oneMinus())).rgb.toVar();
      water.addAssign(
        sprayLight(u, wake, {
          texture: stroke.mul(0.32).add(chop.mul(0.33)),
          pos: noisePos,
          body,
          stretch: grazing.mul(FOCAL).div(max(0.017, depth)),
        })
          .mul(clear)
          .mul(wakeScale(depth).sqrt())
          .mul(smoothstep(0.03, 0.096, d)),
      );
    });
    water.addAssign(
      source(u)
        .mul(exp(d.mul(-155)))
        .mul(mix(0.17, 0.083, u.dark)),
    );
    const mist = dissolve(at, across, height, grain);
    const veil = mix(mist, mist.mul(mist), u.dark);
    water.addAssign(vec3(0, 0.124, 0.122).mul(u.dark.oneMinus()).mul(mist.oneMinus()));
    return vec4(mix(grounds.ground, expose(u, at, water, grounds), veil), 1);
  })();
  const mesh = new Mesh(new PlaneGeometry(1, 1, 324, 212), material);
  mesh.frustumCulled = false;
  return mesh;
}
