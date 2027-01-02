/**
 * The two lands laid up from their maps (`world.ts`): a mesh of each where the
 * eye can see it, the water that lies on it, and the maps as pictures, so a
 * pixel knows which way the ground faces finer than the mesh does.
 */
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  RGBAFormat,
  UnsignedByteType,
} from "three/webgpu";
import { TAU } from "../scene/math";
import { cross, placed, plus, unit, type Frame, type Xyz } from "./line";
import { FULL, type Chart, type Land, type World } from "./world";

/** How many of a map's columns there are to one of the mesh's. */
const COARSE = 2;
/** Past this far from its rim a land is laid up more coarsely along it too. */
const NEAR = 60;

const read = ({ at, columns }: Chart, row: number, column: number): number =>
  at[row * columns + (((column % columns) + columns) % columns)] ?? 0;

/** Where on the line a place of a land lies. */
function alongOf({ x, way, rim, cap, down }: Land, row: number, column: number): number {
  const past = row < cap ? -read(down, row, column) * FULL.down : (x[row] ?? 0);
  return rim + way * past;
}

/** Every place of a land, three numbers each. */
function placesOf(land: Land, world: World): Float32Array {
  const { rows, columns } = land.out;
  const at = new Float32Array(rows * columns * 3);
  const put = (row: number, column: number, [x, y, z]: Xyz) => {
    const i = (row * columns + column) * 3;
    at[i] = x;
    at[i + 1] = y;
    at[i + 2] = z;
  };
  for (let row = 0; row < rows; row++) {
    const frame = world.line.at(alongOf(land, row, 0));
    for (let column = 0; column < columns; column++) {
      if (read(land.open, row, column) === 0) continue;
      const here = row < land.cap ? world.line.at(alongOf(land, row, column)) : frame;
      const out = read(land.out, row, column) * FULL.out;
      put(row, column, placed(here, (column / columns) * TAU, out));
    }
  }
  return at;
}

/** Which way a land faces at each place, and how much sky it sees there: a picture of it. */
function facingOf(land: Land, at: Float32Array): DataTexture {
  const { rows, columns } = land.out;
  const texels = new Uint8Array(rows * columns * 4);
  const place = (row: number, column: number): Xyz => {
    const i = (row * columns + ((column + columns) % columns)) * 3;
    return [at[i] ?? 0, at[i + 1] ?? 0, at[i + 2] ?? 0];
  };
  const shown = (row: number, column: number) => read(land.open, row, column) > 0;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      if (!shown(row, column)) continue;
      // To whichever of its neighbours are there.
      const before = row > 0 && shown(row - 1, column) ? row - 1 : row;
      const after = row + 1 < rows && shown(row + 1, column) ? row + 1 : row;
      const left = shown(row, column - 1) ? column - 1 : column;
      const right = shown(row, column + 1) ? column + 1 : column;
      const facing = unit(
        cross(
          plus(place(after, column), place(before, column), -1),
          plus(place(row, right), place(row, left), -1),
        ),
      );
      const i = (row * columns + column) * 4;
      for (const k of [0, 1, 2] as const) {
        texels[i + k] = Math.round((facing[k] * -land.way * 0.5 + 0.5) * 255);
      }
      texels[i + 3] = Math.round(read(land.open, row, column) * FULL.share * 255);
    }
  }
  return pictured(texels, rows, columns);
}

/** What colour a land is at each place, and how much a town shines there. */
function inkOf({ ink, glow, out }: Land): DataTexture {
  const { rows, columns } = out;
  const texels = new Uint8Array(rows * columns * 4);
  const coarse = columns / glow.columns;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const i = (row * columns + column) * 4;
      for (const k of [0, 1, 2] as const) texels[i + k] = read(ink[k], row, column);
      texels[i + 3] = read(
        glow,
        Math.min(glow.rows - 1, Math.floor(row / coarse)),
        Math.floor(column / coarse),
      );
    }
  }
  return pictured(texels, rows, columns);
}

function pictured(texels: Uint8Array, rows: number, columns: number): DataTexture {
  const picture = new DataTexture(texels, columns, rows, RGBAFormat, UnsignedByteType);
  // Round the land it has no end.
  picture.wrapS = RepeatWrapping;
  picture.magFilter = LinearFilter;
  picture.minFilter = LinearMipmapLinearFilter;
  picture.generateMipmaps = true;
  picture.anisotropy = 4;
  picture.needsUpdate = true;
  return picture;
}

