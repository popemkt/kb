/** The two travelling light sources and the bodies that carry them, in frame heights, y up. */
import { ORBS_GLOW_KNOB, ORBS_HUE_KNOB, ORBS_SIZE_KNOB, ORBS_MOTION } from "@kb/backdrops";
import { knobValue, type KnobValues } from "@kb/model";
import type { Anchor } from "../gpu/framing";
import { damp, lerp, smoothstep, TAU } from "../scene/math";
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
    fluff: knobValue(knobs, ORBS_MOTION.fluff),
    squish: knobValue(knobs, ORBS_MOTION.squish),
    rebound: knobValue(knobs, ORBS_MOTION.rebound),
  };
}

type Look = ReturnType<typeof orbsLook>;

interface Point {
  readonly x: number;
  readonly y: number;
}

export const orbOptics = {
  far: { blur: 0.32, warmth: 0.86 },
  foreground: { blur: 0.27, warmth: 0.69 },
};

const SIZE_INSET = 0.24;
const LIFT_HARMONIC = 0.24;
const MAX_DENT = 0.24;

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
      horizontal: rng.range(20, 26),
      vertical: rng.range(20, 28),
      breath: rng.range(8.5, 13.8),
      flow: rng.range(25, 43),
      phase: rng.range(0, TAU),
      offset: rng.range(0, TAU),
    };
  };
  // Pick the diagonal and the two ends independently of the paths.
  // The rising centre is the scene's content anchor at either width.
  const side = -vary.sign("direction");
  const reach = vary.range("reach", 0.15, 0.82);
  const lift = vary.range("lift", -0.09, 0.13);
  const span = vary.range("offset", 0.36, 1.03);
  const upperLift = vary.range("height", -0.115, 0.055);
  const framing = (x: number, y: number, scale: number, separation: number, rise: number) => ({
    x: side * x,
    y: y - lift * scale,
    scale,
    presence: 1,
    separation: side * (x + separation),
    rise: rise + (upperLift - lift) * scale,
  });
  // Sparse studies have open sky. In deeper ones a second wash of
  // colour can enter from the opposite edge of the frame.
  const [distant, close] = vary.pick("depth", [
    [0, 0],
    [0, 0],
    [1, 0],
    [1, 0],
    [0, 1],
    [2, 0],
    [1, 1],
    [1, 1],
    [2, 1],
    [2, 2],
  ] as const);
  // Fill the open diagonal first, below the departing orb and then above the rising one.
  const lens = (name: string, count: number, low: number, high: number) =>
    Array.from({ length: count }, (_, index) => {
      const rng = vary.stream(name + index);
      return {
        side: index === 0 ? -side : side,
        radius: rng.range(low, high),
        shift: rng.range(-1, 1),
        phase: rng.range(0, TAU),
        period: rng.range(0.85, 1.17),
      };
    });
  return {
    panel: framing(0.08 + reach * 0.26, 0.73, 0.54, 0.19 + span * 0.22, 0.765),
    wide: framing(reach, 1.075, 1, span, 1.615),
    side,
    far: lens("far", distant, 0.17, 0.34),
    foreground: lens("foreground", close, 0.48, 0.72),
    rising: path("rising", 0.78, 0.925),
    departing: path("departing", 0.72, -1.16),
    weather: vary.phase("weather"),
    hue: vary.range("hue", -0.073, 0.073),
  };
}

type Pair = ReturnType<typeof layoutOrbs>;
type Frame = Anchor & { readonly aspect: number };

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

