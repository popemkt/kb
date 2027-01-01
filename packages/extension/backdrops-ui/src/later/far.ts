/**
 * What stands behind everything: the open sky at whatever hour each part of
 * it is seen at, and along the water a far shore, ridge behind ridge, each
 * paler than the one before, with a town's lights along its foot at night.
 */
import type { Mesh } from "three/webgpu";
import {
  Discard,
  Fn,
  If,
  cameraPosition,
  cameraProjectionMatrixInverse,
  cameraWorldMatrix,
  floor,
  fract,
  length,
  max,
  mix,
  positionGeometry,
  sin,
  smoothstep,
  step,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { screenFill } from "@kb/scene-gpu";
import { gnoise, hash } from "../gpu/noise";
import type { OpenSky } from "../open-sky/open-sky";
import { hourAt, type F, type Later, type V3, type Show } from "./air";

/** Which way a pixel of whatever camera draws it looks (unit). */
function lookOf(): V3 {
  // The quad's corners, unprojected: across it they blend straight, as the picture plane does.
  const ahead = cameraProjectionMatrixInverse.mul(vec4(positionGeometry.xy, 0.5, 1)).xyz;
  return varying(cameraWorldMatrix.mul(vec4(ahead, 0)).xyz).normalize();
}

/** The ridges, farthest first: how far off each one's shape is drawn from, how high it stands, and how much of the air is before it. */
const RIDGES = [
  { from: 31, fine: 2.1, high: 0.05, air: 0.8 },
  { from: 12, fine: 3.4, high: 0.038, air: 0.6 },
  { from: 3, fine: 5.2, high: 0.024, air: 0.38 },
] as const;

function shore(beneath: V3, way: V3, { day }: OpenSky, hour: F, u: Later): V3 {
  const azimuth = way.x.atan(way.z.negate()).toVar();
  const rise = way.y.div(length(way.xz)).toVar();
  const shown = beneath.toVar();
  If(rise.lessThan(0.06), () => {
    const night = day.key(hour).w.toVar();
    const horizon = day.at("horizon", hour).toVar();
    const ground = mix(day.at("shade", hour), day.at("zenith", hour), 0.5).toVar();
    for (const { from, fine, high, air } of RIDGES) {
      const along = azimuth.mul(fine).add(from).toVar();
      const shape = gnoise(vec2(along, from))
        .mul(0.7)
        .add(gnoise(vec2(along.mul(2.7), from + 4)).mul(0.24))
        .add(gnoise(vec2(along.mul(8), from + 9)).mul(0.06));
      const top = max(shape.sub(0.4), 0)
        .mul(sin(azimuth.mul(1.7).add(from)).mul(0.35).add(0.9))
        .mul(high * 2.4)
        .toVar();
      const on = smoothstep(u.pixel, u.pixel.negate(), rise.sub(top))
        .mul(smoothstep(0.0004, 0.0016, top))
        .toVar();
      // Its foot stands in mist, its crest keeps the sky's blue.
      const colour = mix(
        ground,
        horizon,
        smoothstep(top, 0, rise).mul(0.3).add(air).min(1),
      ).toVar();
      const cell = vec2(azimuth.div(0.0026), rise.div(0.0026)).toVar();
      const draw = hash(floor(cell).add(from)).toVar();
      const spot = smoothstep(0.42, 0.1, length(fract(cell).sub(0.5)));
      const lit = step(0.8, draw)
        .mul(smoothstep(top.mul(0.5), 0, rise))
        .mul(spot)
        .mul(1 - air * 0.6);
      colour.addAssign(
        mix(vec3(1, 0.68, 0.34), vec3(0.8, 0.9, 1), step(0.97, draw))
          .mul(lit)
          .mul(night)
          .mul(0.95),
      );
      shown.assign(mix(shown, colour, on));
    }
  });
  return shown;
}

export function far(u: Later, sky: OpenSky, show: Show): Mesh {
  const way = lookOf();
  return screenFill(
    Fn(() => {
      const look = way.normalize().toVar();
      // The water is drawn after this, and covers all below.
      Discard(look.y.lessThan(-0.002));
      const hour = hourAt(u, vec3(cameraPosition).add(look.mul(2e4))).toVar();
      const shown = shore(sky.toward(look, hour, u.pixel), look, sky, hour, u);
      return show(shown).rgb;
    })(),
  );
}
