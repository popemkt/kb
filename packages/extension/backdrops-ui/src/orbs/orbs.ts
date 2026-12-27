/** The two travelling light sources and the bodies that carry them, in frame heights, y up. */
import { ORBS_GLOW_KNOB, ORBS_HUE_KNOB, ORBS_SIZE_KNOB, ORBS_MOTION } from "@kb/backdrops";
import { knobValue, type KnobValues } from "@kb/model";
import type { Anchor } from "../gpu/framing";
import { damp, smoothstep, TAU } from "../scene/math";
import type { Reactions } from "../scene/reactions";
import type { Variation } from "../scene/seed";

export function orbsLook(knobs: KnobValues) {
  return {
    hue: (knobValue(knobs, ORBS_HUE_KNOB) * Math.PI) / 180,
    size: knobValue(knobs, ORBS_SIZE_KNOB),
    glow: knobValue(knobs, ORBS_GLOW_KNOB),
    drift: knobValue(knobs, ORBS_MOTION.drift),
    breath: knobValue(knobs, ORBS_MOTION.breath),
    colour: knobValue(knobs, ORBS_MOTION.colour),
    flow: knobValue(knobs, ORBS_MOTION.flow),
    air: knobValue(knobs, ORBS_MOTION.air),
    bridge: knobValue(knobs, ORBS_MOTION.bridge),
    pointer: knobValue(knobs, ORBS_MOTION.pointer),
    pulse: knobValue(knobs, ORBS_MOTION.pulse),
  };
}

type Look = ReturnType<typeof orbsLook>;

// The anchor is the rising orb. Across a narrow head the same diagonal fits
// higher, with enough room for both the light and the opening between them.
export const ORB_FRAMING = {
  panel: { x: 0.15, y: 0.73, scale: 0.54, presence: 1 },
  wide: { x: 0.43, y: 1.075, scale: 1, presence: 1 },
};

interface Point {
  readonly x: number;
  readonly y: number;
}

const wave = (time: number, period: number, phase: number) =>
  Math.sin((TAU * time) / period + phase);

/** A load's independent paths. Each keeps its phase when a slider moves. */
export function layoutOrbs(vary: Variation) {
  const path = (name: string, radius: number, facing: number) => {
    const rng = vary.stream(name);
    return {
      radius: radius + rng.range(-0.018, 0.018),
      facing: facing + rng.range(-0.075, 0.075),
      x: rng.range(-0.045, 0.045),
      y: rng.range(-0.021, 0.021),
      horizontal: rng.range(22, 32),
      vertical: rng.range(31, 40),
      breath: rng.range(8.5, 13.8),
      flow: rng.range(25, 43),
      phase: rng.range(0, TAU),
      offset: rng.range(0, TAU),
    };
  };
  return {
    rising: path("rising", 0.78, 0.925),
    departing: path("departing", 0.72, -1.16),
    weather: vary.phase("weather"),
    hue: vary.range("hue", -0.073, 0.073),
  };
}

type Pair = ReturnType<typeof layoutOrbs>;

/** The pulse travels outward: the source answers first, then the air follows it. */
export function orbMotion() {
  let time = 0;
  let x = 0;
  let y = 0;
  let warmth = 0;
  let afterglow = 0;
  let echo = 0;
  let lastCalm = 0;
  return (dt: number, reactions: Reactions, pointer: Point) => {
    const { calm, stir } = reactions;
    time += dt * (1 - 0.85 * calm);
    const pull = reactions.pointer.near * (1 - calm);
    x = damp(x, Math.tanh(pointer.x) * pull, 5, dt);
    y = damp(y, Math.tanh(pointer.y * 2) * pull, 5, dt);
    // The first keystroke can deliver a full write in the same frame
    // that editing begins. Discard that impulse and its tail as the
    // scene settles, without cutting short light already in flight.
    const heat = calm > lastCalm ? 0 : Math.max(0, stir - calm);
    lastCalm = calm;
    warmth = damp(warmth, heat, 4, dt);
    afterglow = damp(afterglow, warmth, 1.55, dt);
    echo = damp(echo, afterglow, 1.6, dt);
    return { time, x, y, warmth, afterglow, echo };
  };
}

type Motion = ReturnType<ReturnType<typeof orbMotion>>;

/** A smooth limit on an excursion. A hard stop would leave a stationary
 * patch at the turn of the path, most obvious at the top of a breath. */
