/**
 * The way of the plane: round the line as it goes along it, from far out over
 * the land, past the city and the sea, and away behind the hills, with its belly to the line
 * all the way, for down is there.
 */
import { lerp, smoothstep } from "../scene/math";
import { placed, plus, unit, type Xyz } from "./line";
import type { World } from "./world";

/** How fast it goes, in units a second, and how long from one to the next. */
const PACE = 18;
export const FLIGHTS = 78;
/** Where it comes from and where it is lost, from the sea's rim, and how far out it is there. */
const FROM = { along: -430, out: 21 } as const;
const TO = { along: 120, out: 28 } as const;
/** It goes once about the land: before the hills, under the city, behind the sea and up again. */
const ABOUT = { from: -300, to: 0, round: 5.5 } as const;

/** How long a stretch it takes to turn in, either way, and in how many places that is told. */
const TURN = 60;
const WIDTH = 8;

export interface Flight {
  /** How long it is under way, in seconds. */
  readonly lasts: number;
  /** Where it is `gone` seconds after it set out, and which way is up there. */
  readonly at: (gone: number) => { readonly at: Xyz; readonly up: Xyz };
}

export function flightOf({ line, rims }: Pick<World, "line" | "rims">): Flight {
  // The line bends tighter than a plane can turn: its way is through the middle of a good stretch of places.
  const at = (share: number) => {
    let [here, under]: [Xyz, Xyz] = [
      [0, 0, 0],
      [0, 0, 0],
    ];
    for (let i = -WIDTH; i <= WIDTH; i++) {
      const along = lerp(FROM.along, TO.along, share) + (i / WIDTH) * TURN;
      const frame = line.at(rims[0] + along);
      const round = ABOUT.round * smoothstep(ABOUT.from, ABOUT.to, along);
      const much = (1 + Math.cos((i / (WIDTH + 1)) * Math.PI)) / (2 * (WIDTH + 1));
      here = plus(here, placed(frame, round, lerp(FROM.out, TO.out, share)), much);
      under = plus(under, frame.at, much);
    }
    return { at: here, up: unit(plus(here, under, -1)) };
  };
  // Its pace is even along the way it flies, whichever way that is turning.
  const STEPS = 200;
  const long = [0];
  for (let i = 1; i <= STEPS; i++) {
    const [a, b] = [at((i - 1) / STEPS).at, at(i / STEPS).at];
    long.push((long[i - 1] ?? 0) + Math.hypot(...plus(b, a, -1)));
  }
  const whole = long[STEPS] ?? 1;
  return {
    lasts: whole / PACE,
    at: (gone) => {
      const to = Math.min(Math.max(gone * PACE, 0), whole);
      const next = Math.max(
        1,
        long.findIndex((far) => far >= to),
      );
      const [a, b] = [long[next - 1] ?? 0, long[next] ?? whole];
      return at((next - 1 + (to - a) / (b - a || 1)) / STEPS);
    },
  };
}
