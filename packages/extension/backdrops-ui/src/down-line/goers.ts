/** What goes about on the lands and over them: the trains of the two railways, the boats, the sails of the mills and the great wheel, the balloons and the plane. */
import { Matrix4, Quaternion, Vector3, type Mesh } from "three/webgpu";
import { TAU } from "../scene/math";
import type { Rng } from "../scene/rng";
import { cross, placed, plus, unit, type Frame, type Way, type Xyz } from "./line";
import { FLIGHTS, type Flight } from "./flight";
import { copiesOf, type Copies, type Stands } from "./stand";
import type { World } from "./world";

const vector = (a: Xyz): Vector3 => new Vector3(...a);

/** Somebody's place: there, up that way, its front along `ahead`. */
function facingAhead(at: Xyz, up: Xyz, ahead: Xyz, size = 1): Matrix4 {
  const right = unit(cross(up, ahead));
  const front = cross(right, up);
  return new Matrix4()
    .makeBasis(vector(right), vector(up), vector(front))
    .scale(new Vector3(size, size, size))
    .setPosition(vector(at));
}

/** Where what is not to be seen for now is: far behind the eye. */
const AWAY = new Matrix4().makeTranslation(0, 0, 1e5);

/** How many cars a train has, and how far from one to the next. */
const CARS = 6;
const CAR = 3.02;
/** How fast it goes, and how long before the next. */
const PACE = 7.4;
const EVERY = 46;

interface Line {
  readonly way: Way;
  /** Which way its trains run, and how long after the page begins the first is under way. */
  readonly back: boolean;
  readonly after: number;
}

/** Where the `car`th car of a line's train is at `time`; nowhere, between trains. */
function carAt({ way, back, after }: Line, car: number, time: number): Matrix4 {
  const run = (((time + after) % EVERY) + EVERY) % EVERY;
  const gone = run * PACE - car * CAR;
  if (gone < 1.6 || gone > way.long - 2.2) return AWAY;
  const frame = way.at(back ? way.long - gone : gone);
  const ahead: Xyz = back ? [-frame.along[0], -frame.along[1], -frame.along[2]] : frame.along;
  // The last car has its nose behind.
  const last = car === CARS - 1;
  const front: Xyz = last ? [-ahead[0], -ahead[1], -ahead[2]] : ahead;
  return facingAhead(frame.at, frame.up, front);
}

/** The boats' rounds over the near sea: where the middle of each is (how far in from the rim, how far round), how wide, and how long it takes. */
const SAILS = [
  { in: 4.5, round: 1.05, along: 2.2, across: 2.6, each: 70 },
  { in: 14, round: 0.5, along: 4, across: 1.6, each: 96 },
  { in: 17, round: 1.3, along: 3, across: 1.5, each: 84 },
  { in: 5, round: 1.9, along: 1.6, across: 2.2, each: 78 },
  { in: 22, round: 1.2, along: 2.4, across: 1.9, each: 90 },
  { in: 12, round: 2.05, along: 3, across: 1.4, each: 88 },
] as const;

/** Where a boat on its round is at `time`, heeling a little as it turns. */
function boatAt({ line, rims, water }: World, sail: (typeof SAILS)[number], time: number) {
  const on = (t: number): { readonly at: Xyz; readonly frame: Frame; readonly round: number } => {
    const turn = (t / sail.each) * TAU;
    const frame = line.at(rims[0] - sail.in + Math.cos(turn) * sail.along);
    const round = sail.round + (Math.sin(turn) * sail.across) / water;
    return { at: placed(frame, round, water - 0.04), frame, round };
  };
  const [here, next] = [on(time), on(time + 0.6)];
  const up = unit(plus(here.at, here.frame.at, -1));
  const swell = Math.sin(time * 1.3 + sail.in * 3) * 0.05;
  const heeled = unit(plus(up, here.frame.along, 0.16 + swell));
  return facingAhead(here.at, heeled, unit(plus(next.at, here.at, -1)), 1.05);
}

/** What turns on what stands: where its hub is, and how fast it goes round, each a little its own way. */
const TURNING = [
  { on: "mill", turns: "vanes", hub: [0, 1.62, 0.42], pace: 0.55, own: 0.13 },
  { on: "bigwheel", turns: "wheel", hub: [0, 2.75, 0], pace: 0.1, own: 0 },
] as const;

