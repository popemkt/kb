import { screenFill, shoulder, type SceneStage, type TslNode } from "@kb/scene-gpu";
import { Mesh, MeshBasicNodeMaterial, PlaneGeometry, Vector2, type Texture } from "three/webgpu";
import {
  Fn,
  If,
  dFdx,
  dFdy,
  dot,
  exp,
  float,
  length,
  mix,
  positionLocal,
  positionWorld,
  screenUV,
  sin,
  smoothstep,
  texture,
  uniform,
  vec2,
  vec3,
} from "three/tsl";
import { gnoise } from "../gpu/noise";

/** The mirror only needs the part of the reflected frustum below the sill. */
export const MIRROR_WIDTH = 0.622;
export const MIRROR_HEIGHT = 0.29;
export const MIRROR_LEFT = 0.234;
export const VALLEY_WIDTH = 3.08;
export const VALLEY_SHIFT = 0.365;
export const PIER_OFFSET = 0.477;

export function daylight() {
  return {
    aspect: uniform(1),
    foot: uniform(new Vector2()),
    flowers: uniform(0),
    weather: uniform(0),
    horizon: uniform(new Vector2()),
    eye: uniform(new Vector2()),
    wind: uniform(1),
    breeze: uniform(0),
    time: uniform(0),
    dark: uniform(0),
    sun: uniform(1),
    open: uniform(0),
    hint: uniform(0),
    water: uniform(1),
    spill: uniform(1),
    wave: uniform(0),
    scale: uniform(1),
    hinge: uniform(new Vector2()),
    toe: uniform(new Vector2()),
  };
}
export type Light = ReturnType<typeof daylight>;
type V2 = TslNode<"vec2">;
type V3 = TslNode<"vec3">;

interface Valley {
  readonly meadow: Texture;
  readonly hills: Texture;
  readonly clouds: Texture;
  readonly sky: Texture;
}

// Four rigid planes, in the registration of the original painting. The
// valley continues under the arches, the cloud bank under the ridgeline.
// The cropped textures omit fully obscured rows of the 724-row original.
function layers(art: Valley, at: V2, step: V2, dx: V2, dy: V2) {
  const pick = (map: Texture, depth: number, top: number, rows: number) => {
    const st = at.add(step.mul(depth));
    const uv = vec2(st.x, st.y.sub(1 - (top + rows) / 724).mul(724 / rows));
    return texture(map, uv).grad(dx, dy.mul(724 / rows));
  };
  const frame = pick(art.meadow, 0.19, 0, 724);
  const view = frame.rgb.toVar();
  // On the open water the reflected clouds travel with their bank.
  // At the margins the painted reflections share the greenhouse plane.
  const pool = smoothstep(0.23, 0.3, at.y)
    .oneMinus()
    .mul(smoothstep(0.135, 0.206, at.x.sub(0.54).abs()).oneMinus());
  If(pool.greaterThan(0), () => {
    const reflected = pick(art.meadow, 0.77, 0, 724);
    view.assign(mix(view, reflected.rgb, pool));
  });
  If(frame.a.lessThan(0.999), () => {
    const ridge = pick(art.hills, 0.5, 326, 194);
    const bank = pick(art.clouds, 0.77, 0, 436);
    const blue = pick(art.sky, 1, 0, 440);
    const high = mix(blue.rgb, bank.rgb, bank.a);
    view.assign(mix(mix(high, ridge.rgb, ridge.a), frame.rgb, frame.a));
  });
  return view;
}

