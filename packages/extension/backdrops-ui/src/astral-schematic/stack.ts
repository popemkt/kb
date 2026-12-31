/**
 * An instrument drawn apart along its arbor (`Mechanism.stack`): how far it
 * is closed, and where it parts for the pointer. One place says where a part
 * stands, so arbors, plates and hands move as the one drawing they are. All
 * of it settles by elapsed time, whatever the frames.
 */
import { lerp } from "../scene/math";

/** How quickly it closes, and opens again (1/s), and how long it stays closed (s). */
const CLOSING = 7;
const OPENING = 2.4;
const HOLD = 0.7;
/** How much of its way it gathers when the page stirs it, as a push (1/s). */
const BREATH = 1.5;
/** How quickly it parts for the pointer (1/s). */
const PARTING = 4.5;

/** A step of `dt` toward `target` at `rate`, without overshoot: where it is, and how fast it goes, after it. */
export function settle(
  { value, speed }: { readonly value: number; readonly speed: number },
  target: number,
  rate: number,
  dt: number,
) {
  // The critically damped spring, solved: the same place at any frame rate.
  const from = value - target;
  const push = speed + rate * from;
  const left = Math.exp(-rate * dt);
  return { value: target + (from + push * dt) * left, speed: (speed - rate * push * dt) * left };
}

export function stackOf({ part, reach }: { readonly part: number; readonly reach: number }) {
  let gather = { value: 0, speed: 0 };
  let held = 0;
  let at = 0;
  let open = 0;
  return {
    /** Close the instrument; it opens again by itself. */
    close: () => {
      held = 1 / CLOSING + HOLD;
    },
    /** The page stirred: it draws in a little, and lets go. */
    breathe: () => {
      gather = { ...gather, speed: gather.speed + BREATH };
    },
    /** `look` is where along the arbor the pointer stands, and how near it is to it (0–1). */
    advance: (dt: number, look: { readonly z: number; readonly near: number }) => {
      gather = settle(gather, held > 0 ? 1 : 0, held > 0 ? CLOSING : OPENING, dt);
      held = Math.max(0, held - dt);
      const share = 1 - Math.exp(-PARTING * dt);
      // It parts where the pointer is, not on the way there.
      at = open < 0.02 ? look.z : lerp(at, look.z, share);
      open = lerp(open, look.near, share);
    },
    /** Where a part stands that is at `z` drawn apart, and at `closed` closed. */
    place: (z: number, closed: number): number =>
      lerp(z + open * part * Math.tanh((z - at) / reach), closed, gather.value),
  };
}
export type StackMotion = ReturnType<typeof stackOf>;
