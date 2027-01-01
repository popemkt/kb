/**
 * Solid things, moulded from slabs, rods and balls into one mesh. Each face
 * knows how wide and high it is and where on it a point lies, so the painter
 * finds its edges: an edge turns over a little and takes a rim, and a cel
 * draws its line along it. A rod knows its own middle, so that far off it is
 * never drawn thinner than a pixel (`solid.ts`).
 */
import { BufferGeometry, Float32BufferAttribute } from "three/webgpu";
import { inkOf } from "../open-sky/ink";

export type Vec = readonly [x: number, y: number, z: number];

/** What a face is made of: its colour, and what is drawn on it (`0`, nothing). */
export interface Stuff {
  readonly ink: string;
  readonly kind?: number;
}

/** A side that has no edge: it goes round. */
const ROUND = 1e3;

const plus = (a: Vec, b: Vec, by = 1): Vec => [
  a[0] + b[0] * by,
  a[1] + b[1] * by,
  a[2] + b[2] * by,
];
const times = (a: Vec, by: number): Vec => [a[0] * by, a[1] * by, a[2] * by];
const size = (a: Vec) => Math.hypot(...a);
const unit = (a: Vec): Vec => times(a, 1 / (size(a) || 1));
const across = (a: Vec, b: Vec): Vec => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

interface Corner {
  readonly at: Vec;
  readonly normal: Vec;
  /** Which way the face's own first side runs. */
  readonly along: Vec;
  /** Where on the face this is, and its half width and height (a width less than 0: a disc's radius). */
  readonly face: readonly [number, number, number, number];
  /** The middle of a rod here, and its radius (0, no rod; less, the middle of a piece that can let go). */
  readonly core?: readonly [number, number, number, number];
}

interface RodOptions {
  readonly sides?: number;
  /** What closes its ends; they are left open unless it says. */
  readonly caps?: Stuff;
  /** Whether it ends where it ends, or is a piece of something longer, with no edge there. */
  readonly whole?: boolean;
}

/** The sides of a slab that are made of something else than the rest. */
type Sides = Partial<Record<"front" | "back" | "left" | "right" | "top" | "under", Stuff>>;

/** The mesh as it is laid up: strips of corners, flat faces, and what may let go. */
function layUp() {
  const position: number[] = [];
  const normal: number[] = [];
  const along: number[] = [];
  const face: number[] = [];
  const stuff: number[] = [];
  const core: number[] = [];
  const index: number[] = [];

  /** What is being made as a piece of its own: its middle. */
  let piece: Vec | null = null;

  /** Corners as a strip of pairs, each pair joined to the next. */
  const strip = (corners: readonly Corner[], { ink, kind = 0 }: Stuff) => {
    const first = position.length / 3;
    const paint = [...inkOf(ink), kind];
    for (const corner of corners) {
      position.push(...corner.at);
      normal.push(...corner.normal);
      along.push(...corner.along);
      face.push(...corner.face);
      stuff.push(...paint);
      core.push(...(corner.core ?? (piece ? [...piece, -1] : [...corner.at, 0])));
    }
    for (let i = first; i + 3 < first + corners.length; i += 2) {
      index.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
    }
  };

  /** A flat face about `at`, `u` and `v` its half sides; it faces `u` × `v`. */
  const quad = (at: Vec, u: Vec, v: Vec, of: Stuff) => {
    const way = unit(across(u, v));
    const [w, h] = [size(u), size(v)];
    strip(
      (
        [
          [1, -1],
          [1, 1],
          [-1, -1],
          [-1, 1],
        ] as const
      ).map(([x, y]) => ({
        at: plus(plus(at, u, x), v, y),
        normal: way,
        along: unit(u),
        face: [x * w, y * h, w, h] as const,
      })),
      of,
    );
  };

  return {
    /** Make something as a piece that can let go of the rest (`seam.ts`), about its own middle. */
    loose: (middle: Vec, make: () => void) => {
      piece = middle;
      make();
      piece = null;
    },
    strip,
    quad,
    /** All of it, as one mesh's geometry. */
    geometry: () => {
      const made = new BufferGeometry();
      const put = (name: string, values: number[], each: number) =>
        made.setAttribute(name, new Float32BufferAttribute(values, each));
      put("position", position, 3);
      put("normal", normal, 3);
      put("along", along, 3);
      put("face", face, 4);
      put("stuff", stuff, 4);
      put("core", core, 4);
      made.setIndex(index);
      return made;
    },
  };
}
type Sheet = ReturnType<typeof layUp>;

