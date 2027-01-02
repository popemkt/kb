/**
 * What stands on the land, one kind at a time and every copy of it at once.
 * The model says which part a point is of; the paint is here, and no two
 * copies have quite the same. A wall only counts its windows: they are drawn
 * here, as fine as the frame can show, and blend into the wall past that.
 */
import {
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  MeshBasicNodeMaterial,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Matrix4,
} from "three/webgpu";
import {
  Fn,
  If,
  attribute,
  cross,
  float,
  floor,
  fract,
  fwidth,
  instanceIndex,
  int,
  mix,
  positionGeometry,
  pow,
  select,
  sin,
  smoothstep,
  step,
  uniformArray,
  varying,
  vec2,
  vec3,
} from "three/tsl";
import { hash } from "../gpu/noise";
import { TAU } from "../scene/math";
import { inkOf } from "../open-sky/ink";
import type { Show } from "../open-sky/easel";
import { lampsLit, lit, pointOf, type F, type Setting, type V2, type V3 } from "./air";
import type { Caster } from "./shade";
import type { Thing } from "./world";

/** What a thing can be made of, in the order the model numbers them (`blender/kit.py`), and the colour of each. */
const PARTS = {
  wall: "fff4e2",
  side: "ecd6c0",
  roof: "d8694e",
  glass: "6f97c6",
  door: "8d4f3c",
  trim: "ffffff",
  wood: "a86f4a",
  metal: "b4bed2",
  stone: "c4bbc0",
  lamp: "ffe9a0",
  leaf: "6fbf4e",
  trunk: "7a5646",
  sail: "fffdf4",
  hull: "3f6fb0",
  red: "e8483f",
  white: "fbfbfd",
  dark: "3b3650",
  bloom: "ffb3cd",
  awning: "f4ae42",
  sign: "ffffff",
  beacon: "e8483f",
  silk: "ffffff",
  rail: "cfd9e8",
  house: "fff4e2",
  office: "dfe8f4",
  band: "f4f6fb",
} as const;
type Part = keyof typeof PARTS;
const NAMES = Object.keys(PARTS);
const INKS = Object.values(PARTS).map((ink) => new Vector3(...inkOf(ink)));

/** What roofs and walls and leaves there are beside the first of each. */
const ROOFS = ["d8694e", "c9553f", "4f6f94", "e08a5c", "5d7f86", "b9574a"].map(
  (ink) => new Vector3(...inkOf(ink)),
);
const WALLS = ["fff4e2", "ffe9cf", "f3e0d4", "e8eef4", "ffdccb", "fdf3c9"].map(
  (ink) => new Vector3(...inkOf(ink)),
);
const LEAVES = ["7cc653", "5fae49", "93cf58", "4f9c50", "b3d45e"].map(
  (ink) => new Vector3(...inkOf(ink)),
);

/** What the lights of a town are beside its lamps, and the silks that go up over it. */
const SIGNS = ["ff4f8b", "35d8ff", "ffb02e", "8f6bff", "3df0b4", "ff6a3d"].map(
  (ink) => new Vector3(...inkOf(ink)),
);
const SILKS = ["e5484d", "f2a93b", "2f8fd8", "8a5bd0", "e86aa0", "2fae8f"].map(
  (ink) => new Vector3(...inkOf(ink)),
);

const is = (part: F, name: Part): F => smoothstep(0.5, 0.4, part.sub(NAMES.indexOf(name)).abs());

/** So many copies of a shape, each with its place as the shader has it: where, how large, and how it is turned. */
export function copiesOf(shape: BufferGeometry, count: number) {
  const copies = new InstancedBufferGeometry();
  copies.index = shape.index;
  for (const [name, of] of Object.entries(shape.attributes)) copies.setAttribute(name, of);
  const where = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
  const turned = new InstancedBufferAttribute(new Float32Array(count * 4), 4);
  where.setUsage(DynamicDrawUsage);
  turned.setUsage(DynamicDrawUsage);
  copies.setAttribute("stands", where);
  copies.setAttribute("turned", turned);
  copies.instanceCount = count;
  const [at, turn, size] = [new Vector3(), new Quaternion(), new Vector3()];
  return {
    shape: copies,
    /** Stand the `i`th of them somewhere. */
    put: (i: number, place: Matrix4) => {
      place.decompose(at, turn, size);
      where.setXYZW(i, at.x, at.y, at.z, size.x);
      turned.setXYZW(i, turn.x, turn.y, turn.z, turn.w);
      where.needsUpdate = turned.needsUpdate = true;
    },
  };
}
export type Copies = ReturnType<typeof copiesOf>;

/** What stands where the model has it. */
export function standing({ shape, places }: Thing): Copies {
  const copies = copiesOf(shape, places.length);
  places.forEach((place, i) => copies.put(i, place));
  return copies;
}

