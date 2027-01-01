/**
 * The platform and the line, drawn as an animator draws a cel: flat shapes
 * one over another, each given by its distance field, so every edge is clean
 * at any size. What a cel lacks, a side to be lit, each shape brings with it:
 * it knows which way its outline lies, so its rim leans that way and the one
 * painter (`painter.ts`) lights it from the sun's side and from the sky's.
 */
import {
  abs,
  clamp,
  float,
  length,
  max,
  mix,
  select,
  sign,
  smoothstep,
  step,
  vec2,
  vec3,
} from "three/tsl";
import type { F, V2, V3 } from "./air";

/** How far a point is from a shape's outline (inside, less than 0), and which way the outline lies from it. */
export type Shape = V3;
const shape = (off: F, way: V2): Shape => vec3(off, way.x, way.y);

/** A shape that lies flat to its edge: no side of it turns to a light. */
export const flat = (off: F): Shape => vec3(off, 0, 0);

/** A box about (x, y), `w` and `h` either side. */
export function box(p: V2, x: number, y: number, w: number, h: number): Shape {
  const from = p.sub(vec2(x, y)).toVar();
  const q = abs(from).sub(vec2(w, h)).toVar();
  const out = max(q, vec2(0, 0)).toVar();
  const far = length(out).toVar();
  const nearest = select(q.x.greaterThan(q.y), vec2(1, 0), vec2(0, 1));
  const way = select(far.greaterThan(1e-5), out.div(max(far, 1e-5)), nearest);
  return shape(far.add(max(q.x, q.y).min(0)), way.mul(sign(from)));
}

type Point = readonly [F | number, F | number];
const number = (v: F | number): F => (typeof v === "number" ? float(v) : v);
const point = ([x, y]: Point): V2 => vec2(number(x), number(y));

const round = (from: V2, radius: number): Shape => {
  const q = from.toVar();
  const far = length(q).toVar();
  return shape(far.sub(radius), q.div(max(far, 1e-5)));
};

/** A stroke with round ends. */
export function stroke(p: V2, from: Point, to: Point, radius: number): Shape {
  const a = point(from).toVar();
  const along = point(to).sub(a).toVar();
  const q = p.sub(a).toVar();
  return round(q.sub(along.mul(clamp(q.dot(along).div(along.dot(along)), 0, 1))), radius);
}

export const disc = (p: V2, x: number, y: number, radius: number): Shape =>
  round(p.sub(vec2(x, y)), radius);

/** Every shape in one: at each point, the nearest. */
export const all = (first: Shape, ...rest: readonly Shape[]): Shape =>
  rest.reduce((a, b) => {
    const [one, other] = [a.toVar(), b.toVar()];
    return select(one.x.lessThan(other.x), one, other);
  }, first);

/** `of`, its outline `by` farther out. */
export const grown = (of: Shape, by: F | number): Shape => of.sub(vec3(number(by), 0, 0));

/** `of` while `here` is 1, and nowhere while it is 0. */
export const only = (of: Shape, here: F): Shape => of.add(vec3(step(here, 0.5).mul(1e3), 0, 0));

/** So far in from any outline that no rim reaches it. */
const DEEP = 1e3;

/** A cel as it is painted: its colour, which way each shape's edge leans, what shines of itself, and how much is there. */
export function cel(soft: F) {
  const ink = vec3(0, 0, 0).toVar();
  const lean = vec2(0, 0).toVar();
  const glow = vec3(0, 0, 0).toVar();
  const cover = float(0).toVar();
  const deep = float(DEEP).toVar();
  const over = (off: F) => smoothstep(soft, soft.negate(), off);
  return {
    ink,
    glow,
    cover,
    /** How far in from its shape's outline a point is, in the card's own units. */
    deep,
    /**
     * Lay a shape over what is there; `turns` how far in from its edge it
     * turns (0, flat to the edge), and `fine` how many times thinner its rims
     * are than a big thing's, or they would cover something small whole.
     */
    put: (of: Shape, colour: V3, turns = 0, fine = 1) => {
      const d = of.toVar();
      const on = over(d.x).toVar();
      ink.assign(mix(ink, colour, on));
      glow.mulAssign(on.oneMinus());
      cover.assign(max(cover, on));
      const turned = turns === 0 ? float(0) : smoothstep(-turns, 0, d.x);
      lean.assign(mix(lean, d.yz.mul(turned).mul(0.96), on));
      deep.assign(mix(deep, turns === 0 ? float(DEEP) : d.x.negate().max(0).mul(fine), on));
    },
    /** Light of its own, over what is there. */
    shine: (of: Shape, colour: V3) => {
      glow.assign(mix(glow, colour, over(of.x)));
    },
    /** Which way it faces, in the card's own plane and out of it. */
    facing: () => vec3(lean, max(float(1).sub(lean.dot(lean)), 0.02).sqrt()),
  };
}

/**
 * Someone, feet at the origin, facing along +x: what they wear at a point and
 * how far it is. `sit` 0 standing and 1 seated, `stride` how far their feet
 * are apart as they walk, `look` how far the head is bowed, `long` whether
 * their hair is.
 */
export function person(
  p: V2,
  {
    sit,
    stride,
    look,
    long,
  }: { readonly sit: F; readonly stride: F; readonly look: F; readonly long: boolean },
) {
  const hip = mix(0.86, 0.5, sit).toVar();
  const back = stroke(p, [-0.02, hip], [0, hip.add(0.52)], 0.125);
  const head = round(
    p.sub(vec2(look.mul(0.03).add(0.03), hip.add(0.83))).mul(vec2(1, 0.92)),
    0.125,
  );
  const standing = all(
    stroke(p, [-0.03, hip], [stride.negate().sub(0.06), 0.05], 0.066),
    stroke(p, [0.03, hip], [stride.add(0.06), 0.05], 0.066),
  );
  const seated = all(
    stroke(p, [0, hip], [0.42, hip.sub(0.02)], 0.074),
    stroke(p, [0.42, hip.sub(0.02)], [0.46, 0.06], 0.06),
  );
  const arm = stroke(p, [-0.01, hip.add(0.48)], [mix(0.05, 0.25, sit), hip.add(0.02)], 0.048);
  return {
    coat: all(back, arm),
    legs: mix(standing, seated, sit),
    head,
    hair: long
      ? stroke(p, [-0.02, hip.add(0.88)], [-0.1, hip.add(0.42)], 0.1)
      : round(p.sub(vec2(-0.01, hip.add(0.9))), 0.122),
  };
}
