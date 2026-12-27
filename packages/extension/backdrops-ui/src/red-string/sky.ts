import { Fn, float, mix, screenUV, smoothstep, texture, uv, vec2, vec3, vec4 } from "three/tsl";
import type { Texture } from "three/webgpu";
import { offscreenPass, type SceneStage, type PictureSampler, type TslNode } from "@kb/scene-gpu";
import { fbm4, hash2 } from "../gpu/noise";
import { locus, type Light, waterNoise } from "./dye";
import { SHORE, TOUCH, TOUCH_DEPTH, DEPTH_RATE, HORIZON_DEPTH } from "./loom";

type V = TslNode<"vec2">;
type F = TslNode<"float">;
type RGB = TslNode<"vec3">;

/** Broad clouds, fine clumps of galactic dust and the silhouette of the
 * weather live in a low-resolution field. The page holds these still. */
export function atmosphere(stage: SceneStage, u: Light) {
  return offscreenPass(
    stage.renderer,
    () =>
      Fn(() => {
        const st = vec2(uv().x, uv().y.oneMinus());
        const frame = st.sub(vec2(0.5, 0)).mul(u.size);
        const p = frame.sub(vec2(u.hook.x, 0));
        const q = p.add(vec2(u.seed.mul(22), 0));
        const billow = fbm4(q.mul(vec2(0.007, 0.014))).sub(0.47);
        const clump = fbm4(q.mul(0.059).add(billow.mul(3))).sub(0.45);
        const axis = p.x.div(u.spread.max(0.58)).mul(0.78).add(p.y).sub(123).add(billow.mul(66));
        const core = axis.abs().mul(-0.051).exp().add(axis.abs().mul(-0.013).exp().mul(0.21));
        const galaxy = core
          .mul(clump.mul(3.6).add(billow).add(1).max(0.04))
          .mul(smoothstep(214, 75, p.y))
          .mul(smoothstep(260, 96, p.x));
        const wash = fbm4(q.mul(vec2(0.013, 0.042)).add(billow.mul(2))).sub(0.47);
        const side = st.x.min(st.x.oneMinus());
        const field = billow.mul(1.9).add(wash).add(clump.mul(0.39));
        // In portrait there is less lateral distance for a natural falloff.
        // Let wisps reach the edge and leave open pockets between them.
        const narrow = smoothstep(725, 382, u.size.x);
        const arm = field.mul(narrow.mul(0.81).add(1)).add(1.24).max(0.48);
        const across = smoothstep(0.003, 0.25, side.mul(arm).add(wash.mul(narrow).mul(0.25)));
        const top = smoothstep(
          0.006,
          0.358,
          st.y.mul(field.add(1.12).max(0.55)).add(billow.mul(0.22)),
        );
        const foot = smoothstep(0, 0.237, st.y.oneMinus().mul(wash.mul(2).add(0.97).max(0.48)));
        return vec4(billow, galaxy, wash, across.mul(top).mul(foot));
      })(),
    { history: false },
  );
}

// Blend the field into the actual page ground. On a light page the high
// end of the shoulder needs a longer run between paper and full colour.
function dissolveField(u: Light, ground: RGB, sky: RGB, reach: F) {
  const visible = mix(reach.oneMinus().pow(2).oneMinus(), reach.mul(reach), u.dark);
  return mix(ground, sky, visible);
}

/** Five matte-painted layers in one 2172 × 1792 atlas. Offsets are
 * source-row origins. Each overpaint continues behind the next silhouette.
 * The plates extend into the wings with the same overlap at every depth. */
function horizon(q: V, painting: Texture | undefined, camera: F) {
  if (!painting)
    return vec3(0.019, 0.037, 0.138).add(
      vec3(0.87, 0.29, 0.12).mul(q.y.sub(0.67).abs().mul(-9).exp()),
    );
  const y = q.y.mul(724 * 1.115);
  function layer(distance: number, offset: number, low: number, high: number) {
    const x = q.x.sub(camera.mul(distance));
    const row = y.clamp(low, high).add(offset).div(1792);
    const far = smoothstep(315, 478, x.abs());
    const flank = x.abs().sub(304).mul(0.00076);
    const lateral = mix(flank, float(1.58).sub(flank), smoothstep(0.68, 0.91, flank));
    const center = texture(painting, vec2(x.div(980).add(0.5), row)).level(float(1.57));
    const side = texture(painting, vec2(lateral, row)).level(float(2.06));
    return mix(center, side, far);
  }
  const sky = layer(0.045, 0, 0, 624);
  const clouds = layer(0.172, 640, 12, 502);
  const hills = layer(0.27, 688, 476, 692);
  const ridge = layer(0.55, 928, 476, 692);
  const town = layer(0.84, 1080, 560, 706);
  const high = mix(sky.rgb, clouds.rgb, clouds.a);
  const range = mix(high, hills.rgb, hills.a);
  const valley = mix(range, ridge.rgb, ridge.a);
  return mix(valley, town.rgb, town.a.mul(smoothstep(710, 690, y)));
}

