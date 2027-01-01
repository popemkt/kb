/**
 * What is going on at each hour that can be seen. Through the rings one looks
 * into a handful of hours at once, and every one of them is reckoned here
 * once a frame, in numbers: where the train is, who is on the deck and how
 * they hold themselves. A shader looks it up by the hour its point is seen at
 * (`nthOf`), and reckons nothing itself.
 */
import { instanceIndex, int, uniformArray } from "three/tsl";
import { Vector4 } from "three/webgpu";
import type { TslNode } from "@kb/scene-gpu";
import { angleDelta, clamp, lerp, smoothstep } from "../scene/math";
import type { F, V4 } from "./air";
import { NAMES, WHO, type Someone, type Who } from "./clock";
import { BUILD, NECK, posture } from "./posture";
import { JOINTS, skeleton } from "./rig";
import { lineAt, NEAR, TRAIN, type Line } from "./timetable";

/** So many hours back can be seen at once, and so many on, through the standing rings; and all of them again past the keeper. */
const SEEN = { back: 1, on: 8 } as const;
const EACH = SEEN.back + SEEN.on + 1;
/** How many hours that makes. */
const COUNT = EACH * 2;

/** The number of an hour `rings` on through the standing rings, and `keepers` through the keeper. */
export const nthOf = (rings: F, keepers: F): F =>
  rings.clamp(-SEEN.back, SEEN.on).add(SEEN.back).add(keepers.clamp(0, 1).mul(EACH));

/**
 * What is drawn once for each hour it can be seen at from the eye: from `back`
 * ago, where a ring hangs turned, to `on` from now, and those again through
 * the keeper once that is within `reach`, as far off as the thing itself is
 * ever seen. The line goes on through ring after ring; the deck has one.
 */
const BY_HOUR = {
  deck: { back: 1, on: 1, reach: 26 },
  line: { back: 1, on: 5, reach: NEAR.up + TRAIN.long },
} as const;
type ByHour = Who | "train";

/** Which hour each instance of something is for, and how many there are of it now. */
export interface Instances {
  readonly nth: F;
  readonly count: () => number;
}

/** What is kept of somebody beside their bones, four numbers to a row: where they are, whether they are here and how far they sit; and which way they face, and how much they walk. */
const ROWS = ["spot", "facing"] as const;
type Row = (typeof ROWS)[number];
/** The bone that has what they carry, or left standing: nothing hangs on it when they have nothing. */
const LOAD = JOINTS.indexOf("load");

/** As far as they can be from each other and still look round. */
const NEARBY = { from: 4, to: 2.5 } as const;

/** Which way someone's head is turned from their body: about, rather to where they can be seen from, and now and then to whoever is nearest, if they are by. */
function glanceOf(who: Someone, all: readonly Someone[], time: number): number {
  let [dx, dz, far] = [1, 0, Infinity];
  for (const other of all) {
    if (other === who || !other.here) continue;
    const [ox, oz] = [other.place[0] - who.place[0], other.place[1] - who.place[1]];
    if (Math.hypot(ox, oz) < far) [dx, dz, far] = [ox, oz, Math.hypot(ox, oz)];
  }
  const now = time * 0.33 + who.place[0] * 0.4;
  // Not while they are busy with something.
  const seeking =
    smoothstep(-0.1, 0.35, Math.sin(now) + Math.sin(now * 2.3) * 0.5) *
    smoothstep(NEARBY.from, NEARBY.to, far) *
    (1 - who.act.much);
  const about =
    Math.cos(who.way) * 0.34 + Math.sin(time * 0.21) * 0.24 + Math.sin(time * 0.57) * 0.1;
  const round = clamp(angleDelta(who.way, Math.atan2(dz, dx)), -NECK, NECK);
  return lerp(about * (1 - who.act.much * 0.8), round, seeking) + who.lead;
}

const flag = (on: boolean) => (on ? 1 : 0);

const vectors = (many: number) => Array.from({ length: many }, () => new Vector4());

/** Which of all there are to keep somebody is at the `nth` hour. */
const kth = (nth: F, name: Who) => int(nth.add(0.5)).mul(NAMES.length).add(NAMES.indexOf(name));

