/**
 * The water that lies round the line, and where it goes over its rim and falls
 * in to it from every side. It keeps the sky it faces, whichever way that is;
 * shoals show through it, surf runs along its shores, and what falls draws
 * out into threads, goes white, and is lit from within by what it falls to.
 */
import { Mesh, MeshBasicNodeMaterial } from "three/webgpu";
import {
  Discard,
  Fn,
  attribute,
  cross,
  dFdx,
  dFdy,
  exp,
  float,
  max,
  mix,
  pow,
  sin,
  smoothstep,
  texture,
  varying,
  vec2,
  vec3,
} from "three/tsl";
import type { BufferGeometry } from "three/webgpu";
import { fbm4, gnoise } from "../gpu/noise";
import type { Show } from "../open-sky/easel";
import { coated, spent } from "../open-sky/painter";
import {
  GOLD,
  lit,
  pointOf,
  seenThrough,
  type F,
  type Point,
  type Setting,
  type V2,
  type V3,
} from "./air";
import type { Ground } from "./ground";

/** How far round the sea is, in units. */
const ROUND = 56.5;
/** How long a land's map is, about, in units: for waves that are as long as they are wide. */
const LONG = 330;

/** The way out from the line at a point of the water, from how its place turns across the frame. */
function outward({ at, look }: Point): V3 {
  const flat = cross(dFdx(at), dFdy(at)).normalize().toVar();
  return flat
    .mul(smoothstep(-0.01, 0.01, look.dot(flat).negate()).mul(2).sub(1))
    .normalize()
    .toVar();
}

/** The sky in the water, and the sun on it. */
function surface(
  { shade }: Setting,
  { at, look, light }: Point,
  { base, normal, flakes }: { readonly base: V3; readonly normal: V3; readonly flakes: F },
): V3 {
  const graze = look.dot(normal).negate().clamp(0, 1).toVar();
  const back = look.reflect(normal).toVar();
  const above = mix(light.horizon, light.zenith, smoothstep(-0.1, 0.6, back.y));
  const mirrored = mix(0.14, 0.86, pow(graze.oneMinus(), 3.2)).toVar();
  const reached = shade.reaches(at, normal).toVar();
  const facing = max(normal.dot(light.towards), 0);
  const body = base
    .mul(mix(light.middle, light.sunlight, facing.mul(reached).mul(0.75).add(0.1)))
    .mul(mix(float(0.62), float(1), reached.mul(0.6).add(0.4)))
    .toVar();
  const shown = mix(body, above, mirrored).toVar();
  // The sun on it: a few flakes far out, more and more of them the nearer a wave comes to throwing it back whole, until they are one.
  const sun = max(back.dot(light.towards), 0).toVar();
  const sunny = smoothstep(0, 0.05, flakes.sub(mix(0.74, 0.4, pow(sun, 12))))
    .mul(smoothstep(0.5, 0.95, sun))
    .mul(reached);
  return coated(shown, {
    ink: mix(
      above,
      mix(light.sunlight, vec3(1, 1, 1), 0.4).mul(1.1),
      smoothstep(0.55, 0.95, sun).mul(0.6).add(0.4),
    ),
    cover: spent(sunny.mul(light.night.mul(-0.45).add(0.95)), light.low),
  });
}

