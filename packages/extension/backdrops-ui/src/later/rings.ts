/**
 * The rings: square bands of porcelain with a line of brass struck round
 * each, a tick for every minute and a lamp at every twelfth, lit from
 * outside by their own hour and from inside by the next one.
 */
import {
  BufferGeometry,
  Float32BufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  DoubleSide,
} from "three/webgpu";
import {
  Discard,
  Fn,
  abs,
  attribute,
  cameraPosition,
  cross,
  exp,
  float,
  fract,
  instanceIndex,
  length,
  max,
  mix,
  positionGeometry,
  positionWorld,
  sign,
  smoothstep,
  varying,
  vec2,
  vec3,
} from "three/tsl";
import { gnoise } from "../gpu/noise";
import type { Show } from "../open-sky/easel";
import type { OpenSky } from "../open-sky/open-sky";
import { painted } from "../open-sky/painter";
import { aired, COUNT, hourAt, insetOf, type F, type Later, type V3 } from "./air";

const SEGMENTS = 144;
/** A band is this much deeper than it is wide, either side of its middle. */
const DEEP = 1.9;

/** The four faces of a band: how far out across it each corner is (0 the inner edge, 1 the outer), and how deep. */
const FACES = [
  { out: [0, 1], deep: [1, 1], normal: [0, 1] },
  { out: [1, 0], deep: [-1, -1], normal: [0, -1] },
  { out: [0, 0], deep: [-1, 1], normal: [-1, 0] },
  { out: [1, 1], deep: [1, -1], normal: [1, 0] },
] as const;

/** One ring of unit radius, to be placed by the shader: turn round it, out across it, and deep. */
function bands(): InstancedBufferGeometry {
  const place: number[] = [];
  const normal: number[] = [];
  const index: number[] = [];
  for (const face of FACES) {
    const first = place.length / 3;
    for (let i = 0; i <= SEGMENTS; i++) {
      for (const end of [0, 1] as const) {
        place.push(i / SEGMENTS, face.out[end], face.deep[end]);
        normal.push(...face.normal, end);
      }
      if (i === SEGMENTS) continue;
      const at = first + i * 2;
      index.push(at, at + 2, at + 1, at + 1, at + 2, at + 3);
    }
  }
  const base = new BufferGeometry();
  base.setAttribute("position", new Float32BufferAttribute(place, 3));
  base.setAttribute("face", new Float32BufferAttribute(normal, 3));
  base.setIndex(index);
  const geometry = new InstancedBufferGeometry();
  geometry.index = base.index;
  geometry.setAttribute("position", base.getAttribute("position"));
  geometry.setAttribute("face", base.getAttribute("face"));
  geometry.instanceCount = COUNT;
  return geometry;
}

const TAU = Math.PI * 2;

/** A ring's two axes across its face: one level, one up. */
const level = (way: V3): V3 => cross(way, vec3(0, 1, 0.001)).normalize();