/** `v` turned as a copy is. */
function turnedBy(v: V3): V3 {
  const turn = attribute<"vec4">("turned", "vec4");
  const twice = cross(turn.xyz, v).mul(2);
  return v.add(twice.mul(turn.w)).add(cross(turn.xyz, twice));
}

/** Where a copy's points stand. What has leaves moves in the wind. */
function placedAt({ u }: Setting, windy: boolean): V3 {
  const where = attribute<"vec4">("stands", "vec4");
  const own = positionGeometry;
  const sway = windy
    ? sin(u.time.mul(1.3).add(where.x).add(where.z.mul(0.7)))
        .mul(0.03)
        .mul(own.y)
    : float(0);
  return turnedBy(vec3(own.x.add(sway), own.y, own.z).mul(where.w)).add(where.xyz);
}

interface Wall {
  /** Which window, and where on it. */
  readonly on: V2;
  readonly part: F;
  readonly each: F;
}

/** The windows of a wall: how much of a pixel is glass, how much is frame, and how brightly each is lit at night. */
function windows({ on, part, each }: Wall) {
  const cell = floor(on).toVar();
  const at = fract(on).sub(0.5).abs().toVar();
  const soft = fwidth(on).mul(0.5).add(0.001).toVar();
  const broad = is(part, "house").oneMinus().toVar();
  const half = mix(
    vec2(0.28, 0.27),
    mix(vec2(0.41, 0.3), vec2(0.42, 0.42), is(part, "band")),
    broad,
  ).toVar();
  const within = (size: V2): F =>
    smoothstep(size.x.add(soft.x), size.x.sub(soft.x), at.x).mul(
      smoothstep(size.y.add(soft.y), size.y.sub(soft.y), at.y),
    );
  // So far off that several lie in a pixel, they are so much of it.
  const many = smoothstep(0.35, 0.9, soft.x.max(soft.y).mul(2)).toVar();
  const here = is(part, "house").add(is(part, "office")).add(is(part, "band")).toVar();
  const glass = mix(within(half), half.x.mul(half.y).mul(4), many).mul(here).toVar();
  const frame = mix(within(half.add(0.07)), float(0), many)
    .mul(is(part, "house"))
    .toVar();
  // Then two by two they are lit or not, and fewer of them: a tower far off still twinkles.
  const few = floor(on.mul(vec2(0.5, 1)));
  const draw = hash(select(many.greaterThan(0.5), few, cell).add(each.mul(91))).toVar();
  const on_ = step(mix(mix(0.3, 0.45, broad), float(0.64), many), draw);
  return { glass, frame, lit: on_.mul(draw.mul(0.35).add(0.65)), draw };
}

/** Everything of one kind: whether the wind is in it, and how much the lamps of a town are about it. */
export interface Kind {
  readonly windy?: boolean;
  readonly town?: number;
}