export function evening(
  u: Light,
  cloud: PictureSampler,
  ground: RGB,
  painting: Texture | undefined,
) {
  return Fn(() => {
    const air = cloud(vec2(screenUV.x, screenUV.y.oneMinus()));
    const q = vec2(screenUV.x.sub(0.5).mul(u.size.x).add(u.seed.sub(10).mul(3.8)), screenUV.y);
    const layers = horizon(q, painting, u.camera);
    const cirrus = cloud(
      vec2(screenUV.x.sub(u.camera.mul(0.145).div(u.size.x)), screenUV.y.oneMinus()),
    );
    const haze = smoothstep(0.024, 0.23, cirrus.z)
      .mul(smoothstep(0.63, 0.45, q.y))
      .mul(smoothstep(0.08, 0.48, q.y));
    const view = layers.add(vec3(0.063, 0.019, 0.025).mul(haze));
    const warmth = smoothstep(0.28, 0.74, q.y);
    const rose = mix(vec3(0.4, 0.55, 0.89), vec3(0.99, 0.64, 0.6), warmth);
    const day = view.mul(vec3(0.82, 0.63, 0.61)).add(rose.mul(0.51));
    const light = day.add(vec3(0.098, 0.155, 0.26).mul(smoothstep(0.73, 0.92, q.y)));
    const dusk = view.mul(vec3(0.92, 0.84, 0.87)).add(vec3(0.004, 0.002, 0.004));
    const sky = mix(light, dusk, u.dark);
    const vapour = air.z.add(air.x).add(view.r.mul(0.66)).mul(0.74);
    const reach = air.w.add(air.w.mul(air.w.oneMinus()).mul(vapour)).clamp();
    // A little atmospheric scattering survives in the gaps high in the bank.
    const twilight = smoothstep(0, 0.21, q.y)
      .mul(smoothstep(0.58, 0.18, q.y))
      .mul(smoothstep(0, 0.18, screenUV.x.min(screenUV.x.oneMinus())))
      .mul(air.x.mul(0.65).add(0.88))
      .mul(u.dark);
    return dissolveField(u, ground, sky, reach).add(
      vec3(0.013, 0.019, 0.051).mul(twilight).mul(reach.oneMinus()),
    );
  })();
}

/** Position, magnitude and colour have independent draws. Rotate the
 * smaller populations against each other to break up any cell structure. */
function stars(p: V, cell: number, cut: number, size: number) {
  const tiles = p.div(cell);
  const dice = hash2(tiles.floor());
  const light = hash2(tiles.floor().add(vec2(9.72, 49.21)));
  const point = tiles.fract().sub(dice.mul(0.83).add(0.085)).mul(cell);
  const d = point.length().div(light.y.mul(0.85).add(0.55).mul(size));
  const magnitude = smoothstep(cut, 1, light.x).pow(3);
  const shine = d.mul(d).mul(-3.3).exp().add(d.mul(-1.86).exp().mul(0.12));
  return mix(vec3(0.29, 0.54, 1.33), vec3(1.36, 1.21, 1.07), dice.x.mul(light.y))
    .mul(shine)
    .mul(magnitude);
}

function starlight(p: V, galaxy: F, near: V) {
  const q = vec2(p.x.mul(0.8).add(p.y.mul(0.6)), p.y.mul(0.8).sub(p.x.mul(0.6)));
  const fine = stars(q, 3.2, 0.29, 0.65).mul(galaxy.mul(1.66).add(0.023));
  const bright = stars(near, 14, 0.53, 1.04).mul(galaxy.mul(2.5).add(0.74));
  const cluster = stars(p, 1.66, 0.21, 0.42).mul(galaxy.mul(0.73));
  return bright
    .add(fine)
    .add(cluster)
    .add(vec3(0.013, 0.025, 0.061).mul(galaxy));
}