/** Deal the hours out among the instances of something that `is` there at some of them. */
function dealt(
  { back, on, reach }: (typeof BY_HOUR)[keyof typeof BY_HOUR],
  is: (nth: number) => boolean,
) {
  const which = Array.from({ length: (back + on + 1) * 2 }, () => 0);
  let count = 1;
  return {
    which,
    count: () => count,
    /** Deal them again, with the keeper so far off. */
    deal: (keeper: number) => {
      const ahead = Array.from({ length: back + on + 1 }, (_, i) => SEEN.back - back + i);
      const past = keeper < reach ? ahead.map((nth) => nth + EACH) : [];
      const seen = [...ahead, ...past].filter(is);
      for (const [i, nth] of seen.entries()) which[i] = nth;
      // There is always one: of somebody who is not here it is a single point.
      count = Math.max(1, seen.length);
    },
  };
}

export function almanac() {
  const lines = vectors(COUNT);
  const folk = vectors(COUNT * NAMES.length * ROWS.length);
  /** Two to a bone: how it turns, and then how far it goes. */
  const limbs = vectors(COUNT * NAMES.length * JOINTS.length * 2);
  const skeletons = NAMES.map((name) => skeleton(BUILD[name]));
  const line = uniformArray<"vec4">(lines, "vec4");
  const them = uniformArray<"vec4">(folk, "vec4");
  const bones = uniformArray<"vec4">(limbs, "vec4");
  /** Nobody is drawn for an hour they are not here at. */
  const person = (name: Who) =>
    dealt(
      BY_HOUR.deck,
      (nth) => folk[(nth * NAMES.length + NAMES.indexOf(name)) * ROWS.length]?.z !== 0,
    );
  const shares = {
    her: person("her"),
    him: person("him"),
    child: person("child"),
    keeper: person("keeper"),
    train: dealt(BY_HOUR.line, () => true),
  } as const satisfies Record<ByHour, unknown>;
  /** Keep somebody as they are at the `nth` hour, the `i`th of them all. */
  const keep = (nth: number, i: number, who: Someone, gaze: number, time: number) => {
    const k = nth * NAMES.length + i;
    const [name, own] = [NAMES[i], skeletons[i]];
    if (!name || !own) return;
    const { place, here, sit, way, walk, load } = who;
    folk[k * ROWS.length]?.set(...place, flag(here), sit);
    folk[k * ROWS.length + 1]?.set(Math.cos(way), Math.sin(way), walk, 0);
    if (!here) return;
    const held = posture(BUILD[name], who, gaze, time);
    for (const [joint, { turn, to }] of own.bones(held).entries()) {
      const at = (k * JOINTS.length + joint) * 2;
      limbs[at]?.copy(turn);
      limbs[at + 1]?.set(to.x, to.y, to.z, joint === LOAD ? flag(load.held || load.left) : 1);
    }
  };
  return {
    /** Reckon them all: from the hour at the eye, with so many hours across a standing ring and across the keeper, which is so far off; `time` in seconds. */
    reckon: (
      hour: number,
      across: { readonly each: number; readonly day: number; readonly keeper: number },
      time: number,
    ) => {
      for (let nth = 0; nth < COUNT; nth++) {
        const on = ((nth % EACH) - SEEN.back) * across.each + Math.floor(nth / EACH) * across.day;
        const clock = (((hour + on) % 24) + 24) % 24;
        const { near, toward, open, speed }: Line = lineAt(clock);
        lines[nth]?.set(near, flag(toward), open, speed);
        const all = NAMES.map((name) => WHO[name](clock));
        for (const [i, who] of all.entries()) keep(nth, i, who, glanceOf(who, all, time), time);
      }
      for (const share of Object.values(shares)) share.deal(across.keeper);
    },
    /** One of somebody, or of the train, for each hour they can be seen at. */
    instances: (of: ByHour): Instances => {
      const { which, count } = shares[of];
      return { nth: uniformArray<"float">(which, "float").element(instanceIndex), count };
    },
    /** The line at the `nth` hour (`Line`): where the train is, which way it goes, its doors and its speed. */
    lineAt: (nth: F) => {
      const it = line.element(int(nth.add(0.5))).toVar();
      return { near: it.x, toward: it.y, open: it.z, speed: it.w };
    },
    /** One of the rows of somebody at the `nth` hour. */
    row: (nth: F, name: Who, row: Row): V4 =>
      them.element(kth(nth, name).mul(ROWS.length).add(ROWS.indexOf(row))),
    /** One of their bones then, by its place in `JOINTS`: how it turns, how far it goes, and whether anything hangs on it. */
    bone: (nth: F, name: Who, joint: TslNode<"int">): { readonly turn: V4; readonly to: V4 } => {
      const at = kth(nth, name).mul(JOINTS.length).add(joint).mul(2).toVar();
      return { turn: bones.element(at), to: bones.element(at.add(1)) };
    },
  };
}