function atMost(value: number, limit: number): number {
  const width = 0.045;
  const overlap = Math.max(0, width - Math.abs(limit - value));
  return Math.min(value, limit) - (overlap * overlap) / (4 * width);
}

export function placeOrbs(
  pair: Pair,
  anchor: Anchor & { readonly aspect: number },
  look: Look,
  motion: Motion,
) {
  const { time: t } = motion;
  const { scale } = anchor;
  const wide = smoothstep(ORB_FRAMING.panel.scale, ORB_FRAMING.wide.scale, scale);
  const swell = motion.warmth * look.pulse;
  const eyeX = motion.x * look.pointer;
  const eyeY = motion.y * look.pointer;

  function sphere(
    path: Pair["rising"],
    rest: Point,
    depth: number,
    travel: number,
    radius: number,
  ) {
    const { phase, offset } = path;
    const dx = wave(t, path.horizontal, phase) + 0.31 * wave(t, 37.3, offset);
    const dy = wave(t, path.vertical, offset) + 0.25 * wave(t, 23.1, phase);
    const breath = wave(t, path.breath, offset) + 0.17 * wave(t, 13.9, phase);
    const turn = wave(t, path.flow, phase) + 0.4 * wave(t, 56.7, offset);
    // Bend the source along the surface tangent. Even a pointer far outside
    // the composition cannot flip it through the middle of the sphere.
    const bend = eyeY * Math.cos(path.facing) - eyeX * Math.sin(path.facing);
    const angle = path.facing + 0.37 * Math.tanh(0.4 * look.flow * turn + 0.72 * bend);
    return {
      x: anchor.x + scale * (rest.x + path.x + travel * look.drift * dx - depth * eyeX * 0.047),
      y: anchor.y + scale * (rest.y + path.y + 0.04 * look.drift * dy - depth * eyeY * 0.028),
      r: scale * look.size * radius * (1 + 0.029 * look.breath * breath + 0.017 * swell),
      lightX: Math.cos(angle),
      lightY: Math.sin(angle),
    };
  }

  // Smaller orbs draw in together, so the Size control keeps the warm
  // shoulders in view even when the centres are outside the head.
  const inset = 1 - look.size;
  const near = sphere(
    pair.rising,
    { x: inset * -0.24, y: inset * 0.63 },
    1,
    0.08,
    pair.rising.radius,
  );
  const rising = {
    ...near,
    x: atMost(near.x, anchor.aspect / 2 - 0.014 - near.r * near.lightX),
    y: atMost(near.y, 0.405 - near.r),
  };
  // On a wide head a longer arc occasionally brings the distant
  // shoulder back into reach of the rising one.
  const approach = wide * look.drift * smoothstep(0.28, 1, wave(t, 64, pair.weather));
  const upper = sphere(
    pair.departing,
    {
      x: -1.1 - 0.31 * wide + 0.65 * inset + 0.17 * approach,
      y: 1.42 + 0.16 * wide - 0.6 * inset - 0.145 * approach,
    },
    0.45,
    0.083 + wide * 0.047,
    pair.departing.radius + wide * 0.08,
  );
  // Their facing surfaces give a little before contact. Let the departing
  // orb yield up the diagonal so both remain round at the largest settings.
  const distance = Math.hypot(rising.x - upper.x, rising.y - upper.y);
  const gap = distance / (rising.r + upper.r) - 1;
  const yieldBy = -atMost(gap - 0.045, 0) / (1 + gap);
  const departing = {
    ...upper,
    x: upper.x + yieldBy * (upper.x - rising.x),
    y: upper.y + yieldBy * (upper.y - rising.y),
  };
  const close = 1 - smoothstep(0.018, 0.41, gap);
  const weather = pair.weather;
  const tide = wave(t, 62.3, weather) + 0.47 * wave(t, 87.1, weather + 1.9);
  return {
    rising,
    departing,
    bridge: look.bridge * close,
    hue: look.hue + pair.hue + 0.105 * look.colour * tide,
    warmth: swell,
    afterglow: motion.afterglow * look.pulse,
    echo: motion.echo * look.pulse,
    current: t * 0.018 + weather,
    far: {
      x:
        anchor.x -
        0.87 * smoothstep(3, 6, anchor.aspect) -
        scale * (1.32 + 0.16 * look.drift * wave(t, 107, weather) + eyeX * 0.009),
      y: 0.32 + 0.055 * look.drift * wave(t, 83, weather + 1.1),
      presence: wide,
    },
  };
}
