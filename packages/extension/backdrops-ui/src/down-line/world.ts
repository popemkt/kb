/**
 * The world that stands still, as it was made in Blender (`blender/`, which
 * writes `line.glb`): what stands on the land, each thing once and where every
 * copy of it stands; the two lands as maps, told place by place how far out
 * they lie, what colour they are and how much sky they see; and the ways that
 * run through it, the line's own and the two railways'.
 */
import { Option, Schema } from "effect";
import { InstancedMesh, Mesh, type BufferGeometry, type Matrix4 } from "three/webgpu";
import type { GLTF } from "three/addons/loaders/GLTFLoader.js";
import { readModel } from "../gpu/model";
import worldUrl from "./line.glb?url&inline";
import { wayOf, type Way } from "./line";

const Numbers = Schema.Struct({ view: Schema.Number, shape: Schema.Array(Schema.Number) });
const Packed = Schema.Struct({ ...Numbers.fields, wide: Schema.Boolean });
const Side = Schema.Struct({
  way: Schema.Number,
  cap: Schema.Number,
  x: Numbers,
  r: Packed,
  ink: Schema.Tuple([Packed, Packed, Packed]),
  open: Packed,
  glow: Packed,
  down: Packed,
});
/** What the model says beside its meshes. */
const Beside = Schema.Struct({
  water: Schema.Number,
  line: Schema.Struct({
    rim: Schema.Tuple([Schema.Number, Schema.Number]),
    step: Schema.Number,
    at: Numbers,
  }),
  sides: Schema.Tuple([Side, Side]),
  rails: Schema.Struct({ upper: Numbers, under: Numbers }),
});

/** A map of numbers over a land: a row for each place along it, each row once round it. */
export interface Chart {
  readonly rows: number;
  readonly columns: number;
  readonly at: Uint16Array | Uint8Array;
}

/** One of the two lands: from where it ends in a slope to the line, over its rim, and on along the belt. */
export interface Land {
  /** Which way along the line it goes from its rim. */
  readonly way: number;
  readonly rim: number;
  /** How many of its rows lie on the slope, before the rim. */
  readonly cap: number;
  /** How far past its rim each row is; less than nothing, on the slope. */
  readonly x: Float32Array;
  /** How far out it lies, and on the slope how far before its rim. */
  readonly out: Chart;
  readonly down: Chart;
  readonly ink: readonly [Chart, Chart, Chart];
  readonly open: Chart;
  /** How much a town about it shines at night, told more coarsely. */
  readonly glow: Chart;
}

/** What a map's numbers stand for at their fullest: how far out (units), and how far before the rim. */
export const FULL = { out: 30 / 65535, down: 10 / 65535, share: 1 / 252 } as const;

/** One kind of thing, and where each copy of it stands. */
export interface Thing {
  readonly name: string;
  readonly shape: BufferGeometry;
  readonly places: readonly Matrix4[];
}

export interface World {
  readonly things: ReadonlyMap<string, Thing>;
  readonly lands: readonly [Land, Land];
  readonly line: Way;
  /** Where on the line the sea goes over its rim, and where the land begins again. */
  readonly rims: readonly [sea: number, land: number];
  readonly rails: { readonly upper: Way; readonly under: Way };
  /** How far from the line the water lies. */
  readonly water: number;
}

/** How far apart the railways' places are. */
const RAIL_STEP = 0.5;

/** A map as it was before it was squeezed: each row was told by how it differs along itself, high bytes before low. */
async function chart(bytes: ArrayBuffer, { shape, wide }: typeof Packed.Type): Promise<Chart> {
  const [rows = 0, columns = 0] = shape;
  const squeezed = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"));
  const raw = new Uint8Array(await new Response(squeezed).arrayBuffer());
  const count = rows * columns;
  const at = wide ? new Uint16Array(count) : new Uint8Array(count);
  for (let row = 0; row < rows; row++) {
    let sum = 0;
    for (let i = row * columns; i < (row + 1) * columns; i++) {
      sum += wide ? ((raw[i] ?? 0) << 8) + (raw[i + count] ?? 0) : (raw[i] ?? 0);
      at[i] = sum;
    }
  }
  return { rows, columns, at };
}

function thingsOf({ scene }: GLTF): ReadonlyMap<string, Thing> {
  const things = new Map<string, Thing>();
  for (const mesh of scene.children) {
    if (!(mesh instanceof Mesh)) continue;
    // Only the shape is kept: `stand.ts` paints it.
    for (const material of [mesh.material].flat()) material.dispose();
    const places: Matrix4[] = [];
    if (mesh instanceof InstancedMesh) {
      for (let i = 0; i < mesh.count; i++) {
        const place = mesh.matrix.clone();
        mesh.getMatrixAt(i, place);
        places.push(place);
      }
      mesh.dispose();
    }
    things.set(mesh.name, { name: mesh.name, shape: mesh.geometry, places });
  }
  return things;
}

export async function loadWorld(): Promise<World> {
  const model = await readModel(worldUrl);
  const { water, line, sides, rails } = Option.getOrThrow(
    Schema.decodeUnknownOption(Beside)(model.parser.json.extras),
  );
  const bytes = async (view: number): Promise<ArrayBuffer> => {
    const found: unknown = await model.parser.getDependency("bufferView", view);
    if (!(found instanceof ArrayBuffer)) throw new Error(`The model has no numbers at ${view}`);
    return found;
  };
  const numbers = async ({ view }: typeof Numbers.Type) => new Float32Array(await bytes(view));
  const map = async (packed: typeof Packed.Type) => chart(await bytes(packed.view), packed);
  const landOf = async (side: typeof Side.Type, rim: number): Promise<Land> => {
    const [x, out, down, red, green, blue, open, glow] = await Promise.all([
      numbers(side.x),
      map(side.r),
      map(side.down),
      map(side.ink[0]),
      map(side.ink[1]),
      map(side.ink[2]),
      map(side.open),
      map(side.glow),
    ]);
    return { way: side.way, rim, cap: side.cap, x, out, down, ink: [red, green, blue], open, glow };
  };
  const [lands, along, upper, under] = await Promise.all([
    Promise.all([landOf(sides[0], line.rim[0]), landOf(sides[1], line.rim[1])]),
    numbers(line.at),
    numbers(rails.upper),
    numbers(rails.under),
  ]);
  return {
    things: thingsOf(model),
    lands,
    line: wayOf(along, line.step, true),
    rims: line.rim,
    rails: { upper: wayOf(upper, RAIL_STEP, false), under: wayOf(under, RAIL_STEP, false) },
    water,
  };
}
