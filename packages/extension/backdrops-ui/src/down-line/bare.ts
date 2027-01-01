/**
 * The line where it lies bare, between the two lands: a few strands of light
 * turned about each other, with what is sent along it running through them.
 */
import { BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicNodeMaterial } from "three/webgpu";
import {
  Fn,
  Loop,
  attribute,
  cameraPosition,
  cos,
  exp,
  float,
  length,
  max,
  mix,
  positionGeometry,
  pow,
  sin,
  smoothstep,
  uniform,
  uniformArray,
  varying,
  vec2,
  vec3,
} from "three/tsl";
import { TAU } from "../scene/math";
import { gnoise } from "../gpu/noise";
import type { Show } from "../open-sky/easel";
import { GOLD, pointOf, seenThrough, type F, type Setting, type V3 } from "./air";
import { placed, type Xyz } from "./line";
import { SENT, type Strung } from "./string";
import type { World } from "./world";

/** How thick it is, and how many strands it is wound from. */
const THICK = 0.16;
const STRANDS = 4;
/** How thick each of them is. */
const THIN = 0.062;

/** How far into either land it can be seen. */
const INTO = 7.5;

/** A strand's points: wound about the line, each told how far along it is and how far round itself. */
function strands({ line, rims }: World): BufferGeometry {
  const [from, to] = [rims[0] - 1, rims[1] + INTO - 7];
  const [steps, sides] = [180, 7];
  const at: number[] = [];
  const spot: number[] = [];
  const out: number[] = [];
  const index: number[] = [];
  for (let strand = 0; strand < STRANDS; strand++) {
    for (let i = 0; i <= steps; i++) {
      const s = from + ((to - from) * i) / steps;
      const frame = line.at(s);
      const wind = s * 0.8 + (strand / STRANDS) * TAU;
      const middle = placed(frame, wind, THICK * (0.9 + 0.35 * Math.sin(s * 0.5 + strand * 2)));
      for (let k = 0; k <= sides; k++) {
        const turn = (k / sides) * TAU;
        const edge = placed({ ...frame, at: middle }, turn, THIN);
        const way: Xyz = [edge[0] - middle[0], edge[1] - middle[1], edge[2] - middle[2]];
        at.push(...edge);
        out.push(...way.map((v) => v / THIN));
        spot.push(s, strand, k / sides);
        if (i < steps && k < sides) {
          const a = (strand * (steps + 1) + i) * (sides + 1) + k;
          const b = a + sides + 1;
          index.push(a, a + 1, b, a + 1, b + 1, b);
        }
      }
    }
  }
  const shape = new BufferGeometry();
  shape.setAttribute("position", new Float32BufferAttribute(at, 3));
  shape.setAttribute("out", new Float32BufferAttribute(out, 3));
  shape.setAttribute("spot", new Float32BufferAttribute(spot, 3));
  shape.setIndex(index);
  return shape;
}

/** How many of its tones a plucked line swings in, how far it can be pulled, and how fast the lowest goes. */
const TONES = 5;
const PULLED = 1.7;
const LOWEST = 15;

/** How far off a plucked line is `share` of the way along it: each tone as much of it as the place it was pulled at gives, the high ones gone first. */
function swinging(share: F, { pluck }: Strung): F {
  const told = uniform(pluck);
  return Array.from({ length: TONES }, (_, i) => i + 1)
    .reduce<F>(
      (sum, tone) =>
        sum.add(
          sin(share.mul(Math.PI * tone))
            .mul(sin(told.x.mul(Math.PI * tone)))
            .mul(cos(told.y.mul(LOWEST * tone)))
            .mul(exp(told.y.mul(-0.75 - 0.5 * tone)))
            .div(tone * tone),
        ),
      float(0),
    )
    .mul(told.z)
    .mul(PULLED);
}

/** What is being sent: where it is, how far it trails, how bright. */
function passing(sent: ReturnType<typeof uniformArray<"vec4">>, s: F): F {
  const sum = float(0).toVar();
  Loop({ start: 0, end: SENT, type: "int", condition: "<" }, ({ i }) => {
    const one = sent.element(i).toVar();
    const behind = one.x.sub(s).mul(one.y).mul(1.6).toVar();
    sum.addAssign(
      smoothstep(-0.5, 0, behind)
        .mul(exp(max(behind, 0).mul(-0.3)))
        .mul(one.z),
    );
  });
  return sum;
}

