/**
 * The open sky every wide picture of the family stands under: the day's
 * colours from overhead to the horizon, the sun or the moon, stars, high ice
 * cloud, and cumulus lit as a cel painter lights it, in three tones with a
 * silver edge where the light is behind. Asked for a direction and an hour,
 * so one picture can look at several hours at once.
 */
import type { WebGPURenderer } from "three/webgpu";
import {
  Fn,
  If,
  cameraProjectionMatrixInverse,
  cameraWorldMatrix,
  clamp,
  exp,
  float,
  floor,
  fract,
  length,
  max,
  mix,
  positionGeometry,
  pow,
  smoothstep,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import type { TslNode } from "@kb/scene-gpu";
import { gnoise, hash, hash2 } from "../gpu/noise";
import type { Variation } from "../scene/seed";
import { SEA, type Cloud } from "./billows";
import { cloudscape, inStrip, lightOn, veils } from "./cloudscape";
import { dayStrip, type Day, type SunPath } from "./day";
import { HANDS, type Hand, type Medium } from "./hand";
import { lightAt, spent } from "./painter";

type F = TslNode<"float">;
type V2 = TslNode<"vec2">;
type V3 = TslNode<"vec3">;

/** How far the clouds go round the sky in an hour (radians). */
const DRIFT = 0.014;

/** Two depths of stars: many faint ones, and a few that are large. */
function starlight(at: V2, { star: drawn }: Hand, pixel: F, aside: F): V3 {
  // As far to the side as the picture plane draws the sky out, a star is narrower: it is round on the plane.
  const plane = vec2(float(1).div(aside.mul(aside)), float(1).div(aside)).toVar();
  const field = (cells: number, offset: number, rare: number, reach: number) => {
    const grid = at.mul(cells).add(offset).toVar();
    const cell = floor(grid).toVar();
    const draw = hash(cell).toVar();
    // As far in from its cell's side as it may reach.
    const centre = hash2(cell.add(7))
      .sub(0.5)
      .mul(1 - 2 * reach)
      .add(0.5);
    const off = fract(grid).sub(centre).mul(plane).toVar();
    const far = length(off).toVar();
    const tint = mix(vec3(0.7, 0.8, 1), vec3(1, 0.84, 0.68), fract(draw.mul(19)));
    return { draw, off, far, tint, on: smoothstep(rare, rare + 0.001, draw) };
  };
  const faint = field(190, 0, 0.42, 0.15);
  const great = drawn === "points" ? field(17, 31, 0.62, 0.45) : field(34, 31, 0.7, 0.15);
  const size = pow(fract(great.draw.mul(71)), 6).toVar();
  /** No star is smaller than a pixel, or it would come and go as the sky turns; what it gains in size it loses in light. */
  const dot = (radius: F, cells: number) => radius.max(pixel.mul(cells * 0.8));
  const speck = dot(float(0.19), 190).toVar();
  const dust = smoothstep(speck, speck.mul(0.15), faint.far)
    .mul(float(0.19).div(speck))
    .mul(
      pow(fract(faint.draw.mul(133)), 2.5)
        .mul(0.75)
        .add(0.07),
    );
  const body = dot(size.mul(0.034).add(0.022), 34).toVar();
  const heart =
    drawn === "points"
      ? smoothstep(0.96, 1.04, fourPoints(great.off.div(size.mul(0.34).add(0.1))))
      : smoothstep(body, 0, great.far);
  const star = heart
    .mul(size.mul(2).add(0.35))
    .add(size.mul(0.012).div(great.far.mul(great.far).mul(14).add(0.02)));
  return faint.tint.mul(dust.mul(faint.on)).add(great.tint.mul(star.mul(great.on)));
}

/** The cloud at a point of the sky, lit: its colour, and how much of it there is. */
function litCloud(
  day: Day,
  { turn, wash, small }: Hand,
  clouds: ReturnType<typeof cloudscape>,
  { at, hour, light }: { readonly at: V2; readonly hour: F; readonly light: V3 },
) {
  const face = clouds.face(at).toVar();
  const beside = clouds.beside(at).toVar();
  const mass = clouds.mass(at).toVar();
  const cover = face.w;
  const own = face.xy.div(cover.max(0.3)).toVar();
  const side = mass.xy.toVar();
  const along = light.xy.div(max(length(light.xy), 0.2)).toVar();
  const up = light.z.div(max(length(light.xy), 0.25)).toVar();
  // The mass is what the light is read from; its billows only break the edge of the shadow.
  const round = (flat: V2) => vec3(flat, max(0.03, float(1).sub(flat.dot(flat))).sqrt()).dot(light);
  const whole = round(side.mul(0.95)).toVar();
  const billow = round(own).toVar();
  // Billow shades billow: what stands beside it toward the light, against how high the light comes.
  const aside = mix(beside.x, beside.y, smoothstep(-0.15, 0.15, along.x)).mul(along.x.mul(along.x));
  const over = beside.z.mul(max(0, along.y).pow(2));
  const hidden = smoothstep(0.05, 0.85, aside.add(over).sub(up.mul(0.8))).toVar();
  const tone = whole
    .mul(0.56 + (1 - small) * 0.42)
    .add(billow.mul(0.5 * small))
    .sub(beside.w.mul(0.2 * small))
    .sub(hidden.mul(0.5 * small))
    .toVar();
  const lit = day.at("lit", hour).toVar();
  const body = day.at("body", hour).toVar();
  const shade = day.at("shade", hour).toVar();
  // Three tones, each a slow wash of its own: the shade lifts toward the sky it faces, the light falls off along the mass.
  const dark = mix(shade, body, turn(-0.5, 0.25, whole.add(own.y.mul(0.2))).mul(0.36));
  const half = mix(shade, body, 0.78);
  const bright = mix(
    mix(body, lit, 0.62),
    lit.mul(1.06),
    turn(0.1, 0.8, whole.mul(0.72).add(billow.mul(0.3)).sub(hidden.mul(0.45))),
  );
  const painted = mix(dark, half, turn(-0.03, 0.05, tone)).toVar();
  painted.assign(mix(painted, bright, turn(0.17, 0.27, tone)));
  // With the light behind it a cloud is dark in the middle and burns along its thin edge.
  const back = clamp(light.z.mul(-0.9).add(0.35), 0, 1).toVar();
  const toward = clamp(side.dot(along).mul(1.3).add(0.45), 0, 1).toVar();
  painted.assign(mix(painted, body, back.mul(toward).mul(0.45)));
  const thin = clamp(mass.w.mul(1.25).sub(0.18), 0, 1).oneMinus();
  painted.addAssign(day.at("edge", hour).mul(pow(thin, 1.6)).mul(toward).mul(back).mul(0.8));
  // And along its very outline a line nearly white.
  const edge = mix(day.at("edge", hour), vec3(1, 1, 1), 0.35)
    .mul(1.04)
    .toVar();
  const broken = smoothstep(0.3, 0.62, gnoise(at.mul(90)));
  const line = smoothstep(0.98, 0.72, cover)
    .mul(toward)
    .mul(toward)
    .mul(back)
    .mul(broken.mul(0.6).add(0.25));
  // Inside it every billow has its own, softer: the light comes over each.
  const crest = turn(0.55, 0.95, own.dot(along)).mul(back).mul(toward).mul(0.5);
  painted.assign(mix(painted, edge, spent(max(line, crest.mul(hidden.oneMinus())), back)));
  return { painted, cover: turn(0.24, 0.7, cover), haze: wash(face.z.div(cover.max(0.3)), 6) };
}

/** Which way a pixel of whatever camera draws it looks (unit). */
export function lookOf(): V3 {
  // The quad's corners, unprojected: across it they blend straight, as the picture plane does.
  const ahead = cameraProjectionMatrixInverse.mul(vec4(positionGeometry.xy, 0.5, 1)).xyz;
  return varying(cameraWorldMatrix.mul(vec4(ahead, 0)).xyz).normalize();
}

export interface OpenSkyOptions {
  readonly path: SunPath;
  readonly clouds: readonly Cloud[];
  /** The clouds below the horizon (`cloudSea`), for a picture that stands over them. */
  readonly sea?: readonly Cloud[];
  readonly vary: Variation;
  /** How it is drawn. */
  readonly medium: Medium;
}

/** A star of four points, `off` from its heart: 1 on its outline, more inside. */
const fourPoints = (off: V2): F => {
  const arms = off.abs().add(1e-5).pow(0.36);
  return float(1).div(arms.x.add(arms.y));
};

/** The sun's own light in the eye: a disc, a hot heart about it, and its rays, `off` from it across and up (radians). */
function sunStar({ turn, wash, star }: Hand, off: V2): F {
  const far = length(off).toVar();
  const disc = turn(0.0262, 0.0238, far).mul(1.4);
  const heart = float(0.0022).div(far.mul(far).add(0.0022));
  if (star === "points") {
    // Flat discs of light one on another, and a great star standing on them.
    const points = turn(0.98, 1.02, fourPoints(off.div(vec2(0.2, 0.15))));
    return wash(heart.mul(0.66).clamp(0, 1), 4).mul(0.8).max(points).add(disc);
  }
  const angle = off.y.atan(off.x).toVar();
  const ray = (count: number, sharp: number, from: number) =>
    pow(
      angle
        .mul(count / 2)
        .add(from)
        .cos()
        .abs(),
      sharp,
    );
  const long = ray(6, 60, 0.4)
    .add(ray(10, 34, 1.3).mul(0.55))
    .add(ray(26, 9, 0.7).mul(0.3));
  const reach = float(0.05)
    .div(far.add(0.05))
    .mul(smoothstep(0.62, 0.05, far));
  return heart.mul(0.75).add(long.mul(reach).mul(0.5)).clamp(0, 1).add(disc);
}

/** The moon over a sky, `way` off from the eye: full, its seas in two tones, and its light about it. */
function moonOver(
  sky: V3,
  day: Day,
  { turn }: Hand,
  { way, hour, night }: { readonly way: V3; readonly hour: F; readonly night: F },
): V3 {
  const moon = day.at("moon", hour).toVar();
  const off = way.sub(moon).toVar();
  const across = vec2(off.dot(vec3(moon.z.negate(), 0, moon.x).normalize()), off.y).div(0.021);
  const disc = smoothstep(0.0215, 0.0205, length(off)).mul(night).toVar();
  const ball = vec3(across, max(0, float(1).sub(across.dot(across))).sqrt());
  // A little darker round its limb.
  const face = smoothstep(0, 0.5, ball.z).mul(0.16).add(0.84);
  const seas = turn(0.4, 0.62, gnoise(across.mul(1.7).add(5)))
    .mul(-0.2)
    .add(1);
  const about = max(way.dot(moon), 0).toVar();
  return mix(sky, sky.mul(0.8).add(vec3(1.15, 1.12, 0.98).mul(seas).mul(face)), disc).add(
    vec3(0.5, 0.6, 1)
      .mul(night)
      .mul(pow(about, 900).mul(0.3).add(pow(about, 60).mul(0.08))),
  );
}

/** The sea of cloud over what is under the horizon: crests in the light, and the mist that lies level between them. */
function bankOver(
  beneath: V3,
  day: Day,
  hand: Hand,
  bank: ReturnType<typeof cloudscape>,
  {
    azimuth,
    rise,
    drift,
    hour,
    horizon,
    sunlight,
    low,
  }: {
    readonly azimuth: F;
    readonly rise: F;
    readonly drift: F;
    readonly hour: F;
    readonly horizon: V3;
    readonly sunlight: V3;
    /** How much of a low sun's glow lies along the crests toward it. */
    readonly low: F;
  },
): V3 {
  const { painted, haze, cover } = litCloud(day, hand, bank, {
    // Nearer than the sky's own clouds, and drifting past them.
    at: inStrip(azimuth.sub(drift.mul(1.6)), rise, SEA.from).toVar(),
    hour,
    light: lightOn(day.key(hour).xyz, azimuth, float(0)).toVar(),
  });
  const lit = mix(painted, sunlight, low).toVar();
  const air = clamp(haze.mul(0.95).add(exp(rise.abs().mul(-20)).mul(0.3)), 0, 0.94);
  // The horizon's colour, deeper the steeper one looks down.
  const mist = mix(horizon, day.at("body", hour), smoothstep(0.02, -0.4, rise).mul(0.75)).toVar();
  const under = smoothstep(SEA.over + 0.06, SEA.over + 0.03, rise);
  return mix(
    mix(beneath, mist, smoothstep(0.004, -0.02, rise)),
    mix(lit, mist, air),
    cover.mul(under),
  );
}

/** A sky with these clouds and this sun, drawn into its strips once. */
export function openSky(
  renderer: WebGPURenderer,
  { path, clouds, sea, vary, medium }: OpenSkyOptions,
) {
  const hand: Hand = HANDS[medium];
  const day = dayStrip(path, hand.mixed);
  const ratio = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  const { turn, wash } = hand;
  const heaped = cloudscape(renderer, clouds, vary.stream("billows"), { ratio });
  const below = sea && cloudscape(renderer, sea, vary.stream("sea"), { strip: SEA, ratio });
  const high = veils(renderer, vary.range("ice", 0, 40));

  /** The sky toward `way` (a unit direction) at `hour`, in display values; `pixel` the angle one of the frame's spans, `stars` how much of them shows. */
  const toward = (way: V3, hour: F, pixel: F, stars: F = float(1)): V3 =>
    Fn(() => {
      // Overhead to horizon the colours are laid closer together the lower they are.
      const height = wash(max(way.y, 0).div(0.56).sqrt(), 9).toVar();
      const up = height.mul(height).mul(0.56).toVar();
      const azimuth = way.x.atan(way.z.negate()).toVar();
      const rise = way.y.div(length(way.xz)).toVar();
      const horizon = day.at("horizon", hour).toVar();
      const middle = day.at("middle", hour).toVar();
      const sunlight = day.at("sunlight", hour).toVar();
      const key = day.key(hour).toVar();
      const night = key.w;
      const sun = day.at("sun", hour).toVar();
      const sky = mix(horizon, middle, smoothstep(0, 0.17, up)).toVar();
      sky.assign(mix(sky, day.at("zenith", hour), smoothstep(0.08, 0.5, up)));
      const near = max(way.dot(sun), 0).toVar();
      const low = smoothstep(0, 0.5, sun.y).mul(-0.55).add(1);
      const shining = night.oneMinus().toVar();
      // Washed, it fills the sky; in steps it is a few discs close about the sun, or they would cross the sky's own.
      const spread =
        hand.star === "points"
          ? pow(near, 30).mul(0.5).add(pow(near, 160).mul(0.5))
          : pow(near, 7).mul(0.44).add(pow(near, 70).mul(0.56));
      const glow = wash(spread, 5).mul(low.mul(0.9));
      sky.assign(mix(sky, sunlight.mul(1.06), spent(glow.mul(shining.mul(0.9).add(0.1)), low)));
      const drift = hour.mul(DRIFT);
      const thin = high.picture(inStrip(azimuth.sub(drift.mul(1.7)), rise)).toVar();
      If(night.greaterThan(0.01), () => {
        sky.addAssign(
          starlight(vec2(azimuth, rise), hand, pixel, max(way.z.negate().div(length(way.xz)), 0.2))
            .mul(stars)
            .mul(night)
            .mul(smoothstep(0.02, 0.2, way.y)),
        );
        const band = exp(rise.sub(0.32).sub(azimuth.add(0.1).mul(0.42)).mul(3.4).pow(2).negate());
        // The galaxy: cloud in a wash, and in flat tones a few long ribbons lying the way it does.
        const ribbon = gnoise(vec2(azimuth.mul(1.2).add(rise.mul(0.5)), rise.mul(2.6).add(3)));
        const light =
          hand.star === "points"
            ? wash(band.mul(ribbon.mul(0.7).add(0.5)).clamp(0, 1), 4).mul(0.62)
            : band.mul(thin.y);
        sky.addAssign(vec3(0.24, 0.24, 0.46).mul(light).mul(night));
      });
      sky.assign(
        mix(
          sky,
          mix(day.at("lit", hour), horizon, 0.25).mul(1.05),
          turn(0.1, 0.9, thin.x).mul(0.62).mul(night.mul(-0.55).add(1)),
        ),
      );
      const aside = azimuth.sub(sun.x.atan(sun.z.negate()));
      const star = sunStar(hand, vec2(aside, rise.sub(sun.y.div(length(sun.xz)))))
        .mul(smoothstep(0.2, 0, night))
        .toVar();
      If(night.greaterThan(0.05), () => {
        sky.assign(moonOver(sky, day, hand, { way, hour, night }));
      });
      const light = lightOn(key.xyz, azimuth, rise).toVar();
      const cloud = litCloud(day, hand, heaped, {
        at: inStrip(azimuth.sub(drift), rise),
        hour,
        light,
      });
      // A cloud's foot melts into the air along the horizon, as bright there as the sky behind it.
      const air = cloud.haze.add(exp(rise.mul(-13)).mul(0.62));
      const shown = mix(cloud.painted, sky, clamp(air, 0, 0.96));
      const covered = cloud.cover
        .mul(night.mul(-0.03).add(1))
        .mul(smoothstep(-0.004, 0, rise))
        .toVar();
      // The sun burns through the thin of a cloud, and its rays lie over it.
      const burning = mix(sunlight, vec3(1, 1, 1), star.clamp(0, 1)).mul(star.mul(0.4).add(1));
      const over = mix(
        mix(sky, shown, covered),
        burning,
        star.mul(covered.mul(-0.55).add(1)).clamp(0, 1),
      ).toVar();
      if (below) {
        If(rise.lessThan(SEA.over + 0.07), () => {
          const crests = glow.mul(0.4).mul(shining);
          const at = { azimuth, rise, drift };
          over.assign(
            bankOver(over, day, hand, below, { ...at, hour, horizon, sunlight, low: crests }),
          );
        });
      }
      return over;
    })();

  return {
    day,
    /** The light at `hour`, and the hand it is painted by. */
    light: (hour: F) => lightAt(day, hand, hour),
    toward,
    dispose: () => {
      day.dispose();
      heaped.dispose();
      below?.dispose();
      high.dispose();
    },
  };
}
export type OpenSky = ReturnType<typeof openSky>;
