import { clamp01, damp, smoothstep } from "../scene/math";

/** A press winds the latch before the weight of the leaf comes onto the
 * hinges. Evaluate the damped oscillator analytically so a reversal can
 * start with the velocity the door already had. */
export function swing(opening: number) {
  let value = opening;
  let target = value;
  let velocity = 0;
  let age = Infinity;
  let warmth = 0;

  return {
    scrub: (next: number) => {
      value = target = next;
      velocity = 0;
      age = Infinity;
    },
    press: () => {
      target = target > 0.5 ? 0 : 1;
      // Only a latched door needs the wind-up. Reverse a moving door
      // immediately, retaining its momentum.
      age = value === 0 && target === 1 ? 0 : Infinity;
    },
    advance(dt: number, proximity: number, still: boolean) {
      if (still) {
        age = Infinity;
        velocity = warmth = 0;
        value = target;
      }
      age += dt;
      const step = Math.min(dt, Math.max(0, age - 0.24));
      if (step > 0) {
        const rate = target ? 3.74 : 5.5;
        const w = target ? 3.17 : 3.9;
        const x = value - target;
        const b = (velocity + rate * x) / w;
        const f = Math.exp(-rate * step);
        const sn = Math.sin(w * step);
        const cs = Math.cos(w * step);
        const dx = f * (x * cs + b * sn);
        velocity = w * f * (b * cs - x * sn) - rate * dx;
        value = target + dx;
        if (value < 0 || Math.abs(dx) + Math.abs(velocity) < 0.0001) {
          value = target;
          velocity = 0;
        }
      }
      const winding = smoothstep(0, 0.2, age) * (1 - smoothstep(0.28, 0.67, age));
      warmth = damp(warmth, proximity, proximity > warmth ? 6 : 3.3, dt);

      return {
        opening: clamp01(value),
        angle: 2.09 * value,
        turn: Math.max(winding, warmth * 0.24),
        hint: Math.max(warmth, winding),
        jolt: velocity,
      };
    },
  };
}