export function bare(setting: Setting, show: Show, world: World, strung: Strung): Mesh {
  const { u } = setting;
  const shape = strands(world);
  const material = new MeshBasicNodeMaterial();
  material.fog = false;
  const spot = varying(attribute<"vec3">("spot", "vec3"));
  const facing = varying(attribute<"vec3">("out", "vec3"));
  const sending = uniformArray<"vec4">(strung.sent, "vec4");
  const along = attribute<"vec3">("spot", "vec3").x;
  const share = along
    .sub(world.rims[0])
    .div(world.rims[1] - world.rims[0])
    .clamp(0, 1);
  const thinnest = u.pixel.mul(length(positionGeometry.sub(cameraPosition))).mul(0.7);
  const wider = max(0, thinnest.sub(THIN));
  material.positionNode = positionGeometry
    .add(
      vec3(...world.line.at((world.rims[0] + world.rims[1]) / 2).up).mul(swinging(share, strung)),
    )
    .add(attribute<"vec3">("out", "vec3").mul(wider));
  material.colorNode = Fn(() => {
    const point = pointOf(setting);
    const face = point.look.dot(facing.normalize()).negate().clamp(0, 1).toVar();
    const pulse = passing(sending, spot.x).toVar();
    const flow = gnoise(vec2(spot.x.mul(0.7).sub(u.time.mul(1.5)), spot.y.mul(9))).toVar();
    const gold = mix(vec3(1, 0.78, 0.4), vec3(1, 0.97, 0.86), pow(face, 0.8)).toVar();
    const shown = gold
      .mul(flow.mul(0.35).add(0.86).add(pulse.mul(0.7)))
      .mul(mix(1.06, 1.3, max(point.light.night, point.light.low)))
      .toVar();
    shown.assign(mix(shown, vec3(1.35, 1.3, 1.12), pulse.clamp(0, 1)));
    return show(seenThrough(point, shown));
  })();
  const mesh = new Mesh(shape, material);
  mesh.frustumCulled = false;
  return mesh;
}

/** The light about it in the air: a band that always faces the eye, brightest at the line. */
export function halo(
  setting: Setting,
  world: World,
  { sent }: Strung,
): { readonly shape: BufferGeometry; readonly colour: V3; readonly place: V3; readonly cover: F } {
  const { u } = setting;
  const { line, rims } = world;
  const [from, to, steps] = [rims[0] + 1, rims[1] - 3, 60];
  const at: number[] = [];
  const along: number[] = [];
  const side: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const s = from + ((to - from) * i) / steps;
    const frame = line.at(s);
    for (const edge of [-1, 1]) {
      at.push(...frame.at);
      along.push(...frame.along);
      side.push(s, edge, i / steps);
    }
    if (i < steps) index.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
  }
  const shape = new BufferGeometry();
  shape.setAttribute("position", new Float32BufferAttribute(at, 3));
  shape.setAttribute("along", new Float32BufferAttribute(along, 3));
  shape.setAttribute("side", new Float32BufferAttribute(side, 3));
  shape.setIndex(index);
  const told = attribute<"vec3">("side", "vec3");
  const across = positionGeometry
    .sub(cameraPosition)
    .cross(attribute<"vec3">("along", "vec3"))
    .normalize();
  const spot = varying(told);
  const sending = uniformArray<"vec4">(sent, "vec4");
  const reach = spot.y.abs();
  const ends = smoothstep(0, 0.16, spot.z).mul(smoothstep(1, 0.84, spot.z));
  const pulse = passing(sending, spot.x);
  const cover = exp(reach.mul(-5.5))
    .sub(0.004)
    .max(0)
    .mul(pulse.mul(0.9).add(0.42))
    .mul(ends)
    .mul(u.shining)
    .mul(0.5);
  return {
    shape,
    place: positionGeometry.add(across.mul(told.y).mul(4.2)),
    colour: vec3(...GOLD),
    cover,
  };
}