function field(u: Light, art: Valley) {
  const p = vec2(screenUV.x.sub(0.5).mul(u.aspect), screenUV.y);
  const q = p.sub(u.foot).div(u.scale);
  const landscape = vec2(
    q.x.add(VALLEY_SHIFT).div(VALLEY_WIDTH).add(0.5),
    q.y.add(0.757).oneMinus(),
  );
  // Beyond the two overgrown piers, look through the side bays onto
  // a second, more distant stretch of the valley. Keep its waterline level.
  const lateral = landscape.x.sub(0.5);
  const bank = lateral.abs().sub(PIER_OFFSET - 0.034);
  const distance = bank.max(0);
  const wing = smoothstep(-0.2, 0.2, lateral);
  const bay = vec2(
    mix(distance.mul(0.72).add(0.342), float(0.626).sub(distance.mul(0.668)), wing),
    landscape.y
      .sub(0.29)
      .mul(mix(0.763, 0.98, wing))
      .add(0.29),
  );
  // Explicit gradients let empty rows and off-screen outer bays skip
  // their reads. Both bays face back into the valley.
  const dx = dFdx(landscape).toVar();
  const dy = dFdy(landscape).toVar();
  const flecks = gnoise(q.mul(vec2(9, 6))).sub(0.5);
  const join = smoothstep(0.021, 0.048, bank.add(flecks.mul(0.028)));
  const vista = vec3(0).toVar();
  If(join.lessThan(1), () => {
    vista.assign(layers(art, landscape, u.horizon, dx, dy));
  });
  If(join.greaterThan(0), () => {
    const facing = vec2(mix(-0.72, -0.668, wing), mix(0.763, 0.98, wing));
    const horizon = layers(art, bay, u.horizon.mul(facing), dx.mul(facing), dy.mul(facing));
    const grade = mix(vec3(0.67, 0.81, 1), vec3(1.16, 0.958, 0.841), wing);
    vista.assign(mix(vista, horizon.mul(grade), join));
  });
  const haze = smoothstep(0.639, 0.813, landscape.x)
    .mul(smoothstep(0.907, 1.05, landscape.x).oneMinus())
    .mul(smoothstep(0.004, 0.225, q.y.negate()))
    .mul(0.29);
  const image = mix(vista, vec3(0.436, 0.702, 0.866), haze.mul(0.84));
  const grade = mix(vec3(1.02, 1, 0.98), vec3(0.72, 0.825, 1), u.dark);
  const sun = vec3(1, 0.733, 0.339).mul(u.sun);
  // Late morning sun screened by the bank of cloud. Two bands of light
  // brush the sill as the stems at the front of the pool bend in the wind.
  const ray = q.x.add(q.y.mul(0.52)).add(0.64).add(u.breeze.mul(0.005));
  const beam = exp(ray.abs().mul(-17)).add(exp(ray.sub(0.088).abs().mul(-54)));
  const high = exp(length(q.add(vec2(0.415, 0.588))).mul(-8.4));
  const summer = image
    .mul(grade)
    .mul(u.sun.mul(0.21).add(0.795))
    .add(sun.mul(high.mul(0.44).add(beam.mul(0.062))));
  return { p, q, summer, sun, distance, flecks };
}

/** Fade by the painted silhouette and the glints within it. A dark page
 * needs a longer tail in linear light to keep its edge as soft as paper. */
