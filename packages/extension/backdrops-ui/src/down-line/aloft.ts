/**
 * What is in the air about the line, where down is toward it from every side:
 * rain that falls in from all round, lanterns that rise away from it on every
 * side, gulls that wheel about it, the beams of the lighthouse and of the
 * city's searchlights, and what the plane leaves behind it.
 */
import {
  AdditiveBlending,
  BufferGeometry,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  Vector3,
  type Matrix4,
} from "three/webgpu";
import {
  Fn,
  attribute,
  cameraPosition,
  cos,
  exp,
  float,
  fract,
  length,
  max,
  mix,
  positionGeometry,
  pow,
  sin,
  smoothstep,
  varying,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { TAU } from "../scene/math";
import type { Rng } from "../scene/rng";
import type { Show, View } from "../open-sky/easel";
import type { F, Setting, V3 } from "./air";
import { FLIGHTS, type Flight } from "./flight";
import { cross, dot, placed, plus, unit, type Xyz } from "./line";
import { seenFrom } from "./string";
import type { World } from "./world";

/** A square, to be drawn out into whatever it is told. */
const square = () => {
  const shape = new InstancedBufferGeometry();
  shape.setAttribute(
    "position",
    new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3),
  );
  shape.setIndex([0, 1, 2, 0, 2, 3]);
  return shape;
};

/** A square for each, told where it starts, which way is up there, and a number or two of its own. */
function many(
  each: readonly { readonly at: Xyz; readonly up: Xyz; readonly own: readonly [number, number] }[],
) {
  const shape = square();
  const put = (name: string, size: number, of: readonly number[]) =>
    shape.setAttribute(name, new InstancedBufferAttribute(new Float32Array(of), size));
  put(
    "begins",
    3,
    each.flatMap(({ at }) => at),
  );
  put(
    "upward",
    3,
    each.flatMap(({ up }) => up),
  );
  put(
    "own",
    2,
    each.flatMap(({ own }) => own),
  );
  shape.instanceCount = each.length;
  return shape;
}

/** A material that only adds light. */
function light(place: V3, colour: V3): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  material.fog = false;
  material.positionNode = place;
  material.colorNode = vec4(colour, 1);
  return material;
}