/** What is flat or nearly: slabs, and skins over rows of points. */
function slabs({ strip, quad }: Sheet) {
  /** A slab about `at`, by its three half sides. */
  const slab = (at: Vec, [a, b, c]: readonly [Vec, Vec, Vec], of: Stuff, sides: Sides = {}) => {
    quad(plus(at, c), a, b, sides.front ?? of);
    quad(plus(at, c, -1), times(a, -1), b, sides.back ?? of);
    quad(plus(at, a), times(c, -1), b, sides.right ?? of);
    quad(plus(at, a, -1), c, b, sides.left ?? of);
    quad(plus(at, b), a, times(c, -1), sides.top ?? of);
    quad(plus(at, b, -1), a, c, sides.under ?? of);
  };

  return {
    slab,
    /** A rounded skin over rows of points, each row as long as the next: smooth all over, with no edge of its own. It faces from row to row × along them. */
    skin: (rows: readonly (readonly Vec[])[], of: Stuff) => {
      const at = (i: number, k: number): Vec => {
        const row = rows[Math.min(Math.max(i, 0), rows.length - 1)] ?? [];
        return row[Math.min(Math.max(k, 0), row.length - 1)] ?? [0, 0, 0];
      };
      const corner = (i: number, k: number): Corner => {
        const way = plus(at(i, k + 1), at(i, k - 1), -1);
        return {
          at: at(i, k),
          normal: unit(across(plus(at(i + 1, k), at(i - 1, k), -1), way)),
          along: unit(way),
          face: [0, 0, ROUND, ROUND],
        };
      };
      for (let i = 0; i + 1 < rows.length; i++) {
        strip(
          (rows[i] ?? []).flatMap((_, k) => [corner(i, k), corner(i + 1, k)]),
          of,
        );
      }
    },
    /** A slab that stands straight, by its half width, height and depth. */
    box: (at: Vec, [w, h, d]: Vec, of: Stuff, sides?: Sides) =>
      slab(
        at,
        [
          [w, 0, 0],
          [0, h, 0],
          [0, 0, d],
        ],
        of,
        sides,
      ),
    /**
     * A slab bent along a line in the plane of the picture: so thick, and
     * `deep` to the front and back of `z`.
     */
    bent: (
      line: readonly (readonly [x: number, y: number])[],
      z: number,
      { thick, deep }: { readonly thick: number; readonly deep: number },
      of: Stuff,
      { top = of, under = of }: { readonly top?: Stuff; readonly under?: Stuff } = {},
    ) => {
      const far = [0];
      for (const [i, [x, y]] of line.entries()) {
        const before = line[i - 1];
        if (before) far.push((far.at(-1) ?? 0) + Math.hypot(x - before[0], y - before[1]));
      }
      const long = (far.at(-1) ?? 0) / 2;
      const places = line.map(([x, y], i) => {
        const [a, b] = [
          line[Math.max(0, i - 1)] ?? [x, y],
          line[Math.min(line.length - 1, i + 1)] ?? [x, y],
        ];
        const way = unit([b[0] - a[0], b[1] - a[1], 0]);
        const out: Vec = [-way[1], way[0], 0];
        return { at: [x, y, z] as Vec, way, out, on: (far[i] ?? 0) - long };
      });
      for (const [side, skin] of [
        [1, top],
        [-1, under],
      ] as const) {
        strip(
          places.flatMap(({ at, way, out, on }) =>
            [side, -side].map((end) => ({
              at: plus(plus(at, out, side * thick), [0, 0, 1], end * deep),
              normal: times(out, side),
              along: way,
              face: [on, end * deep, long, deep] as const,
            })),
          ),
          skin,
        );
        strip(
          places.flatMap(({ at, way, out, on }) =>
            [side, -side].map((end) => ({
              at: plus(plus(at, out, -end * thick), [0, 0, 1], side * deep),
              normal: [0, 0, side] as Vec,
              along: way,
              face: [on, -end * thick, long, thick] as const,
            })),
          ),
          of,
        );
      }
      for (const [end, side] of [
        [places[0], -1],
        [places.at(-1), 1],
      ] as const) {
        if (end) quad(end.at, [0, 0, -side * deep], times(end.out, thick), of);
      }
    },
  };
}