/** Points laid in rows, joined where the eye can see them. */
function sheet(rows: number, columns: number) {
  const at = new Float32Array(rows * columns * 3);
  const spot = new Float32Array(rows * columns * 3);
  let laid = 0;
  return {
    point: (place: Xyz, told: Xyz) => {
      at.set(place, laid);
      spot.set(told, laid);
      laid += 3;
    },
    /** Join them, each four that `shown` lets through, the way round that faces out. */
    joined: (shown: (row: number, column: number) => boolean, turned: boolean): BufferGeometry => {
      const index = new Uint32Array((rows - 1) * (columns - 1) * 6);
      let joins = 0;
      for (let row = 0; row + 1 < rows; row++) {
        for (let column = 0; column + 1 < columns; column++) {
          if (!shown(row, column)) continue;
          const a = row * columns + column;
          const [b, c, d] = [a + 1, a + columns, a + columns + 1];
          index.set(turned ? [a, c, b, b, c, d] : [a, b, c, b, d, c], joins);
          joins += 6;
        }
      }
      const shape = new BufferGeometry();
      shape.setAttribute("position", new BufferAttribute(at, 3));
      shape.setAttribute("spot", new BufferAttribute(spot, 3));
      shape.setIndex(new BufferAttribute(index.slice(0, joins), 1));
      return shape;
    },
  };
}

/** Whether all four corners from one on are so. */
function four(
  among: readonly number[],
  row: number,
  column: number,
  so: (row: number, column: number) => boolean,
): boolean {
  const [near, far] = [among[row] ?? 0, among[row + 1] ?? 0];
  return so(near, column) && so(near, column + 1) && so(far, column) && so(far, column + 1);
}

/** A land to be drawn: its ground, the water on it, and its pictures. */
export interface Ground {
  /** Each point told where it is on the maps (round, along), and how far it lies over the water. */
  readonly ground: BufferGeometry;
  /** Each point told where it is on the maps, and how deep the water is. */
  readonly water: BufferGeometry;
  readonly facing: DataTexture;
  readonly ink: DataTexture;
}

export function groundOf(land: Land, world: World): Ground {
  const { rows, columns } = land.out;
  const at = placesOf(land, world);
  const kept: number[] = [];
  for (let row = 0; row < rows; row++) {
    if (row < land.cap || (land.x[row] ?? 0) < NEAR || (row - land.cap) % 2 === 0) kept.push(row);
  }
  const across = columns / COARSE + 1;
  const ground = sheet(kept.length, across);
  const wet = kept.filter((row) => row >= land.cap);
  const water = sheet(wet.length, across);
  const high = (row: number, column: number) =>
    read(land.out, row, column * COARSE) * FULL.out - world.water;
  const seen = (row: number, column: number) => read(land.open, row, column * COARSE) > 0;
  const told = (row: number, column: number, much: number) =>
    [(column * COARSE) / columns, (row + 0.5) / rows, much] as const;
  for (const row of kept) {
    for (let column = 0; column < across; column++) {
      const i = (row * columns + ((column * COARSE) % columns)) * 3;
      const place: Xyz = [at[i] ?? 0, at[i + 1] ?? 0, at[i + 2] ?? 0];
      ground.point(place, told(row, column, high(row, column)));
    }
  }
  for (const row of wet) {
    const frame = world.line.at(alongOf(land, row, 0));
    for (let column = 0; column < across; column++) {
      const round = ((column * COARSE) / columns) * TAU;
      water.point(placed(frame, round, world.water), told(row, column, -high(row, column)));
    }
  }
  return {
    ground: ground.joined((row, column) => four(kept, row, column, seen), land.way < 0),
    water: water.joined(
      (row, column) =>
        four(wet, row, column, (r, c) => seen(r, c) && high(r, c) > -DEEPEST) &&
        !four(wet, row, column, (r, c) => high(r, c) > 0.12),
      land.way < 0,
    ),
    facing: facingOf(land, at),
    ink: inkOf(land),
  };
}

/** As deep as any water is; where the ground is lower still the land has drawn in to the line, and there is none. */
const DEEPEST = 2.5;

/** How many steps the falls are laid in, down and round. */
const FALLS = { down: 64, round: 160 } as const;
/** How far over its rim the water has come when it reaches the line. */
const REACH = 6.5;

/** The sea going over its rim: from all round it falls in to the line, each point told how far round it is, how far down (0 to 1), and how far out. */
export function fallsOf(world: Pick<World, "line" | "rims" | "water">): BufferGeometry {
  const { down, round } = FALLS;
  const falls = sheet(down + 1, round + 1);
  for (let row = 0; row <= down; row++) {
    const fallen = row / down;
    // What goes over level falls the faster the farther it has gone.
    const over = REACH * fallen ** 0.56;
    const out = 0.2 + (world.water - 0.21) * Math.max(0, 1 - (over / REACH) ** 2.1) ** 0.8;
    // It begins a little under the sea it comes from, so nothing shows between the two.
    const frame: Frame = world.line.at(world.rims[0] - 0.5 + over);
    for (let column = 0; column <= round; column++) {
      const turn = (column / round) * TAU;
      falls.point(placed(frame, turn, out), [column / round, fallen, out]);
    }
  }
  return falls.joined(() => true, false);
}