const meshOf = (shape: BufferGeometry, material: MeshBasicNodeMaterial, order: number): Mesh => {
  const mesh = new Mesh(shape, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  return mesh;
};

/** How high rain is seen from, over the water. */
const HIGH = 17;

/** Rain, in from every side: streaks that run together as they near the line. */
export function rain({ u, sky }: Setting, world: World, rng: Rng): Mesh {
  const shape = many(
    Array.from({ length: 900 }, () => {
      const s = rng.range(world.rims[0] - 46, world.rims[1] + 30);
      const frame = world.line.at(s);
      const round = rng.next() * TAU;
      const up = unit(plus(placed(frame, round, 1), frame.at, -1));
      return {
        at: placed(frame, round, world.water),
        up,
        own: [rng.next(), rng.range(0.7, 1.3)] as const,
      };
    }),
  );
  const from = attribute<"vec3">("begins", "vec3");
  const up = attribute<"vec3">("upward", "vec3");
  const own = attribute<"vec2">("own", "vec2");
  const fall = fract(own.x.sub(u.time.mul(own.y).mul(0.62)));
  const middle = from.add(up.mul(fall.mul(HIGH))).toVar();
  const towards = middle.sub(cameraPosition);
  const aside = towards.cross(up).normalize();
  const wide = u.pixel.mul(length(towards)).mul(0.62);
  const place = middle
    .add(up.mul(positionGeometry.y.mul(own.y).mul(0.8)))
    .add(aside.mul(positionGeometry.x).mul(wide));
  const told = varying(vec2(fall, positionGeometry.y));
  const shown = smoothstep(0, 0.08, told.x).mul(smoothstep(1, 0.55, told.x));
  const tail = told.y.mul(0.5).add(0.5).oneMinus().mul(0.8).add(0.2);
  const ink = mix(sky.day.at("lit", u.hour), vec3(1, 1, 1), 0.4);
  // Over a light page light alone would not show against a bright sky: it is laid on as paint is.
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  material.fog = false;
  material.positionNode = place;
  material.colorNode = vec4(ink.mul(ink), shown.mul(tail).mul(u.rain).mul(0.5));
  return meshOf(shape, material, 3);
}

/** How long a lantern is in the air, in seconds, and how far it gets. */
const ALOFT = 46;
const FAR = 15;

/** Where people live: each house, and which way is up there. */
function homes({ things }: World): readonly { readonly at: Xyz; readonly up: Xyz }[] {
  return ["gabled", "cottage", "hipped", "shop", "low", "narrow"]
    .flatMap((name) => things.get(name)?.places ?? [])
    .map((place) => ({
      at: new Vector3().setFromMatrixPosition(place).toArray(),
      up: new Vector3().setFromMatrixColumn(place, 1).normalize().toArray(),
    }));
}

/** How far from the hand, in the view, somebody still takes it as a sign to let one go. */
const SIGN = 0.035;

/** Lanterns that people let go at night: each goes up, whichever way that is where it was let go. */
export function lanterns({ u, sky }: Setting, world: World, rng: Rng) {
  const towns = homes(world);
  const shape = many(
    Array.from({ length: 150 }, () => rng.int(0, towns.length - 1)).flatMap((i) => {
      const home = towns[i];
      return home ? [{ ...home, own: [rng.next(), rng.range(0.7, 1.25)] as const }] : [];
    }),
  );
  const from = attribute<"vec3">("begins", "vec3");
  const up = attribute<"vec3">("upward", "vec3");
  const own = attribute<"vec2">("own", "vec2");
  const gone = fract(own.x.add(u.time.div(ALOFT)));
  const sway = vec3(
    sin(u.time.mul(0.5).add(own.x.mul(40))),
    cos(u.time.mul(0.37).add(own.x.mul(70))),
    sin(u.time.mul(0.43).add(own.x.mul(90))),
  ).mul(gone.mul(0.9));
  const middle = from
    .add(up.mul(gone.mul(FAR).add(0.7)))
    .add(sway)
    .toVar();
  const towards = middle.sub(cameraPosition).toVar();
  const far = length(towards);
  const right = towards.cross(vec3(0, 1, 0)).normalize();
  const over = right.cross(towards).normalize();
  const size = max(float(0.62).mul(own.y), u.pixel.mul(far).mul(5));
  const place = middle
    .add(right.mul(positionGeometry.x).mul(size))
    .add(over.mul(positionGeometry.y).mul(size));
  const told = varying(vec3(positionGeometry.xy, gone));
  const night = sky.day.key(u.hour).w;
  const reach = length(told.xy);
  const much = smoothstep(0.24, 0.1, reach)
    .mul(1.1)
    .add(exp(reach.mul(reach).mul(-7)).sub(0.001).max(0).mul(0.3))
    .mul(smoothstep(0, 0.06, told.z))
    .mul(smoothstep(1, 0.6, told.z))
    .mul(smoothstep(0.35, 0.9, night))
    .mul(u.lamps.min(1));
  let next = 0;
  return {
    mesh: meshOf(shape, light(place, vec3(1, 0.56, 0.2).mul(much)), 4),
    /** Somebody by where the hand points, if anybody lives there, lets one go now. */
    letGo: (view: Pick<View, "eye">, to: { readonly x: number; readonly y: number }) => {
      let [home, nearest] = [towns[0], SIGN];
      for (const one of towns) {
        const seen = seenFrom(view, one.at);
        const off = seen ? Math.hypot(seen.x - to.x, seen.y - to.y) : Infinity;
        const { x, y, z } = view.eye;
        const faces = dot(one.up, plus([x, y, z], one.at, -1)) > 0;
        if (off < nearest && faces) [home, nearest] = [one, off];
      }
      if (!home || nearest === SIGN) return;
      const started = 1 - ((u.time.value / ALOFT) % 1);
      for (const [name, numbers] of [
        ["begins", home.at],
        ["upward", home.up],
        ["own", [started, 1.4]],
      ] as const) {
        const kept = shape.getAttribute(name);
        for (const [k, value] of numbers.entries()) kept.setComponent(next, k, value);
        kept.needsUpdate = true;
      }
      next = (next + 1) % shape.instanceCount;
    },
  };
}

/** A beam of light: what it comes from and which way is up there, how it goes about, and how it looks. */
interface Shaft {
  readonly at: Xyz;
  readonly up: Xyz;
  /** One way along the ground there, from which it is turned. */
  readonly first: Xyz;
  /** How far round it begins, and how fast it goes round, in radians. */
  readonly from: number;
  readonly pace: number;
  /** How far from straight up it points, and how much of that comes and goes. */
  readonly tilt: number;
  readonly sway: number;
  /** How far it is seen, and how wide it is there. */
  readonly long: number;
  readonly wide: number;
  readonly ink: Xyz;
}

/** Beams of light, each going about over the place it comes from. */
function shafts({ u, sky }: Setting, all: readonly Shaft[]): Mesh {
  const shape = new InstancedBufferGeometry();
  shape.setAttribute(
    "position",
    new Float32BufferAttribute([0, -1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0], 3),
  );
  shape.setIndex([0, 2, 1, 1, 2, 3, 0, 1, 2, 1, 3, 2]);
  const put = (name: string, size: number, of: (one: Shaft) => readonly number[]) =>
    shape.setAttribute(
      name,
      new InstancedBufferAttribute(new Float32Array(all.flatMap((one) => [...of(one)])), size),
    );
  put("begins", 3, ({ at }) => at);
  put("upward", 3, ({ up }) => up);
  put("first", 3, ({ first }) => first);
  put("goes", 4, ({ from, pace, tilt, sway }) => [from, pace, tilt, sway]);
  put("reach", 2, ({ long, wide }) => [long, wide]);
  put("ink", 3, ({ ink }) => ink);
  shape.instanceCount = all.length;
  const from = attribute<"vec3">("begins", "vec3");
  const up = attribute<"vec3">("upward", "vec3");
  const first = attribute<"vec3">("first", "vec3");
  const goes = attribute<"vec4">("goes", "vec4");
  const reach = attribute<"vec2">("reach", "vec2");
  const turn = goes.x.add(u.time.mul(goes.y));
  const tilt = goes.z.add(sin(u.time.mul(0.31).add(goes.x.mul(3))).mul(goes.w));
  const level = first.mul(cos(turn)).add(up.cross(first).mul(sin(turn)));
  const way = level
    .mul(sin(tilt))
    .add(up.mul(cos(tilt)))
    .toVar();
  const aside = from.sub(cameraPosition).cross(way).normalize();
  const along = positionGeometry.x;
  const where = from
    .add(way.mul(along.mul(reach.x)))
    .add(aside.mul(positionGeometry.y).mul(along.mul(reach.y).add(0.16)));
  const told = varying(vec2(along, positionGeometry.y));
  const ink = varying(attribute<"vec3">("ink", "vec3"));
  // Seen along, it is brightest where it comes at the eye.
  const toward = varying(way.dot(from.sub(cameraPosition).normalize()).negate());
  const night = sky.day.key(u.hour).w;
  const much = exp(told.x.mul(-2.6))
    .mul(smoothstep(-0.02, 0.07, told.x))
    .mul(pow(smoothstep(1, 0, told.y.abs()), 1.8))
    .mul(smoothstep(0.2, 0.8, night))
    .mul(smoothstep(-0.6, 1, toward).mul(0.75).add(0.2))
    .mul(smoothstep(1, 0.7, told.x));
  return meshOf(shape, light(where, ink.mul(much)), 4);
}

/** What a thing of the model has its light at, `high` above its foot, and how it stands there. */
function lampOf(place: Matrix4, high: number): Pick<Shaft, "at" | "up" | "first"> {
  return {
    at: new Vector3(0, high, 0).applyMatrix4(place).toArray(),
    up: new Vector3().setFromMatrixColumn(place, 1).normalize().toArray(),
    first: new Vector3().setFromMatrixColumn(place, 2).normalize().toArray(),
  };
}

/** The lighthouse's two beams, going round over its own sea. */
function lighthouse(world: World): readonly Shaft[] {
  const place = world.things.get("lighthouse")?.places[0];
  if (!place) throw new Error("No lighthouse is modelled");
  return [0, Math.PI].map((from) => ({
    ...lampOf(place, 3.64),
    from,
    pace: 0.42,
    tilt: Math.PI / 2,
    sway: 0,
    long: 34,
    wide: 3.1,
    ink: [1, 0.9, 0.66],
  }));
}

/** The city's searchlights: about where each is, by how far in from the rim and how far round, and its tint. */
const SEARCHING = [
  { in: 60, round: -0.25, ink: [0.72, 0.88, 1] },
  { in: 76, round: 0.35, ink: [1, 0.93, 0.8] },
  { in: 88, round: 0.05, ink: [0.95, 0.66, 1] },
  { in: 112, round: 0.3, ink: [0.66, 0.95, 1] },
  { in: 70, round: 2.5, ink: [1, 0.78, 0.66] },
  { in: 84, round: 2.9, ink: [0.72, 0.86, 1] },
  { in: 104, round: 2.4, ink: [0.86, 0.76, 1] },
] as const satisfies readonly { in: number; round: number; ink: Xyz }[];
const TALL = ["spire", "twin", "blade"];

/** Each from a roof of the city, feeling about over it: away from the line, on whichever side that is. */
function searchlights({ things, line, rims }: World): readonly Shaft[] {
  const roofs = TALL.flatMap((kind) => things.get(kind)?.places ?? []);
  return SEARCHING.flatMap((one, i) => {
    const near = new Vector3(...placed(line.at(rims[0] - one.in), one.round, 11));
    const far = (place: Matrix4) => new Vector3().setFromMatrixPosition(place).distanceTo(near);
    const roof = roofs.toSorted((a, b) => far(a) - far(b))[0];
    return roof
      ? [
          {
            ...lampOf(roof, 7.6),
            from: i * 2.4,
            pace: (i % 2 ? 1 : -1) * (0.13 + (i % 3) * 0.05),
            tilt: 0.62,
            sway: 0.26,
            long: 60,
            wide: 6,
            ink: one.ink,
          },
        ]
      : [];
  });
}

/** Every beam there is. */
export const beams = (setting: Setting, world: World): Mesh =>
  shafts(setting, [...lighthouse(world), ...searchlights(world)]);

/** How long what the plane leaves behind it is seen, in seconds. */
const LASTS = 24;

/** The plane's trail: two lines that widen into one and are gone, along the way it flew. */
export function trail({ u, sky }: Setting, flight: Flight, after: number): Mesh {
  const shape = new BufferGeometry();
  const STEPS = 320;
  const [at, ahead, told, index]: [number[], number[], number[], number[]] = [[], [], [], []];
  for (let i = 0; i <= STEPS; i++) {
    const when = (i / STEPS) * flight.lasts;
    const [back, here, next] = [when - 0.1, when, when + 0.1].map((t) => flight.at(t).at);
    if (!back || !here || !next) continue;
    for (const side of [-1, 1]) {
      at.push(...here);
      ahead.push(...unit(plus(next, back, -1)));
      told.push(side, when);
    }
    const k = i * 2;
    if (i < STEPS)
      index.push(k, k + 1, k + 2, k + 2, k + 1, k + 3, k, k + 2, k + 1, k + 2, k + 3, k + 1);
  }
  shape.setAttribute("position", new Float32BufferAttribute(at, 3));
  shape.setAttribute("ahead", new Float32BufferAttribute(ahead, 3));
  shape.setAttribute("told", new Float32BufferAttribute(told, 2));
  shape.setIndex(index);
  const own = attribute<"vec2">("told", "vec2");
  const age = u.time.add(after).mod(FLIGHTS).sub(own.y);
  const towards = positionGeometry.sub(cameraPosition);
  const aside = towards.cross(attribute<"vec3">("ahead", "vec3")).normalize();
  const wide = max(age.max(0).mul(0.05).add(0.55), u.pixel.mul(length(towards)).mul(1.6));
  const seen = varying(vec2(own.x, age));
  const old = seen.y.div(LASTS).clamp(0, 1);
  // Two lines at first, by the two engines; then they run together.
  const line = (from: number): F => smoothstep(old.mul(0.5).add(0.2), 0, seen.x.sub(from).abs());
  const shown = line(-0.5)
    .add(line(0.5))
    .min(1)
    .mul(smoothstep(0.12, 0.5, seen.y))
    .mul(pow(old.oneMinus(), 1.5));
  const night = sky.day.key(u.hour).w;
  const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false });
  material.fog = false;
  material.positionNode = positionGeometry.add(aside.mul(own.x).mul(wide));
  material.colorNode = vec4(
    mix(sky.day.at("lit", u.hour), vec3(1, 1, 1), 0.45),
    shown.mul(night.mul(0.65).oneMinus()).mul(0.7),
  );
  return meshOf(shape, material, 3);
}