export function rings(u: Later, sky: OpenSky, show: Show): Mesh {
  const middle = u.middle.element(instanceIndex);
  const face = u.face.element(instanceIndex);
  const turn = positionGeometry.x.mul(TAU);
  const across = level(face.xyz);
  const up = cross(across, face.xyz);
  const radial = across.mul(turn.cos()).add(up.mul(turn.sin()));
  const side = attribute<"vec3">("face", "vec3");
  // However far off, a ring is a whole line.
  const band = max(face.w, u.pixel.mul(length(middle.xyz.sub(cameraPosition))));

  const material = new MeshBasicNodeMaterial();
  material.fog = false;
  material.side = DoubleSide;
  material.positionNode = middle.xyz
    .add(radial.mul(middle.w.add(positionGeometry.y.mul(band))))
    .add(face.xyz.mul(positionGeometry.z.mul(band).mul(DEEP)));
  const normal = varying(radial.mul(side.x).add(face.xyz.mul(side.y)));
  const where = varying(vec3(positionGeometry.x, side.z, side.y.abs()));
  // Its way round it, the radius it has there, its band, and its lamps' light.
  const own = varying(vec3(middle.w, band, u.across.element(instanceIndex).y));
  const way = varying(face.xyz);
  const radius = varying(radial);
  const index = varying(float(instanceIndex));

  material.colorNode = Fn(() => {
    const at = vec3(positionWorld).toVar();
    // Nothing of a ring shows through the water, from above it or in it.
    Discard(at.y.lessThan(0));
    const from = at.sub(cameraPosition).toVar();
    const far = length(from).toVar();
    const look = from.div(far).toVar();
    const hour = hourAt(u, at.sub(look.mul(0.02))).toVar();
    const n = normal.normalize().toVar();
    const flat = where.z;
    // Held to the band: past a far ring's edge, where a pixel still takes part of it, it would run on.
    const along = where.y.clamp(0, 1).toVar();
    const light = sky.light(hour);
    const fine = u.pixel.mul(far).div(own.y).toVar();

    const minute = abs(fract(where.x.mul(60)).sub(0.5));
    const fifth = smoothstep(0.1, 0.08, abs(fract(where.x.mul(12)).sub(0.5)).mul(1));
    const tick = smoothstep(fine.mul(0.3).add(0.055), 0.03, minute)
      .mul(smoothstep(0.32, 0.36, along))
      .mul(smoothstep(fifth.mul(0.22).add(0.6), fifth.mul(0.22).add(0.56), along));
    const line = smoothstep(fine.add(0.05), 0.03, abs(along.sub(0.18)));
    const belt = smoothstep(fine.add(0.045), 0.025, abs(along.sub(0.5))).mul(0.9);
    // Too far to be read, the brass is only a warmth in the porcelain.
    const brass = mix(belt, max(line, tick), flat)
      .mul(smoothstep(1.1, 0.25, fine))
      .toVar();

    const ink = mix(vec3(0.95, 0.94, 0.965), vec3(0.8, 0.56, 0.3), brass);
    // Its edges are turned a little over, so each takes a rim of its own.
    const edge = along.sub(0.5).sign().toVar();
    const inset = along
      .min(along.oneMinus())
      .mul(own.y)
      .mul(mix(DEEP * 2, 1, flat));
    const outward = mix(way, radius.normalize(), flat).mul(edge);
    const bevel = smoothstep(0.16, 0, along.min(along.oneMinus())).mul(0.9);
    const shown = painted(light, {
      base: ink,
      normal: n.add(outward.mul(bevel)).normalize(),
      look,
      inside: insetOf(u, inset, far),
      gloss: brass.mul(0.7).add(0.3),
      bends: true,
    }).toVar();

    // The other hour leaks round the inner edge.
    const beyond = hour.sub(sign(look.dot(way)).mul(u.across.element(index.round().toInt()).x));
    const leak = mix(sky.day.at("horizon", beyond), sky.day.at("sunlight", beyond), 0.35);
    const inner = mix(within(along, n, way), exp(along.mul(-8)).mul(0.42), flat);
    shown.addAssign(leak.mul(inner));

    // A lamp at every twelfth, lit at night, and for a moment when the page is written on.
    const round = abs(fract(where.x.mul(60).add(0.5)).sub(0.5))
      .div(60)
      .mul(TAU)
      .mul(own.x);
    const over = along
      .sub(mix(0.5, 0.82, flat))
      .mul(own.y)
      .mul(mix(DEEP * 2, 1, flat));
    const off = length(vec2(round, over)).toVar();
    const lamp = smoothstep(own.y.mul(0.075).add(u.pixel.mul(far)), own.y.mul(0.03), off).mul(2.4);
    const halo = own.y
      .mul(own.y)
      .mul(0.011)
      .div(off.mul(off).add(own.y.mul(own.y).mul(0.02)));
    const glow = max(light.night.mul(u.lamps), own.z);
    // Too close together to tell apart, they are one warm line.
    const between = own.x.mul(TAU / 60).div(u.pixel.mul(far));
    const told = smoothstep(3, 9, between).mul(0.85).add(0.15);
    shown.addAssign(vec3(1, 0.68, 0.34).mul(lamp.mul(told).add(halo)).mul(glow));

    // Wet at its foot.
    shown.mulAssign(
      smoothstep(0, 0.5, at.y.add(gnoise(vec2(where.x.mul(400), 2)).mul(0.12)))
        .mul(0.4)
        .add(0.6),
    );
    return show(aired(light, shown, look, far));
  })();
  const mesh = new Mesh(bands(), material);
  mesh.frustumCulled = false;
  return mesh;
}

/** How the inside of a band takes the light beyond it: more toward the edge that light comes over. */
function within(along: F, normal: V3, way: V3): F {
  const inward = smoothstep(0.2, -0.2, normal.dot(way).abs().sub(0.5));
  return along.mul(0.22).add(0.14).mul(inward);
}