export function placeOrbs(pair: Pair, anchor: Frame, look: Look, motion: Motion) {
  const { time: t } = motion;
  const { scale } = anchor;
  const wide = (scale - pair.panel.scale) / (pair.wide.scale - pair.panel.scale);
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
    // Leave a little headroom at maximum drift for the pointer and breath.
    const drift = 1.5 * Math.tanh(look.drift * 0.81);
    const dx = wave(t, path.horizontal, phase) + 0.31 * wave(t, 37.3, offset);
    const dy =
      wave(t, path.vertical, offset) + LIFT_HARMONIC * wave(t, 12.1 + 2.6 * (1 - depth), phase);
    const breath = wave(t, path.breath, offset) + 0.17 * wave(t, 13.9, phase);
    const turn = wave(t, path.flow, phase) + 0.4 * wave(t, 56.7, offset);
    // Bend the source along the surface tangent. Even a pointer far outside
    // the composition cannot flip it through the middle of the sphere.
    const bend = eyeY * Math.cos(path.facing) - eyeX * Math.sin(path.facing);
    const angle = path.facing + 0.37 * Math.tanh(0.4 * look.flow * turn + 0.72 * bend);
    return {
      x: anchor.x + scale * (rest.x + path.x + travel * drift * dx - depth * eyeX * 0.047),
      y: anchor.y + scale * (rest.y + path.y + 0.09 * drift * dy - depth * eyeY * 0.028),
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
    { x: -pair.side * SIZE_INSET * inset, y: inset * 0.63 },
    1,
    0.121,
    pair.rising.radius,
  );
  const rising = {
    ...near,
    x: atMost(
      -atMost(-near.x, anchor.aspect / 2 - 0.085),
      anchor.aspect / 2 - 0.014 - near.r * near.lightX,
    ),
    y: atMost(-atMost(-near.y, near.r + 0.115), 0.405 - near.r),
  };
  // On a wide head a longer arc occasionally brings the distant
  // shoulder back into reach of the rising one.
  const approach = wide * look.drift * smoothstep(0.28, 1, wave(t, 64, pair.weather));
  const upper = sphere(
    pair.departing,
    {
      x:
        -lerp(pair.panel.separation, pair.wide.separation, wide) / scale +
        pair.side * (0.65 * inset + 0.17 * approach),
      y: lerp(pair.panel.rise, pair.wide.rise, wide) / scale - 0.75 * inset - 0.145 * approach,
    },
    0.45,
    0.055 + wide * 0.009,
    pair.departing.radius + wide * 0.08,
  );
  // Their facing surfaces give a little before contact. Let the departing
  // orb yield up the diagonal so both remain round at the largest settings.
  const horizontal = -atMost(-pair.side * (rising.x - upper.x), -0.16 * scale);
  const bottom = Math.min(0.41, upper.r * 1.12);
  const vertical = -atMost(-upper.y, bottom - upper.r - 0.5) - rising.y;
  const distance = Math.hypot(horizontal, vertical);
  const gap = distance / (rising.r + upper.r) - 1;
  // Reserve a visible arc at the top. At the limit the remaining
  // displacement runs sideways, keeping the same separation.
  const reach = (rising.r + upper.r) * (1 + gap - atMost(gap - 0.045, 0));
  const y = atMost(rising.y + (vertical * reach) / distance, 0.42 + upper.r);
  const departing = {
    ...upper,
    x: rising.x - pair.side * Math.sqrt(Math.max(0, reach * reach - (y - rising.y) ** 2)),
    y,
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
    ...outOfFocus(pair, anchor, look, { time: t, x: eyeX, y: eyeY }, [rising, departing]),
  };
}

/** The far plane follows the space between the two subjects. The near
 * plane follows the frame edge. Neither is a target for the brush. */