/** Gulls: two wings each, wheeling about the falls. */
export function gulls({ u, sky }: Setting, show: Show, world: World, rng: Rng): Mesh {
  const shape = new InstancedBufferGeometry();
  shape.setAttribute(
    "position",
    new Float32BufferAttribute(
      [0, 0, 0.16, 0, 0, -0.14, 1, 0, -0.1, 0, 0, -0.14, 0, 0, 0.16, -1, 0, -0.1],
      3,
    ),
  );
  shape.setIndex([0, 1, 2, 3, 4, 5, 2, 1, 0, 5, 4, 3]);
  const birds = Array.from({ length: 26 }, () => {
    const s = world.rims[0] + rng.range(-22, 12);
    const frame = world.line.at(s);
    const round = rng.range(-0.3, 2.6);
    const up = unit(plus(placed(frame, round, 1), frame.at, -1));
    return { at: placed(frame, round, world.water + rng.range(1.6, 5.5)), up, along: frame.along };
  });
  const put = (name: string, size: number, of: readonly number[]) =>
    shape.setAttribute(name, new InstancedBufferAttribute(new Float32Array(of), size));
  put(
    "begins",
    3,
    birds.flatMap(({ at }) => at),
  );
  put(
    "upward",
    3,
    birds.flatMap(({ up }) => up),
  );
  put(
    "across",
    3,
    birds.flatMap(({ up, along }) => unit(cross(up, along))),
  );
  put(
    "own",
    2,
    birds.flatMap(() => [rng.next(), rng.range(0.7, 1.3)]),
  );
  shape.instanceCount = birds.length;
  const from = attribute<"vec3">("begins", "vec3");
  const up = attribute<"vec3">("upward", "vec3").toVar();
  const across = attribute<"vec3">("across", "vec3").toVar();
  const own = attribute<"vec2">("own", "vec2");
  const ahead = across.cross(up);
  const turn = own.x.mul(TAU).add(u.time.mul(own.y).mul(0.34)).toVar();
  const wide = own.y.mul(2.4).add(0.8);
  const middle = from
    .add(
      ahead
        .mul(cos(turn))
        .add(across.mul(sin(turn)))
        .mul(wide),
    )
    .add(up.mul(sin(turn.mul(2.3)).mul(0.4)));
  const way = across
    .mul(cos(turn))
    .sub(ahead.mul(sin(turn)))
    .toVar();
  const right = up.cross(way);
  const flap = sin(u.time.mul(7.5).mul(own.y).add(own.x.mul(50)))
    .mul(smoothstep(-0.3, 0.6, sin(u.time.mul(0.7).add(own.x.mul(30)))))
    .mul(0.5)
    .add(0.2);
  const size = float(0.42);
  const at = positionGeometry;
  const material = new MeshBasicNodeMaterial();
  material.fog = false;
  material.positionNode = middle
    .add(right.mul(at.x).mul(size))
    .add(way.mul(at.z).mul(size))
    .add(up.mul(at.x.abs().mul(flap)).mul(size));
  const night: F = sky.day.key(u.hour).w;
  material.colorNode = Fn(() => {
    const ink = mix(sky.day.at("lit", u.hour), sky.day.at("shade", u.hour), night.mul(0.5)).toVar();
    return show(ink.mul(1.04));
  })();
  return meshOf(shape, material, 0);
}