function wash(
  stage: SceneStage,
  u: Light,
  bed: Texture,
  { color, via }: { color: V3; via: V2 },
  { p, q, distance, flecks }: ReturnType<typeof field>,
) {
  // The stem nearest the camera is farthest from the focus plane.
  const world = color.toVar();
  const foliage = float(0).toVar();
  const stem = q.x.sub(u.flowers).abs();
  const pier = q.x
    .add(VALLEY_SHIFT)
    .abs()
    .sub(PIER_OFFSET * VALLEY_WIDTH)
    .abs();
  If(stem.lessThan(0.64).or(pier.lessThan(0.45)), () => {
    const bloom = smoothstep(0.22, 0.39, stem).oneMinus();
    const softness = mix(mix(0.00092, 0.0026, smoothstep(-1, 1, q.x)), 0.00208, bloom);
    const wet = smoothstep(0, 0.006, q.y).mul(
      smoothstep(0.23, 0.44, pier)
        .oneMinus()
        .mul(smoothstep(0.36, 0.6, q.x)),
    );
    // The plinth and leaf see the same water surface. Project the
    // disturbed ray back up into the planting pass for the stone.
    const reflected = screenUV.add(
      vec2(via.x.sub(q.x).div(u.aspect), via.y.add(q.y).negate()).mul(u.scale),
    );
    const st = mix(screenUV, reflected, wet);

    const offset = vec2(softness.div(u.aspect), softness);
    const sample = (x: number, y: number) =>
      texture(bed, st.add(offset.mul(vec2(x, y)))).level(float(0));
    const clump = sample(-1, -0.37)
      .add(sample(0.43, -1))
      .add(sample(-0.35, 1))
      .add(sample(1, 0.39))
      .mul(0.25);
    const opacity = wet.mul(-0.363).add(1);
    foliage.assign(clump.a.mul(opacity));
    world.assign(world.mul(clump.a.mul(opacity).oneMinus()).add(clump.rgb.mul(opacity)));
  });
  const luminance = dot(world, vec3(0.21, 0.72, 0.07)).clamp(0, 1);
  // Independent margins, broken by the cloud tops, hanging leaves,
  // and the troughs of the ripples. Follow the page all the way out.
  const tide = gnoise(q.mul(vec2(2.7, 3.1)))
    .sub(0.5)
    .add(flecks.mul(0.44));
  const high = smoothstep(0.17, 0.92, q.x.abs());
  const far = smoothstep(0, 0.55, distance);
  const sky = smoothstep(0.075, 0.276, world.b.sub(world.r));
  const canopy = screenUV.y
    .add(tide.mul(0.145))
    .add(luminance.mul(0.091))
    .sub(high.mul(0.063))
    .sub(far.mul(0.193))
    .sub(sky.mul(high).mul(0.057));
  const cloud = smoothstep(-0.06, high.mul(0.17).add(0.139), canopy).mul(
    smoothstep(0, 0.138, screenUV.y),
  );
  const bottom = screenUV.y.oneMinus();
  const waterline = bottom
    .add(tide.mul(0.088))
    .add(foliage.mul(0.037))
    .sub(high.mul(0.075))
    .sub(far.mul(0.081));
  const pool = smoothstep(-0.019, 0.182, waterline).mul(smoothstep(0, 0.105, bottom));
  // Give foliage, open sky, the silhouettes of the ironwork and
  // reflected light different reaches. Only their last breath meets the
  // physical margin. Avoid a single wash wrapping all four corners.
  const margin = u.aspect.mul(0.5).sub(p.x.abs());
  const width = u.aspect.mul(0.219).min(1.37);
  const shore = smoothstep(0.015, 0.144, q.y.add(0.072).abs()).oneMinus();
  const arcade = smoothstep(0.59, 1.28, q.x.add(VALLEY_SHIFT).abs());
  const reach = shore.mul(0.275).add(arcade.mul(0.112)).max(foliage.mul(0.441));
  const cut = sin(screenUV.y.mul(9).add(p.x.sign().mul(1.35))).mul(0.113);
  const along = margin.div(width).add(reach).add(cut).add(tide.mul(0.361)).add(flecks.mul(0.139));
  const haze = smoothstep(-0.038, 0.974, along).mul(
    smoothstep(0, width.mul(0.26).add(0.109), margin.mul(reach.add(1))),
  );
  // Fade at the last pair of piers even on extreme aspect ratios.
  // UVs at the last visible fragment are still inside both end bays.
  const mist = far
    .mul(0.355)
    .oneMinus()
    .mul(smoothstep(0.645, 0.876, distance.add(tide.mul(0.036))).oneMinus());
  const weight = cloud.mul(pool).mul(haze).mul(mist);
  const amount = mix(weight.mul(float(1.34).sub(weight.mul(0.34))), weight.mul(weight), u.dark);
  const cool = weight
    .oneMinus()
    .mul(u.dark)
    .mul(smoothstep(0.28, 0.65, screenUV.y).oneMinus());
  const ink = mix(vec3(1), vec3(0.028, 0.129, 0.74), cool);
  return stage.paint(mix(stage.colors.ground, shoulder(world).mul(ink), amount));
}

/** The same travelling wave shapes the mesh and its reflected rays. */
function swell(at: V2, u: Light) {
  const phase = at.x.mul(2.9).add(at.y.mul(14)).add(u.time.mul(-2.65));
  const cross = at.y.mul(29).sub(at.x.mul(7)).add(u.time.mul(1.95));
  const radius = length(at);
  const crest = sin(radius.mul(29).sub(u.time.mul(6.1)))
    .mul(exp(radius.mul(-0.93)))
    .mul(u.wave);
  return sin(phase.add(sin(cross).mul(0.46)))
    .mul(0.53)
    .add(sin(cross).mul(0.23))
    .add(crest)
    .mul(u.water);
}