/** The balloons over the near land: how far in from the rim, how far round, how far out and how large, and how long one takes to rise and sink. */
const BALLOONS = [
  { in: 34, round: 0.75, out: 19, size: 1.7, each: 47 },
  { in: 9, round: 0.35, out: 18, size: 1.5, each: 61 },
  { in: 104, round: 0.5, out: 25, size: 2, each: 53 },
  { in: 146, round: 0.2, out: 27, size: 2.2, each: 66 },
  { in: 16, round: 2.3, out: 15.5, size: 1.4, each: 58 },
  { in: 82, round: 2.9, out: 23, size: 1.9, each: 49 },
  { in: 128, round: 2.6, out: 25, size: 2, each: 63 },
] as const;

/** Where a balloon is at `time`: it drifts about its place, its silk away from the line. */
function balloonAt({ line, rims }: World, one: (typeof BALLOONS)[number], time: number): Matrix4 {
  const turn = (time / one.each) * TAU + one.in;
  const frame = line.at(rims[0] - one.in + Math.sin(turn * 0.37) * 6);
  const at = placed(
    frame,
    one.round + Math.sin(turn * 0.53 + 1) * 0.16,
    one.out + Math.sin(turn) * 1.7,
  );
  return facingAhead(at, unit(plus(at, frame.at, -1)), frame.along, one.size);
}

/** How large the plane is, beside the towers. */
const PLANE = 2.6;

/** Where the plane is; nowhere, between flights. */
function planeAt(flight: Flight, gone: number): Matrix4 {
  if (gone > flight.lasts) return AWAY;
  const [here, next] = [flight.at(gone), flight.at(gone + 0.3)];
  return facingAhead(here.at, here.up, unit(plus(next.at, here.at, -1)), PLANE);
}

export interface Goers {
  readonly meshes: readonly Mesh[];
  /** Everybody to where they are at `time`. */
  readonly go: (time: number) => void;
}

export function goers(
  { stand }: Stands,
  world: World,
  { rng, flight, after }: { readonly rng: Rng; readonly flight: Flight; readonly after: number },
): Goers {
  const shapeOf = (name: string) => {
    const thing = world.things.get(name);
    if (!thing) throw new Error(`Nothing is modelled as ${name}`);
    return thing;
  };
  const lines: readonly Line[] = [
    { way: world.rails.upper, back: false, after: rng.range(6, 30) },
    { way: world.rails.under, back: true, after: rng.range(6, 30) },
  ];
  const cars = copiesOf(shapeOf("car").shape, lines.length * (CARS - 2));
  const ends = copiesOf(shapeOf("head").shape, lines.length * 2);
  const boats = copiesOf(shapeOf("boat").shape, SAILS.length);
  const turning = TURNING.map(({ on, turns, hub, pace, own }) => {
    const { places } = shapeOf(on);
    return {
      copies: copiesOf(shapeOf(turns).shape, places.length),
      hubs: places.map((place) => place.clone().multiply(new Matrix4().setPosition(vector(hub)))),
      pace: (i: number) => pace + (i % 3) * own,
    };
  });
  const balloons = copiesOf(shapeOf("balloon").shape, BALLOONS.length);
  const plane = copiesOf(shapeOf("plane").shape, 1);
  const turn = new Quaternion();
  const ahead = new Vector3(0, 0, 1);
  const all: readonly Copies[] = [
    cars,
    ends,
    boats,
    balloons,
    plane,
    ...turning.map(({ copies }) => copies),
  ];
  return {
    meshes: all.map(({ shape }) => stand(shape, { town: 0.3 })),
    go: (time) => {
      for (const [i, one] of lines.entries()) {
        for (let car = 0; car < CARS; car++) {
          const place = carAt(one, car, time);
          if (car === 0 || car === CARS - 1) ends.put(i * 2 + (car === 0 ? 0 : 1), place);
          else cars.put(i * (CARS - 2) + car - 1, place);
        }
      }
      for (const [i, sail] of SAILS.entries()) boats.put(i, boatAt(world, sail, time));
      for (const [i, one] of BALLOONS.entries()) balloons.put(i, balloonAt(world, one, time));
      plane.put(0, planeAt(flight, (time + after) % FLIGHTS));
      for (const { copies, hubs, pace } of turning) {
        for (const [i, hub] of hubs.entries()) {
          turn.setFromAxisAngle(ahead, time * pace(i) + i);
          copies.put(i, hub.clone().multiply(new Matrix4().makeRotationFromQuaternion(turn)));
        }
      }
    },
  };
}
