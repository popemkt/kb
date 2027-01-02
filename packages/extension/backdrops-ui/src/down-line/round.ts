/**
 * The far side of the loop: a year's ride off, pale with all the air between,
 * its seas and woods and towns only bands along it, its towns strings of light
 * at night. And the light that somebody sends round it.
 */
import {
  AdditiveBlending,
  BufferGeometry,
  Float32BufferAttribute,
  Mesh,
  MeshBasicNodeMaterial,
  Vector3,
} from "three/webgpu";
import {
  Fn,
  attribute,
  cameraPosition,
  exp,
  float,
  floor,
  fract,
  length,
  max,
  mix,
  positionGeometry,
  smoothstep,
  step,
  uniform,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { TAU } from "../scene/math";
import { gnoise, hash } from "../gpu/noise";
import type { Show } from "../open-sky/easel";
import { lit, pointOf, type Setting } from "./air";
import { placed, plus, unit } from "./line";
import type { World } from "./world";

/** How much of where a land's map ends the far side lies over. */
const OVER = 4;
const [STEP, SIDES] = [5, 30];

function tube(world: World): BufferGeometry {
  const [left, right] = world.lands.map(({ x }) => (x.at(-1) ?? 0) - OVER);
  const from = world.rims[1] + (right ?? 0);
  const long = world.rims[0] - (left ?? 0) + world.line.long - from;
  const rows = Math.ceil(long / STEP);
  const at: number[] = [];
  const out: number[] = [];
  const spot: number[] = [];
  const index: number[] = [];
  for (let row = 0; row <= rows; row++) {
    const s = from + (row / rows) * long;
    const frame = world.line.at(s);
    for (let side = 0; side <= SIDES; side++) {
      const turn = (side / SIDES) * TAU;
      const place = placed(frame, turn, world.water + 0.4);
      at.push(...place);
      out.push(...unit(plus(place, frame.at, -1)));
      spot.push(s, side / SIDES);
      if (row < rows && side < SIDES) {
        const a = row * (SIDES + 1) + side;
        const b = a + SIDES + 1;
        index.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  }
  const shape = new BufferGeometry();
  shape.setAttribute("position", new Float32BufferAttribute(at, 3));
  shape.setAttribute("out", new Float32BufferAttribute(out, 3));
  shape.setAttribute("spot", new Float32BufferAttribute(spot, 2));
  shape.setIndex(index);
  return shape;
}

export function farSide(setting: Setting, show: Show, world: World): Mesh {
  const material = new MeshBasicNodeMaterial();
  material.fog = false;
  const spot = varying(attribute<"vec2">("spot", "vec2"));
  const facing = varying(attribute<"vec3">("out", "vec3"));
  const rise = gnoise(
    vec2(attribute<"vec2">("spot", "vec2").x.mul(0.11), attribute<"vec2">("spot", "vec2").y.mul(7)),
  );
  material.positionNode = positionGeometry.add(
    attribute<"vec3">("out", "vec3").mul(smoothstep(0.35, 0.85, rise).mul(4.5)),
  );
  material.colorNode = Fn(() => {
    const point = pointOf(setting);
    const q = vec2(spot.x.mul(0.02), spot.y.mul(3)).toVar();
    const kind = gnoise(q)
      .mul(0.7)
      .add(gnoise(q.mul(4.1)).mul(0.3))
      .toVar();
    const wood = gnoise(q.mul(9));
    const green = mix(vec3(0.5, 0.74, 0.36), vec3(0.3, 0.55, 0.33), smoothstep(0.4, 0.6, wood));
    const base = mix(vec3(0.16, 0.44, 0.74), green, smoothstep(0.42, 0.45, kind)).toVar();
    const town = smoothstep(0.6, 0.68, kind).toVar();
    base.assign(mix(base, vec3(0.86, 0.82, 0.8), town.mul(0.75)));
    const cell = vec2(spot.x.mul(0.42), spot.y.mul(26)).toVar();
    const draw = hash(floor(cell));
    const dot = smoothstep(0.42, 0.12, length(fract(cell).sub(0.5))).mul(step(0.55, draw));
    const normal = facing.normalize().toVar();
    return show(
      lit(setting, point, {
        base,
        normal,
        inside: float(99),
        glow: {
          ink: mix(vec3(1, 0.74, 0.42), vec3(0.86, 0.92, 1), step(0.9, draw)),
          much: dot
            .mul(smoothstep(0.43, 0.56, kind))
            .mul(point.light.night)
            .mul(0.9),
        },
      }),
    );
  })();
  const mesh = new Mesh(tube(world), material);
  mesh.frustumCulled = false;
  return mesh;
}

/** The light somebody sends to the far side: a spark that goes the long way round. */
export function courier({ u }: Setting, world: World) {
  const at = uniform(new Vector3());
  const much = uniform(0);
  const shape = new BufferGeometry();
  shape.setAttribute(
    "position",
    new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3),
  );
  shape.setIndex([0, 1, 2, 0, 2, 3]);
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  material.fog = false;
  const towards = at.sub(cameraPosition).toVar();
  const size = max(float(3.2), u.pixel.mul(length(towards)).mul(26));
  const right = towards.cross(vec3(0, 1, 0)).normalize();
  material.positionNode = at
    .add(right.mul(positionGeometry.x).mul(size))
    .add(right.cross(towards).normalize().mul(positionGeometry.y).mul(size));
  const off = varying(positionGeometry.xy);
  const reach = length(off);
  const arms = exp(off.x.abs().mul(-26))
    .mul(exp(off.y.abs().mul(-4)))
    .add(exp(off.y.abs().mul(-26)).mul(exp(off.x.abs().mul(-4))));
  material.colorNode = vec4(
    vec3(1, 0.9, 0.66)
      .mul(
        smoothstep(0.1, 0.03, reach)
          .mul(1.4)
          .add(exp(reach.mul(-6)).mul(0.5))
          .add(arms.mul(0.5)),
      )
      .mul(smoothstep(1, 0.6, reach))
      .mul(much),
    1,
  );
  const mesh = new Mesh(shape, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;
  return {
    mesh,
    /** To its place on the way round, `gone` from 0 to 1; it is not seen before it is sent nor once it is there. */
    go: (gone: number) => {
      const from = world.rims[1] + 60;
      const long = world.line.long - (world.rims[1] - world.rims[0]) - 120;
      const frame = world.line.at(from + gone * long);
      at.value.set(...placed(frame, 0.4, world.water + 7));
      much.value = gone > 0 && gone < 1 ? Math.min(1, gone * 30, (1 - gone) * 30) : 0;
    },
  };
}
