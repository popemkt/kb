/**
 * The trains, by the clock: when each comes, which way it goes and where it
 * is. Reckoned in numbers, as the people's day is (`clock.ts`); places are
 * metres along the line from the eye.
 */
import { clamp01, lerp, smoothstep } from "../scene/math";
import { WALK } from "./clock";

/** How long the train is (metres), how many cars it has, and how many doors a car. */
export const TRAIN = { long: 57, cars: 3, doors: 3 } as const;
/** From one door's middle to the next. */
export const DOORS = TRAIN.long / TRAIN.cars / TRAIN.doors;

/** Where the train's near end is, in metres along the line from the eye: standing with its first door where they walk, past the last ring where it is no more to be seen, and gone by behind the eye. */
export const NEAR = { stands: -WALK - DOORS / 2, up: 520, past: -TRAIN.long - 5 } as const;
type End = Exclude<keyof typeof NEAR, "stands">;

/** One stretch of a run: the end of the line it has to do with, when it begins, and how many hours it takes. */
type Leg = readonly [end: End, at: number, over: number];

/** A run along the line: in from one end and out at the other. One that stops comes to a stand, and sets off again. */
export type Run = { readonly through: Leg } | { readonly comes: Leg; readonly goes: Leg };

/**
 * The timetable. He comes out of the ring toward the eye, and his train goes
 * on past it; theirs comes from behind the eye and takes them in among the
 * rings. Between them trains run by without stopping, one way and the other.
 * The picture's hours do not all run at one pace, so how long a train takes
 * is told in the pace of its own hour (`timetable.test.ts`).
 */
export const TIMETABLE: readonly Run[] = [
  { through: ["past", 13.6, 2.6] },
  { comes: ["up", 16.825, 0.205], goes: ["past", 17.32, 0.15] },
  { through: ["up", 18.3, 0.627] },
  { comes: ["past", 19.85, 0.18], goes: ["up", 20.32, 0.45] },
  { through: ["up", 20.85, 3.1] },
];

/** When a run is first seen and when it is gone. */
export function spanOf(run: Run): readonly [from: number, to: number] {
  const [first, last] = "through" in run ? [run.through, run.through] : [run.comes, run.goes];
  return [first[1], last[1] + last[2]];
}

/** How long after it stands its doors open and before it goes they have shut, and how long they take. */
const DOOR = { after: 0.006, before: 0.02, over: 0.018 } as const;

/** How the line is at an hour. */
export interface Line {
  /** How far along the line the train's near end is. */
  readonly near: number;
  /** Whether it comes toward the eye or goes away from it. */
  readonly toward: boolean;
  /** How far the doors are open. */
  readonly open: number;
  /** How fast it runs, against its fastest: nothing as it stands. */
  readonly speed: number;
}

const other = (end: End): End => (end === "up" ? "past" : "up");

/** Whether something that goes from 0 to 1 is on its way. */
const moves = (t: number): boolean => t > 0 && t < 1;

/** One run of the timetable at an hour. */
function ranAt(run: Run, hour: number): Line {
  const part = ([, at, over]: Leg) => clamp01((hour - at) / over);
  if ("through" in run) {
    const [end] = run.through;
    const t = part(run.through);
    return {
      near: lerp(NEAR[end], NEAR[other(end)], t),
      toward: end === "up",
      open: 0,
      speed: moves(t) ? 1 : 0,
    };
  }
  const { comes, goes } = run;
  const [left, gone] = [1 - part(comes), part(goes)];
  const stands = comes[1] + comes[2] + DOOR.after;
  const leaves = goes[1] - DOOR.before;
  return {
    near:
      NEAR.stands +
      left ** 2 * (NEAR[comes[0]] - NEAR.stands) +
      gone ** 2 * (NEAR[goes[0]] - NEAR.stands),
    toward: hour < goes[1] ? comes[0] === "up" : goes[0] === "past",
    open:
      smoothstep(stands, stands + DOOR.over, hour) * smoothstep(leaves, leaves - DOOR.over, hour),
    speed: moves(left) || moves(gone) ? Math.max(left, gone) : 0,
  };
}

/** The line at an hour of the clock: whatever run is nearest to it in the day. */
export function lineAt(hour: number): Line {
  const next = TIMETABLE.findIndex((run, i) => {
    const after = TIMETABLE[i + 1];
    return !after || hour < (spanOf(run)[1] + spanOf(after)[0]) / 2;
  });
  const run = TIMETABLE[next];
  if (!run) throw new Error("no train runs");
  return ranAt(run, hour);
}