function spark(u: Light, x: F, h: F, crest: F) {
  const glow = mix(vec3(2.61, 0.44, 0.16), vec3(1.3, 0.19, 0.041), u.dark);
  const arrival = smoothstep(0, 0.28, u.pulse.sub(1.04).abs()).oneMinus();
  const intensity = u.time.mul(1.62).sin().mul(0.055).add(1).add(u.warmth.mul(arrival).mul(2.5));
  const radius = vec2(x, h).length();
  const aura = radius.mul(-0.086).exp().mul(0.11).add(radius.mul(-0.31).exp());
  const flash = x.abs().mul(-0.046).sub(h.abs().mul(1.86)).exp().mul(1.7);
  const trail = x
    .abs()
    .mul(-0.018)
    .sub(h.abs().mul(0.09))
    .exp()
    .mul(crest)
    .mul(u.water)
    .mul(smoothstep(0, 3, h));
  return glow
    .mul(aura.add(flash).add(trail.mul(0.19)))
    .mul(intensity)
    .add(vec3(3.4, 2.3, 0.84).mul(radius.mul(-0.44).exp()));
}

export function night(u: Light, cloud: PictureSampler, ground: RGB) {
  return Fn(() => {
    const p = locus(u);
    const travel = u.camera.mul(u.spread);
    const x = p.x.sub(travel.mul(TOUCH_DEPTH));
    const h = p.y.sub(SHORE);
    const contact = p.y.sub(TOUCH);
    const starTravel = travel.mul(0.019);
    const q = p.add(vec2(u.seed.mul(22).sub(starTravel), 0));
    const air = cloud(vec2(screenUV.x.sub(travel.mul(0.11).div(u.size.x)), screenUV.y.oneMinus()));
    const band = cloud(vec2(screenUV.x.sub(starTravel.div(u.size.x)), screenUV.y.oneMinus())).y;
    const gems = starlight(q, band.mul(0.86), q.sub(vec2(travel.mul(0.043), 0)))
      .mul(smoothstep(-435, 0, x).mul(0.86).add(0.15))
      .mul(u.stars);
    const depth = smoothstep(-240, 16, h).pow(3);
    const navy = vec3(0.0028, 0.0051, 0.016)
      .add(vec3(0.011, 0.017, 0.039).mul(depth))
      .mul(air.x.mul(0.4).add(1));
    // Only the diffuse band is visible at dawn.
    const dawn = mix(vec3(0.452, 0.592, 0.89), vec3(1.05, 0.78, 0.64), depth)
      .add(air.z.mul(0.16))
      .add(vec3(0.025, 0.019, 0.017).mul(band).mul(u.stars));
    const sky = mix(dawn, navy, u.dark);
    const waterTravel = travel.mul(h.max(0).mul(DEPTH_RATE).add(HORIZON_DEPTH));
    const lake = waterNoise(p.x.sub(waterTravel), h.max(0), u.time);
    const crest = smoothstep(0.53, 0.77, lake);
    const calm = mix(
      vec3(0.002, 0.004, 0.012),
      vec3(0.017, 0.022, 0.046),
      lake.mul(0.34).add(h.max(0).mul(-0.078).exp().mul(0.58)),
    );
    const water = mix(
      vec3(0.4, 0.49, 0.69)
        .add(lake.mul(0.44))
        .add(vec3(0.25, 0.15, 0.06).mul(h.max(0).mul(-0.054).exp())),
      calm,
      u.dark,
    );
    const shore = smoothstep(-1, 1, h);
    const field = mix(sky, water, shore);
    // Mirror the gathered strands. Lateral displacement broadens toward
    // the viewer and each wave crest catches only part of the image.
    const reach = x.negate().div(u.spread);
    const squared = reach.mul(reach);
    const returning = smoothstep(16, -16, reach);
    const depthOfArc = squared.mul(
      mix(float(0.00102), squared.mul(0.000000125).add(0.00044), returning),
    );
    const warp = lake.sub(0.5).mul(h.max(0).mul(0.4).add(5));
    const trace = contact.add(warp).sub(depthOfArc);
    const arc = trace
      .abs()
      .mul(-0.52)
      .exp()
      .add(trace.sub(depthOfArc.mul(0.36)).abs().mul(-0.64).exp().mul(0.6))
      .mul(smoothstep(0, 5, contact))
      .mul(smoothstep(0, 30, reach.abs()))
      .mul(returning.mul(-0.45).add(1))
      .mul(smoothstep(0.43, 0.67, lake))
      .mul(u.water);
    const surface = air.w.add(air.w.mul(air.w.oneMinus()).mul(lake.sub(0.5)).mul(2.9)).clamp();
    const veil = mix(air.w, surface, shore);
    const skyPoints = gems
      .mul(mix(float(1), crest.mul(0.45), shore))
      .mul(u.dark)
      .mul(smoothstep(0.006, 0.38, veil));
    return mix(
      dissolveField(u, ground, field, veil),
      vec3(0.53, 0.029, 0.059),
      arc.mul(0.36).mul(veil),
    )
      .add(skyPoints)
      .add(spark(u, x, contact, crest));
  })();
}
