/**
 * The bare line as a string: it is plucked where the hand finds it, and swings
 * from there as any string does; and it carries light, sent from either land
 * to the other, or both ways from where it was plucked.
 */
import { Vector4 } from "three/webgpu";
import type { View } from "../open-sky/easel";
import { clamp, lerp } from "../scene/math";
import type { Xyz } from "./line";
import type { World } from "./world";

/** How many lights can be on their way along it at once, and how fast they go. */
export const SENT = 6;
const PACE = 17;
/** How many places along it the hand is looked for from. */
const LOOKED = 24;
/** How far off the hand may be and still move it half as much: a fraction of the depth. */
const OFF = 0.07;

/** What the string is strung on. */
type Strings = Pick<World, "line" | "rims">;

/** A place in the view, as `seenAt` has it. */
interface Seen {
  readonly x: number;
  readonly y: number;
}

/** Where a place is seen from the eye; null behind it. */
export function seenFrom({ eye }: Pick<View, "eye">, at: Xyz): Seen | null {
  const deep = eye.z - at[2];
  return deep > 0.5 ? { x: (at[0] - eye.x) / deep, y: (at[1] - eye.y) / deep } : null;
}

/** Where along the line (0 to 1, rim to rim) it is nearest to a place in the view, and how far over that place lies. */
function nearest({ line, rims }: Strings, view: Pick<View, "eye">, to: Seen) {
  const places = Array.from({ length: LOOKED + 1 }, (_, i) =>
    seenFrom(view, line.at(lerp(rims[0], rims[1], i / LOOKED)).at),
  );
  let found = { share: 0.5, over: Infinity };
  for (let i = 0; i < LOOKED; i++) {
    const [a, b] = [places[i], places[i + 1]];
    if (!a || !b) continue;
    const [x, y] = [b.x - a.x, b.y - a.y];
    const long = Math.hypot(x, y) || 1;
    const t = clamp(((to.x - a.x) * x + (to.y - a.y) * y) / (long * long), 0, 1);
    const off = Math.hypot(to.x - a.x - x * t, to.y - a.y - y * t);
    if (off < Math.abs(found.over)) {
      const side = x * (to.y - a.y) - y * (to.x - a.x);
      found = { share: (i + t) / LOOKED, over: side < 0 ? -off : off };
    }
  }
  return found;
}

export function stringOf(world: Strings) {
  const [first, last] = world.rims;
  /** Each light on its way: how far along, which way, and how bright. */
  const sent = Array.from({ length: SENT }, () => new Vector4(-1e4, 1, 0, 0));
  /** Where it was plucked (0 to 1), how long ago, and how far it was pulled. */
  const pluck = new Vector4(0.5, 1e3, 0, 0);
  let next = 0;
  let before: number | null = null;

  const send = (from: number, way: 1 | -1, bright: number) => {
    sent[next]?.set(from, way, bright, 0);
    next = (next + 1) % SENT;
  };
  const pull = (share: number, far: number) => {
    // What still swings is not cut short by a softer touch.
    const left = pluck.z * Math.exp(-pluck.y);
    if (Math.abs(far) > Math.abs(left) * 0.6) pluck.set(clamp(share, 0.06, 0.94), 0, far, 0);
  };
  return {
    sent,
    pluck,
    /** A light goes from one land to the other: over to the near one, or back from it. */
    send: (way: 1 | -1, bright: number) => send(way > 0 ? first - 2 : last + 2, way, bright),
    /** A press finds it from anywhere, the more the nearer. */
    press: (view: Pick<View, "eye">, to: Seen) => {
      const { share, over } = nearest(world, view, to);
      const much = 1 / (1 + (over / OFF) ** 2);
      pull(share, (over < 0 ? -1 : 1) * (0.25 + 0.75 * much));
      for (const way of [1, -1] as const) {
        send(lerp(first, last, share), way, 0.35 + 0.65 * much);
      }
    },
    /** A pointer that goes across it takes it along a little. */
    pass: (view: Pick<View, "eye">, to: Seen | null, hard: number) => {
      const here = to && nearest(world, view, to);
      if (here && before !== null && here.over * before < 0 && hard > 0) {
        pull(here.share, clamp((here.over - before) * 9, -0.45, 0.45) * hard);
        for (const way of [1, -1] as const) {
          send(lerp(first, last, here.share), way, 0.3 * hard);
        }
      }
      before = here && Math.abs(here.over) < OFF * 2 ? here.over : null;
    },
    advance: (dt: number) => {
      pluck.y += dt;
      for (const one of sent) {
        one.x += one.y * PACE * dt;
        if (one.x < first - 30 || one.x > last + 30) one.z = 0;
      }
    },
  };
}
export type Strung = ReturnType<typeof stringOf>;