function lake(
  u: Light,
  portal: Texture,
  mirror: Texture,
  { q, summer, sun }: ReturnType<typeof field>,
) {
  const at = positionWorld.xz;
  // Footprint of the moving rail on the water, in world metres.
  const along = u.toe.sub(u.hinge);
  const relative = at.sub(u.hinge);
  const projection = dot(relative, along).div(dot(along, along).max(0.001)).clamp(0, 1);
  const rail = length(relative.sub(along.mul(projection)));
  const contact = smoothstep(0.025, 0.115, rail).oneMinus();
  const surf = swell(at, u);
  const long = gnoise(at.mul(vec2(3.1, 7.3)).sub(vec2(u.time.mul(0.14), u.time.mul(0.69)))).sub(
    0.5,
  );
  const short = gnoise(q.mul(vec2(61, 268)).add(vec2(u.time.mul(-0.31), long.mul(2)))).sub(0.5);
  const wave = surf.mul(0.29).add(long.add(short.mul(0.71)).mul(u.water));
  const via = q.add(
    vec2(long.mul(0.012).mul(u.water), wave.mul(0.021))
      .mul(smoothstep(-0.012, 0.1, q.y))
      .mul(contact.oneMinus()),
  );
  const ref = texture(
    mirror,
    vec2(via.x.add(MIRROR_LEFT).div(MIRROR_WIDTH), via.y.div(MIRROR_HEIGHT).oneMinus()),
  );
  const under = smoothstep(-0.003, 0.003, q.y).mul(0.886);
  const surface = summer
    .mul(ref.a.mul(under).oneMinus())
    .add(ref.rgb.mul(under).mul(vec3(0.74, 0.84, 0.93)));
  const trace = texture(portal, vec2(q.x.mul(1.7).add(0.5), via.y.mul(2.6).add(0.235))).rgb;
  const pool = exp(q.x.mul(q.x).mul(-66)).mul(under).mul(u.spill);
  const remembered = mix(surface, trace, pool.mul(u.hint).mul(u.open.oneMinus()).mul(0.91).min(1));
  const shade = exp(q.y.abs().mul(-97)).mul(smoothstep(0.153, 0.221, q.x.abs()).oneMinus());
  const flare = exp(q.y.sub(0.005).abs().mul(-178))
    .mul(exp(q.x.abs().mul(-15)))
    .mul(smoothstep(0.085, 0.153, q.x.abs()).oneMinus());
  const wedge = smoothstep(0.01, 0.27, q.y.add(0.07));
  const beam = exp(q.x.add(q.y.mul(0.38)).abs().mul(wedge.mul(-12).add(21)).negate())
    .mul(under)
    .mul(u.open)
    .mul(u.spill)
    .mul(wave.add(0.68).max(0));
  const light = vec3(1.68, 0.59, 0.135).mul(beam.add(flare.mul(u.open.add(u.hint).add(1.05))));
  const glint = smoothstep(0.468, 0.76, wave);
  const ripple = sin(length(at).mul(22).sub(u.time.mul(2.65)))
    .mul(0.5)
    .add(0.5)
    .pow(12)
    .mul(exp(length(at).mul(-0.99)))
    .mul(u.wave)
    .mul(0.76);
  const reflection = remembered
    .mul(shade.mul(-0.72).add(1))
    .add(light)
    .add(sun.mul(glint.mul(1.32).add(ripple)))
    .add(vec3(0.034, 0.052, 0.079).mul(wave));
  const occluded = mix(
    reflection,
    vec3(0.024, 0.05, 0.069),
    contact.mul(0.93).mul(u.open.mul(7).min(1)),
  );
  return { color: mix(summer, occluded, smoothstep(-0.049, -0.004, q.y)), via };
}

export function paintLandscape(
  stage: SceneStage,
  u: Light,
  art: Valley & { portal: Texture; mirror: Texture; bed: Texture },
) {
  stage.scene.add(
    screenFill(
      Fn(() => {
        const sky = field(u, art);
        return wash(stage, u, art.bed, { color: sky.summer, via: sky.q }, sky);
      })(),
    ),
  );
  const plane = new PlaneGeometry(36, 8, 126, 68).rotateX(-Math.PI / 2).translate(0, 0, 1.7);
  const water = new MeshBasicNodeMaterial();
  water.positionNode = positionLocal.add(vec3(0, swell(positionLocal.xz, u).mul(0.004), 0));
  water.colorNode = Fn(() => {
    const sky = field(u, art);
    return wash(stage, u, art.bed, lake(u, art.portal, art.mirror, sky), sky);
  })();
  stage.scene.add(new Mesh(plane, water));
}
