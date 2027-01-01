import { damp, smoothstep } from "../scene/math";
import type { Reactions } from "../scene/reactions";

/** How long between pods. The calf is still crossing when the next
 * mother's shadow comes into view inside the eastern sea. */
export const PERIOD = 29;
const TURN = 15;

function phase(seconds: number) {
  return ((((seconds - TURN) % PERIOD) + PERIOD) % PERIOD) + TURN - PERIOD;
}

function crossing(age: number, scale: number, arrival: number) {
  // Foreshortening on the approach through deep water.
  const reach = scale * 4.96;
  const track = age < -10 ? -10 + reach * Math.tanh((age + 10) / reach) : age;
  // Ease into the ceiling from below, glide while the eye is crossing
  // and drive through with the tail. Age zero is the composed still.
  const x =
    -0.9 -
    0.164 * track -
    0.31 * (1 - smoothstep(-6.15, -0.75, age)) -
    0.1 * smoothstep(0, 3, age) -
    2.06 * smoothstep(2.5, TURN, age);
  const dive = smoothstep(0.16, 0.83, x);
  const y =
    0.159 +
    0.085 * smoothstep(-1.96, -0.9, x) +
    0.15 * smoothstep(-0.9, 0.14, x) +
    0.127 * dive -
    0.058 * smoothstep(0.78, 1.5, x);
  const arc = smoothstep(-1.52, -0.92, x) * (1 - smoothstep(-0.53, 0.32, x));
  const pitch = 0.053 + (0.236 + 0.383 * (1 - scale)) * arc - 0.136 * dive;
  const deep = smoothstep(arrival, -9, age);
  const arriving = deep * (1.58 - 0.58 * deep);
  const receding = smoothstep(TURN - 1.5, TURN, age);
  const visibility = arriving * (1 - receding);
  return { x: x * scale, y, pitch, visibility, age };
}

// The two animals take the same route. The calf lags by a little
// more on the steep, narrow crossing and pitches up out of the water.
export function pod(passage: number, scale: number, time: number) {
  const age = phase(passage);
  // The next mother's shadow appears in the east while the first
  // mother is still crossing the western sky.
  const swimmer = (at: number) => ({
    ...crossing(at, scale, -25.7),
    size: (0.938 + 0.26 * (1 - scale)) * scale,
  });
  const follower = crossing(phase(passage - 9.36 - (1 - scale) * 1.54), scale, TURN - PERIOD);
  const along = follower.x / scale;
  return {
    mother: swimmer(age),
    next: swimmer(age - PERIOD),
    calf: {
      ...follower,
      size: 0.361 * scale,
      y: follower.y + 0.039 * Math.exp(-((along + 0.29) ** 2) * 12),
      pitch:
        follower.pitch * 0.69 +
        0.19 * Math.exp(-((along - 0.09) ** 2) * 4) +
        0.03 * Math.sin(time * 1.42),
    },
  };
}

/** Distances in heights. A camera on a damped mount, with separate
 * baselines for the sun, water, animals and boat. */
export function dolly() {
  let x = 0,
    y = 0,
    lastX = 0,
    lastY = 0;
  return (dt: number, r: Reactions, width: number, height: number) => {
    const reach = r.pointer.near * (1 - r.calm);
    // The host has already advanced the pointer envelope. Integrate
    // over the interval to keep the camera in phase at low frame rates.
    const targetX = ((r.pointer.x / width) * 2 - 1) * reach;
    const targetY = ((r.pointer.y / height) * 2 - 1) * reach;
    x = damp(x, (lastX + targetX) * 0.5, 4.5, dt);
    y = damp(y, (lastY + targetY) * 0.5, 4.5, dt);
    lastX = targetX;
    lastY = targetY;
    return { x, y };
  };
}
