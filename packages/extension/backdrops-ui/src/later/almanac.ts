/**
 * What is going on at each hour that can be seen. Through the rings one looks
 * into a handful of hours at once, and every one of them is reckoned here
 * once a frame, in numbers: where the train is, who is on the deck and how
 * they hold themselves. A shader looks it up by the hour its point is seen at
 * (`nthOf`), and reckons nothing itself.
 */
import { int, uniformArray } from "three/tsl";
import { Vector4 } from "three/webgpu";
import { angleDelta, clamp, lerp, smoothstep } from "../scene/math";
import type { F, V4 } from "./air";
import { WHO, type Someone } from "./clock";
import { BUILD, NECK, posture, type Limb, type Posture } from "./posture";
import { lineAt, type Line } from "./timetable";

/** So many hours back can be seen at once, and so many on, through the standing rings; and all of them again past the keeper. */
const SEEN = { back: 1, on: 8 } as const;
const EACH = SEEN.back + SEEN.on + 1;
/** How many hours that makes. */
const COUNT = EACH * 2;

/** The number of an hour `rings` on through the standing rings, and `keepers` through the keeper. */
export const nthOf = (rings: F, keepers: F): F =>
  rings.clamp(-SEEN.back, SEEN.on).add(SEEN.back).add(keepers.clamp(0, 1).mul(EACH));

/** The numbers of the hours from `back` ago to `on` from now, and of those again past the keeper: what is drawn once for each of them asks by its instance. */
export const hoursAbout = (back: number, on: number) => {
  const each = back + on + 1;
  return {
    count: each * 2,
    nth: (instance: F): F =>
      instance
        .mod(each)
        .add(SEEN.back - back)
        .add(instance.div(each).floor().mul(EACH)),
  };
};

type Who = keyof typeof WHO;
const BOTH = ["her", "him"] as const satisfies readonly Who[];

/** What is kept of somebody, four numbers to a row. */
const ROWS = [
  "spot",
  "facing",
  "legA",
  "legB",
  "armA",
  "armB",
  "feet",
  "trunk",
  "head",
  "more",
  "load",
] as const;
type Row = (typeof ROWS)[number];

/** As far as they can be from each other and still look round. */
const NEARBY = { from: 4, to: 2.5 } as const;

/** Which way someone's head is turned from their body: about, rather to where they can be seen from, and now and then to the other, if they are by. */
function glanceOf(who: Someone, other: Someone, time: number): number {
  const [dx, dz] = [other.place[0] - who.place[0], other.place[1] - who.place[1]];
  const now = time * 0.33 + who.place[0] * 0.4;
  const seeking = other.here
    ? smoothstep(-0.1, 0.35, Math.sin(now) + Math.sin(now * 2.3) * 0.5) *
      smoothstep(NEARBY.from, NEARBY.to, Math.hypot(dx, dz))
    : 0;
  const about =
    Math.cos(who.way) * 0.34 + Math.sin(time * 0.21) * 0.24 + Math.sin(time * 0.57) * 0.1;
  const round = clamp(angleDelta(who.way, Math.atan2(dz, dx)), -NECK, NECK);
  return lerp(about, round, seeking) + who.lead;
}

const limb = ({ bend, end }: Limb) => [...bend, ...end] as const;
const flag = (on: boolean) => (on ? 1 : 0);

/** Somebody as their rows have them. */
function rowsOf(
  { place, here, sit, way, walk, load }: Someone,
  held: Posture,
): Record<Row, readonly [number, number, number, number]> {
  return {
    spot: [...place, flag(here), sit],
    facing: [Math.cos(way), Math.sin(way), walk, flag(load.left)],
    legA: limb(held.legs[0]),
    legB: limb(held.legs[1]),
    armA: limb(held.arms[0]),
    armB: limb(held.arms[1]),
    feet: [...held.tips, held.shoulders, held.aside],
    trunk: [held.hips, held.neck, held.lean, Math.max(held.legs[0].end[0], held.legs[1].end[0])],
    head: [...held.head.at, held.head.turn, held.head.bent],
    more: [...held.drawn, held.surge, 0],
    load: [...held.held, flag(load.held)],
  };
}

const vectors = (many: number) => Array.from({ length: many }, () => new Vector4());

export function almanac() {
  const lines = vectors(COUNT);
  const folk = vectors(COUNT * BOTH.length * ROWS.length);
  const line = uniformArray<"vec4">(lines, "vec4");
  const them = uniformArray<"vec4">(folk, "vec4");
  return {
    /** Reckon them all: from the hour at the eye, with so many hours across a standing ring and across the keeper, `time` in seconds. */
    reckon: (
      hour: number,
      across: { readonly each: number; readonly day: number },
      time: number,
    ) => {
      for (let nth = 0; nth < COUNT; nth++) {
        const on = ((nth % EACH) - SEEN.back) * across.each + Math.floor(nth / EACH) * across.day;
        const clock = (((hour + on) % 24) + 24) % 24;
        const { near, toward, open, speed }: Line = lineAt(clock);
        lines[nth]?.set(near, flag(toward), open, speed);
        const now = { her: WHO.her(clock), him: WHO.him(clock) };
        for (const [i, name] of BOTH.entries()) {
          const other = now[name === "her" ? "him" : "her"];
          const gaze = glanceOf(now[name], other, time);
          const rows = rowsOf(now[name], posture(BUILD[name], now[name], gaze, time));
          for (const [k, row] of ROWS.entries()) {
            folk[(nth * BOTH.length + i) * ROWS.length + k]?.set(...rows[row]);
          }
        }
      }
    },
    /** The line at the `nth` hour (`Line`): where the train is, which way it goes, its doors and its speed. */
    lineAt: (nth: F) => {
      const it = line.element(int(nth.add(0.5))).toVar();
      return { near: it.x, toward: it.y, open: it.z, speed: it.w };
    },
    /** One of the rows of somebody at the `nth` hour, `him` 0 or 1. */
    row: (nth: F, him: F | number, row: Row): V4 =>
      them.element(
        int(nth.add(0.5))
          .mul(BOTH.length)
          .add(typeof him === "number" ? int(him) : int(him.add(0.5)))
          .mul(ROWS.length)
          .add(ROWS.indexOf(row)),
      ),
  };
}