export function sea(setting: Setting, show: Show, { water, ink }: Ground): Mesh {
  const { u } = setting;
  const material = new MeshBasicNodeMaterial();
  material.fog = false;
  const spot = varying(attribute<"vec3">("spot", "vec3"));
  material.colorNode = Fn(() => {
    const point = pointOf(setting);
    const { far } = point;
    const pixel = u.pixel.mul(far).toVar();
    const q = vec2(spot.x.mul(ROUND), spot.y.mul(LONG)).toVar();
    const deep = spot.z.toVar();
    const shows = (size: number) => smoothstep(size, size * 0.3, pixel);
    const drift = u.time.mul(0.35);
    const ripple = (k: number, way: number): V2 =>
      vec2(
        gnoise(q.mul(k).add(vec2(drift.mul(way), 7))),
        gnoise(q.mul(k).add(vec2(40, drift.mul(way)))),
      ).sub(0.5);
    const lean = ripple(0.55, 0.6)
      .mul(0.09)
      .add(ripple(1.9, -1).mul(0.1).mul(shows(0.4)))
      .toVar();
    const out = outward(point);
    const aside = cross(out, vec3(0, 0, 1)).normalize();
    const normal = out
      .add(aside.mul(lean.x))
      .add(cross(aside, out).mul(lean.y))
      .normalize()
      .toVar();
    const bed = texture(ink, spot.xy).rgb;
    const colour = mix(
      bed.mul(vec3(0.92, 1.02, 1.02)),
      vec3(0.13, 0.42, 0.74),
      smoothstep(0.05, 1.1, deep),
    ).toVar();
    // Wide slow patches, where the wind comes down.
    colour.mulAssign(
      gnoise(q.mul(vec2(0.13, 0.2)).add(drift.mul(0.15)))
        .mul(0.3)
        .add(0.86),
    );
    // Toward the rim it draws out into what will fall.
    const rim = smoothstep(0.1, 0, spot.y).toVar();
    const flakes = gnoise(q.mul(vec2(4.6, 1.3)).add(drift))
      .mul(0.62)
      .add(gnoise(q.mul(vec2(9.1, 2.6)).sub(drift.mul(1.7))).mul(0.38))
      // Fewer and fewer toward the rim: what falls has none.
      .sub(smoothstep(0.05, 0.008, spot.y).mul(0.5))
      .toVar();
    const shown = surface(setting, point, { base: colour, normal, flakes }).toVar();
    // Surf: lines that come in over the shoal one after another, and lace along the shore itself.
    const lace = gnoise(q.mul(2.4).add(vec2(drift.mul(0.4), 0))).toVar();
    const swell = sin(deep.mul(15).add(lace.mul(3.4)).add(u.time.mul(0.8)))
      .mul(0.5)
      .add(0.5);
    const surf = smoothstep(0.78, 0.95, swell)
      .mul(smoothstep(0.62, 0.15, deep))
      .mul(0.7)
      .max(smoothstep(0.09, 0.03, deep.add(lace.sub(0.5).mul(0.12))))
      .toVar();
    const white = mix(point.light.sunlight, vec3(1, 1, 1), 0.5)
      .mul(mix(float(1), float(0.42), point.light.night))
      .toVar();
    shown.assign(mix(shown, white, surf.mul(0.86)));
    const drawn = gnoise(vec2(q.x.mul(2.1), q.y.mul(0.35).add(u.time.mul(0.5))));
    shown.assign(mix(shown, white, smoothstep(0.62, 0.8, drawn).mul(rim).mul(0.5)));
    return show(seenThrough(point, shown));
  })();
  const mesh = new Mesh(water, material);
  mesh.frustumCulled = false;
  return mesh;
}

/** What goes over the rim. */
export function falls(setting: Setting, show: Show, shape: BufferGeometry): Mesh {
  const { u } = setting;
  const material = new MeshBasicNodeMaterial();
  material.fog = false;
  const spot = varying(attribute<"vec3">("spot", "vec3"));
  material.colorNode = Fn(() => {
    const point = pointOf(setting);
    const { light } = point;
    const [round, down, out] = [spot.x, spot.y, spot.z];
    // It falls the faster the farther it has gone, and its threads run together as they near the line.
    const run = pow(down, 0.6).mul(4.4).sub(u.time.mul(0.55)).toVar();
    const near = smoothstep(3.2, 1, out).toVar();
    const thread = (count: number, long: number, seed: number): F =>
      gnoise(vec2(round.mul(count).add(seed), run.mul(long)));
    const broad = mix(
      fbm4(vec2(round.mul(38), run.mul(0.55))),
      fbm4(vec2(round.mul(15).add(4), run.mul(0.9))),
      near,
    ).toVar();
    const fine = mix(
      thread(170, 1.3, 9)
        .mul(0.6)
        .add(thread(390, 2.2, 31).mul(0.4)),
      thread(44, 1.9, 9),
      near,
    ).toVar();
    const strands = broad.mul(0.6).add(fine.mul(0.4)).toVar();
    // Green where it goes over, in sheets; then it tears, whiter and whiter.
    const torn = smoothstep(0.0, 0.42, down.add(broad.sub(0.5).mul(0.34))).toVar();
    Discard(
      strands.lessThan(smoothstep(0.5, 0.95, down).mul(0.44).sub(0.08)).and(out.greaterThan(2.4)),
    );
    const normal = outward(point);
    const bumped = normal
      .add(vec3(fine.sub(0.5), broad.sub(0.5), 0).mul(0.55))
      .normalize()
      .toVar();
    const clear = surface(setting, point, {
      base: mix(vec3(0.13, 0.42, 0.74), vec3(0.2, 0.62, 0.8), smoothstep(0, 0.2, down)),
      normal: bumped,
      flakes: float(0),
    });
    const foam = lit(setting, point, {
      base: mix(vec3(0.5, 0.76, 0.95), vec3(1, 1, 1), smoothstep(0.34, 0.62, strands)),
      normal: bumped,
      inside: float(99),
      through: float(1),
    });
    const shown = mix(
      seenThrough(point, clear),
      foam,
      smoothstep(0.34, 0.56, strands.mul(0.62).add(torn.mul(0.5))).mul(0.94),
    ).toVar();
    // What it falls to shines up through it, and at the last it is all light.
    const within = exp(out.mul(-0.5))
      .mul(strands.mul(0.7).add(0.5))
      .mul(u.shining)
      .mul(mix(0.45, 1, max(light.night, light.low)));
    shown.addAssign(vec3(...GOLD).mul(within));
    shown.assign(mix(shown, vec3(1.25, 1.16, 0.92), smoothstep(1.5, 0.35, out)));
    return show(shown);
  })();
  const mesh = new Mesh(shape, material);
  mesh.frustumCulled = false;
  return mesh;
}
