/**
 * What is going on at each hour that can be seen. Through the rings one looks
 * into a handful of hours at once, and every one of them is reckoned here
 * once a frame, in numbers: where the train is, who is on the deck and how
 * they hold themselves. A shader looks it up by the hour its point is seen at
 * (`nthOf`), and reckons nothing itself.
 */
import { int, uniformArray } from "three/tsl";
import { Vector4 } from "three/webgpu";
import type { TslNode } from "@kb/scene-gpu";
import { angleDelta, clamp, lerp, smoothstep } from "../scene/math";
import type { F, V4 } from "./air";
import { WHO, type Someone } from "./clock";
import { BUILD, NECK, posture } from "./posture";
import { JOINTS, skeleton } from "./rig";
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

/** What is kept of somebody beside their bones, four numbers to a row: where they are, whether they are here and how far they sit; and which way they face, and how much they walk. */
const ROWS = ["spot", "facing"] as const;
type Row = (typeof ROWS)[number];
/** The bone that has what they carry, or left standing: nothing hangs on it when they have nothing. */
const LOAD = JOINTS.indexOf("load");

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

const flag = (on: boolean) => (on ? 1 : 0);

const vectors = (many: number) => Array.from({ length: many }, () => new Vector4());

export function almanac() {
  const lines = vectors(COUNT);
  const folk = vectors(COUNT * BOTH.length * ROWS.length);
  /** Two to a bone: how it turns, and then how far it goes. */
  const limbs = vectors(COUNT * BOTH.length * JOINTS.length * 2);
  const skeletons = { her: skeleton(BUILD.her), him: skeleton(BUILD.him) };
  const line = uniformArray<"vec4">(lines, "vec4");
  const them = uniformArray<"vec4">(folk, "vec4");
  const bones = uniformArray<"vec4">(limbs, "vec4");
  /** Keep somebody as they are, `k`th of all there are to keep. */
  const keep = (k: number, name: Who, who: Someone, gaze: number, time: number) => {
    const { place, here, sit, way, walk, load } = who;
    folk[k * ROWS.length]?.set(...place, flag(here), sit);
    folk[k * ROWS.length + 1]?.set(Math.cos(way), Math.sin(way), walk, 0);
    if (!here) return;
    const held = posture(BUILD[name], who, gaze, time);
    for (const [joint, { turn, to }] of skeletons[name].bones(held).entries()) {
      const at = (k * JOINTS.length + joint) * 2;
      limbs[at]?.copy(turn);
      limbs[at + 1]?.set(to.x, to.y, to.z, joint === LOAD ? flag(load.held || load.left) : 1);
    }
  };
  /** Which of all there are to keep somebody is at the `nth` hour. */
  const kth = (nth: F, him: number) => int(nth.add(0.5)).mul(BOTH.length).add(him);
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
          keep(nth * BOTH.length + i, name, now[name], glanceOf(now[name], other, time), time);
        }
      }
    },
    /** The line at the `nth` hour (`Line`): where the train is, which way it goes, its doors and its speed. */
    lineAt: (nth: F) => {
      const it = line.element(int(nth.add(0.5))).toVar();
      return { near: it.x, toward: it.y, open: it.z, speed: it.w };
    },
    /** One of the rows of somebody at the `nth` hour, `him` 0 or 1. */
    row: (nth: F, him: number, row: Row): V4 =>
      them.element(kth(nth, him).mul(ROWS.length).add(ROWS.indexOf(row))),
    /** One of their bones then, by its place in `JOINTS`: how it turns, how far it goes, and whether anything hangs on it. */
    bone: (nth: F, him: number, joint: TslNode<"int">): { readonly turn: V4; readonly to: V4 } => {
      const at = kth(nth, him).mul(JOINTS.length).add(joint).mul(2).toVar();
      return { turn: bones.element(at), to: bones.element(at.add(1)) };
    },
  };
}