function outOfFocus(
  pair: Pair,
  frame: Frame,
  look: Look,
  eye: Pick<Motion, "time" | "x" | "y">,
  subjects: readonly (Point & { r: number })[],
) {
  const { time } = eye;
  const { scale, aspect } = frame;
  const flank = smoothstep(2.6, 7.2, aspect);
  const wide = smoothstep(1.2, 2.9, aspect);
  const far = pair.far.map((path, i) => {
    const t = time / path.period;
    const offset = i === 0 ? 0.31 + 0.22 * path.shift : 1.13 + 0.18 * path.shift;
    return {
      x:
        path.side * (scale * offset + flank * (1.55 + path.shift * 0.58)) +
        scale * (0.076 * look.drift * wave(t, 69, path.phase) - eye.x * 0.009),
      y:
        (i === 0 ? 0.102 : 0.32) +
        0.085 * path.shift +
        scale * (0.036 * look.drift * wave(t, 81, path.phase) - eye.y * 0.006),
      r: scale * path.radius,
      presence: (i === 0 ? 0.51 : 0.62) * (0.71 + 0.29 * wide),
    };
  });
  const foreground = pair.foreground.map((path, i) => {
    const t = time / path.period;
    const r = path.radius * scale;
    const slide = 0.137 * look.drift * wave(t, 17.5, path.phase) - eye.x * 0.093;
    const lift = 0.072 * look.drift * wave(t, 19.1, path.phase + 1.6) - eye.y * 0.062;
    const y = (i === 0 ? -0.145 : 0.48) + scale * (0.17 * path.shift + lift);
    let outward =
      aspect / 2 + r * (0.51 - 0.31 * wide + 0.085 * path.shift) + path.side * scale * slide;
    const presence = (i === 0 ? 0.86 : 0.69) * (0.59 + 0.41 * wide);
    // Allow just the fringe to cross a moving silhouette. Linearising
    // smoothstep at its centre gives the radius at roughly 31% opacity.
    const fringe = r * (1 + (0.5 - 0.31 / presence) * (4 / 3) * orbOptics.foreground.blur);
    for (const subject of subjects) {
      const reach = subject.r + fringe;
      // Continue along the tangent near the poles to avoid a sudden
      // sideways rush as one orb clears the other.
      const dy = Math.abs(y - subject.y);
      const chord = Math.min(dy, 0.8 * reach);
      const across = Math.sqrt(reach * reach - chord * chord) - (4 / 3) * (dy - chord);
      outward = -atMost(-outward, -path.side * subject.x - across);
    }
    return {
      x: path.side * outward,
      y,
      r,
      presence,
    };
  });
  return { far, foreground };
}

/** One patch of compressible material per sphere. The brush sets the
 * place and load. On release the patch stays where it was touched.
 * Solve the damped spring over the frame, including the critical case
 * at zero Rebound, so a dropped frame can't inject energy. */
export function orbContact() {
  let x = 0;
  let y = 0;
  let pressure = 0;
  let velocity = 0;
  let displaced = 0;
  return (
    dt: number,
    orb: Point & { readonly r: number },
    point: Point | null,
    force: number,
    look: Pick<Look, "squish" | "rebound">,
  ) => {
    let target = 0;
    if (point && dt > 0) {
      const dx = (point.x - orb.x) / orb.r;
      const dy = (point.y - orb.y) / orb.r;
      target = force * (1 - smoothstep(0.96, 1.34, Math.hypot(dx, dy)));
      if (target > 0) {
        const rate = Math.abs(pressure) < 0.01 ? Infinity : 19;
        x = damp(x, dx, rate, dt);
        y = damp(y, dy, rate, dt);
      }
    }
    // The hand loads the surface quickly. Unloaded it crosses rest in
    // a quarter second, then returns in a single much smaller arc.
    const frequency = target > 0 ? 13 : 9.8;
    const decay = frequency / (1 + (target > 0 ? 0.45 : 1.02) * look.rebound);
    const rate = Math.sqrt(frequency * frequency - decay * decay);
    const envelope = Math.exp(-decay * dt);
    const sine = rate === 0 ? dt : Math.sin(rate * dt) / rate;
    const cosine = Math.cos(rate * dt);
    const offset = pressure - target;
    pressure = target + envelope * (offset * (cosine + decay * sine) + velocity * sine);
    velocity =
      envelope * (velocity * (cosine - decay * sine) - frequency * frequency * offset * sine);
    // Neighbouring material follows a fraction later than the hollow.
    displaced = damp(displaced, pressure, 18, dt);
    const dent = (load: number) => MAX_DENT * Math.tanh(0.53 * look.squish * load);
    return { x, y, depth: dent(pressure), displaced: dent(displaced) };
  };
}