/** Rods, and lines of them. */
function rodded({ strip }: Sheet) {
  const rods = {
    /** A round rod from one end to the other, its ends closed with `caps`. */
    rod: (
      from: Vec,
      to: Vec,
      radius: number,
      of: Stuff,
      { sides = 8, caps, whole = true }: RodOptions = {},
    ) => {
      const way = unit(plus(to, from, -1));
      const half = size(plus(to, from, -1)) / 2;
      const u = unit(across(Math.abs(way[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0], way));
      const v = across(way, u);
      const corners: Corner[] = [];
      for (let i = 0; i <= sides; i++) {
        const turn = (i / sides) * Math.PI * 2;
        const out = plus(times(u, Math.cos(turn)), v, Math.sin(turn));
        const round = plus(times(u, -Math.sin(turn)), v, Math.cos(turn));
        for (const [end, side] of [
          [to, 1],
          [from, -1],
        ] as const) {
          corners.push({
            at: plus(end, out, radius),
            normal: out,
            along: round,
            face: whole ? [0, side * half, ROUND, half] : [0, 0, ROUND, ROUND],
            core: [...end, radius],
          });
        }
      }
      strip(corners, of);
      if (!caps) return;
      for (const [end, side] of [
        [to, 1],
        [from, -1],
      ] as const) {
        const fan: Corner[] = [];
        for (let i = 0; i <= sides; i++) {
          // Across from one side to the other, so a strip closes the disc.
          const turn = (i % 2 === 0 ? i : -i - 1) * (Math.PI / (sides + 1)) * side;
          const [x, y] = [Math.cos(turn), Math.sin(turn)];
          fan.push({
            at: plus(plus(end, u, x * radius), v, y * radius),
            normal: times(way, side),
            along: u,
            face: [x * radius, y * radius, -radius, radius],
          });
        }
        strip(fan, caps);
      }
    },
  };
  return {
    ...rods,
    /** A rod along a line through so many points. */
    pipe: (line: readonly Vec[], radius: number, of: Stuff) => {
      for (const [i, to] of line.entries()) {
        const from = line[i - 1];
        if (from) rods.rod(from, to, radius, of, { whole: false });
      }
    },
  };
}

/** Balls and hoops. */
function rounds({ strip }: Sheet) {
  return {
    /** A ball, or an egg of three half sizes. */
    ball: (at: Vec, [w, h, d]: Vec, of: Stuff, steps = 8) => {
      for (let i = 0; i < steps; i++) {
        const corners: Corner[] = [];
        for (let j = 0; j <= steps * 2; j++) {
          const turn = (j / (steps * 2)) * Math.PI * 2;
          for (const k of [i, i + 1]) {
            const rise = (k / steps - 0.5) * Math.PI;
            const out: Vec = [
              Math.cos(rise) * Math.cos(turn),
              Math.sin(rise),
              Math.cos(rise) * Math.sin(turn),
            ];
            corners.push({
              at: plus(at, [out[0] * w, out[1] * h, out[2] * d]),
              normal: unit([out[0] / w, out[1] / h, out[2] / d]),
              along: [-Math.sin(turn), 0, Math.cos(turn)],
              face: [0, 0, ROUND, ROUND],
            });
          }
        }
        strip(corners, of);
      }
    },
    /** A hoop standing across the view, its tube `tube` thick, in two stuffs by quarters. */
    hoop: (at: Vec, radius: number, tube: number, ofs: readonly [Stuff, Stuff]) => {
      const quarter = 6;
      for (let q = 0; q < 8; q++) {
        for (let s = 0; s < 8; s++) {
          const corners: Corner[] = [];
          for (let i = 0; i <= quarter; i++) {
            const turn = ((q + i / quarter) * Math.PI) / 4;
            const out: Vec = [Math.cos(turn), Math.sin(turn), 0];
            for (const k of [s, s + 1]) {
              const round = (k / 8) * Math.PI * 2;
              const way = plus(times(out, Math.cos(round)), [0, 0, 1], Math.sin(round));
              corners.push({
                at: plus(plus(at, out, radius), way, tube),
                normal: way,
                along: [-Math.sin(turn), Math.cos(turn), 0],
                face: [0, 0, ROUND, ROUND],
              });
            }
          }
          strip(corners, ofs[q % 2 === 0 ? 0 : 1]);
        }
      }
    },
  };
}

export function mould() {
  const sheet = layUp();
  return { ...sheet, ...slabs(sheet), ...rodded(sheet), ...rounds(sheet) };
}
export type Mould = ReturnType<typeof mould>;