function paintOf(
  setting: Setting,
  show: Show,
  { windy, town }: Required<Kind>,
): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial();
  material.fog = false;
  material.positionNode = placedAt(setting, windy);
  const stuff = attribute<"vec3">("_stuff", "vec3");
  const facing = varying(turnedBy(attribute<"vec4">("_face", "vec4").xyz));
  const made = varying(vec3(stuff.x.mul(255), stuff.y, positionGeometry.y));
  const on = varying(attribute<"vec2">("_on", "vec2"));
  // By which copy it is, not by where it stands: some go about.
  const copy = varying(float(instanceIndex));
  const [inks, roofs, walls, leaves, signs, silks] = [INKS, ROOFS, WALLS, LEAVES, SIGNS, SILKS].map(
    (list) => uniformArray<"vec3">(list, "vec3"),
  );
  if (!inks || !roofs || !walls || !leaves || !signs || !silks) {
    throw new Error("a thing is painted from six sets");
  }

  material.colorNode = Fn(() => {
    const point = pointOf(setting);
    const part = made.x.add(0.5).floor().toVar();
    const which = copy.add(0.5).floor().toVar();
    const each = fract(sin(which.add(1).mul(12.99)).mul(4375.5)).toVar();
    const normal = facing.normalize().toVar();
    const draw = (count: number, from: number) => int(fract(each.mul(from)).mul(count - 0.01));
    const base = inks.element(int(part)).toVar();
    base.assign(mix(base, roofs.element(draw(ROOFS.length, 7.3)), is(part, "roof")));
    base.assign(
      mix(
        base,
        walls.element(draw(WALLS.length, 3.7)),
        is(part, "wall").add(is(part, "house")).min(1),
      ),
    );
    base.assign(
      mix(
        base,
        leaves.element(draw(LEAVES.length, 5.1)).mul(on.x.mul(0.22).add(0.86)),
        is(part, "leaf"),
      ),
    );
    const hue = signs.element(int(fract(each.mul(9.1).add(on.x)).mul(SIGNS.length - 0.01)));
    base.assign(mix(base, hue, is(part, "sign")));
    const silk = silks.element(int(which.mod(SILKS.length)));
    base.assign(mix(base, mix(silk, vec3(1, 0.96, 0.88), on.x.mul(0.92)), is(part, "silk")));
    const gloss = is(part, "metal").mul(0.5).toVar();
    const shining = is(part, "lamp").mul(point.light.night.mul(0.8).add(0.2)).toVar();
    const glow = vec3(1, 0.9, 0.62).toVar();
    If(part.greaterThan(NAMES.indexOf("awning") + 0.5), () => {
      const { time } = setting.u;
      const phase = each.add(on.x).mul(TAU);
      const twinkles = sin(time.mul(2.1).add(phase)).mul(0.5).add(0.5).mul(on.y).oneMinus();
      const blinks = pow(sin(time.mul(1.5).add(phase)).mul(0.5).add(0.5), 5);
      // A balloon's fire is let up now and then, and its silk is a lamp while it is.
      const fire = smoothstep(0.1, 0.9, sin(time.mul(0.55).add(phase.mul(3)))).mul(0.55);
      shining.addAssign(is(part, "sign").mul(twinkles).mul(lampsLit(setting, point.light)));
      shining.addAssign(is(part, "beacon").mul(blinks).mul(point.light.night.mul(0.8).add(0.2)));
      shining.addAssign(
        is(part, "silk")
          .mul(fire.add(0.4))
          .mul(on.y.mul(0.5).oneMinus())
          .mul(lampsLit(setting, point.light)),
      );
      glow.assign(mix(glow, base.mul(1.15).add(0.06), is(part, "sign")));
      glow.assign(mix(glow, vec3(1.3, 0.16, 0.1), is(part, "beacon")));
      glow.assign(mix(glow, base.mul(vec3(1.25, 0.95, 0.7)), is(part, "silk")));
    });
    If(part.greaterThan(NAMES.indexOf("rail") + 0.5), () => {
      const { glass, frame, lit: lamp, draw: own } = windows({ on, part, each });
      base.assign(mix(base, inks.element(int(NAMES.indexOf("trim"))), frame));
      base.assign(
        mix(base, inks.element(int(NAMES.indexOf("glass"))).mul(own.mul(0.35).add(0.75)), glass),
      );
      gloss.assign(glass.mul(0.85));
      glow.assign(
        mix(
          mix(vec3(1, 0.6, 0.24), vec3(1, 0.79, 0.46), fract(own.mul(17))),
          mix(vec3(1, 0.93, 0.8), vec3(0.8, 0.93, 1), step(0.5, fract(own.mul(29)))),
          step(is(part, "house").mul(0.1).add(0.84), fract(own.mul(53))),
        ),
      );
      // Here and there a whole tower is lit in one colour.
      const tower = is(part, "office").mul(step(0.7, fract(each.mul(31.7))));
      glow.assign(mix(glow, hue.mul(0.75).add(0.4), tower.mul(0.8)));
      shining.assign(glass.mul(lamp).mul(lampsLit(setting, point.light)).min(1));
    });
    const graze = point.look.dot(normal).negate().clamp(0, 1);
    return show(
      lit(setting, point, {
        base,
        normal,
        open: made.y,
        inside: select(part.equal(NAMES.indexOf("leaf")), graze.mul(3), graze.mul(7)),
        gloss,
        town: float(town),
        foot: smoothstep(1.4, 0, made.z),
        glow: { ink: glow.mul(1.3), much: shining },
        through: is(part, "leaf")
          .add(is(part, "sail"))
          .add(is(part, "silk"))
          .add(is(part, "bloom"))
          .mul(0.45),
      }),
    );
  })();
  return material;
}

/** What puts things in the scene and in the shade: one paint for all of a kind, however many shapes are of it, for a shader is dear to make. */
export function standsIn(setting: Setting, show: Show) {
  const paints = new Map<string, MeshBasicNodeMaterial>();
  const place = placedAt(setting, false);
  return {
    stand: (shape: BufferGeometry, { windy = false, town = 0.7 }: Kind = {}): Mesh => {
      const kind = `${windy} ${town}`;
      const paint = paints.get(kind) ?? paintOf(setting, show, { windy, town });
      paints.set(kind, paint);
      const mesh = new Mesh(shape, paint);
      mesh.frustumCulled = false;
      return mesh;
    },
    /** The same, standing in the light. */
    shading: ({ geometry }: Mesh): Caster => ({ shape: geometry, place }),
  };
}
export type Stands = ReturnType<typeof standsIn>;
