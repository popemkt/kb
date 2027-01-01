/** A displaced sea mirrors a slower, volumetric sky pass. A third, small
 * target carries only the local disturbances left by the hand. */
import { uv } from "three/tsl";
import { breeze, lightContact, moonPhase } from "./breeze";
import { WAKE_DEPTH, FORESHORTENING } from "./surface";
import { cumulus, placeBanks } from "./cumulus";
import { offscreenPass, type SceneStage } from "@kb/scene-gpu";
import { pointerLean } from "../scene/lean";
import type { Reactions } from "../scene/reactions";
import { variation } from "../scene/seed";
import {
  mountBackdrop,
  type BackdropParts,
  type GpuBackdropInit,
  type GpuBackdropScene,
  groundsOf,
} from "../gpu/gpu-scene";
import { HORIZON, skyFrame, toonSeaUniforms } from "./toon-sea-shader";
import { toonSeaTuning } from "./toon-sea-tuning";
import { skyFragment } from "./sky";
import { ocean } from "./ocean";
import { wakeFragment, trail, type Stroke } from "./wake";
/** How fast the camera and the sun's glint close on the pointer (per second). */
const FOLLOW = 4.7;

function seaCamera(u: ReturnType<typeof toonSeaUniforms>) {
  const lean = pointerLean(FOLLOW);
  let x0 = 0.5,
    y0 = 0.825;
  return {
    aim: (x: number, y: number) => {
      x0 = x;
      y0 = y;
    },
    move: (dt: number, reactions: Reactions, width: number, height: number, parallax: number) => {
      const { pointer } = reactions;
      const turn = u.tilt.value;
      const ease = 1 - Math.exp(-dt * FOLLOW);
      const previousX = turn.x,
        previousY = turn.y;
      const { x, y } = lean.follow(dt, reactions, { width, height }, parallax);
      turn.set(x, y);
      u.sun.value.set(x0 + (turn.x * 0.037) / u.aspect.value, y0 + turn.y * 0.019);
      const dist = Math.hypot(
        (pointer.x / width - x0) * u.aspect.value,
        1 - pointer.y / height - y0,
      );
      u.catchLight.value +=
        (pointer.near * Math.exp(-dist * dist * 19) - u.catchLight.value) * ease;

      return Math.abs(turn.x - previousX) + Math.abs(turn.y - previousY);
    },
  };
}

function skyGesture(u: ReturnType<typeof toonSeaUniforms>, gust: ReturnType<typeof breeze>) {
  const touch = lightContact();
  const phase = moonPhase();
  const sun = { reach: 0.061, crossing: 0.34 };
  const moon = { reach: 0.076, crossing: 0.29 };
  function distance(air: Stroke | null) {
    const light = u.sun.value;
    return air ? Math.hypot(air.x - light.x * u.aspect.value, air.y - light.y) : Infinity;
  }
  const moonAt = (at: Stroke) => u.dark.value > 0 && distance(at) < moon.reach;
  function update(dt: number, air: Stroke | null, pressed: boolean) {
    const disc = u.dark.value ? moon : sun;
    const contact = touch(dt, distance(air), disc.reach, pressed, disc.crossing);
    const angle = phase.advance(dt);
    u.moon.value.set(Math.sin(angle), Math.cos(angle));
    // The light reflected on the water and in the lens follows the lit area.
    const lit = 1 + u.moon.value.y;
    const brightness = Math.min(1, lit / 0.37) + Math.max(0, lit - 0.37) * 0.18;
    u.radiance.value = u.dark.value ? brightness : 1;
    u.contactGain.value = contact.strength * (1 - u.calm.value) * u.radiance.value;
    u.contact.value = contact.age;
    const blowing = gust.update(dt, air, 1 - u.calm.value, pressed ? 0.16 : 0, u.brush.value);
    return blowing || contact.age < 1.5;
  }
  return { moonAt, nextPhase: phase.tap, update };
}

/** Studio values passed directly to the shaders. Camera and wake also
 * depend on the current gesture and are evaluated each frame. */
const LOOK_UNIFORMS = [
  "swell",
  "brush",
  "plankton",
  "sparks",
  "clouds",
  "foam",
  "flare",
  "glitter",
] as const;

function toonSea(stage: SceneStage, init: GpuBackdropInit): BackdropParts {
  const vary = variation(init.seed);
  const u = toonSeaUniforms();
  let look = toonSeaTuning(init.knobs);
  u.time.value = vary.range("tide", 0, 154);
  u.wind.value = vary.range("clouds", -1, 1);
  const grounds = groundsOf(stage);
  const wake = offscreenPass(stage.renderer, (inputs) => wakeFragment(u, inputs), {
    history: true,
  });
  const brush = trail();
  const bank = cumulus(vary.stream("thermals"));
  const gust = breeze(
    vary.stream("tufts"),
    (x, y) => bank.contains(u.left.value, x, y) || bank.contains(u.right.value, x, y),
  );
  const skyContact = skyGesture(u, gust);
  const sky = offscreenPass(
    stage.renderer,
    () => skyFragment(u, bank.model, gust.field, gust.tufts),
    {
      history: false,
      mipmapped: true,
    },
  );
  // Prefilter before reflection so a sunlit cloud rim never becomes a wire across a swell.
  const mirror = offscreenPass(stage.renderer, () => sky.picture(uv()), { history: false });
  stage.scene.backgroundNode = skyFrame(u, sky.picture, grounds);
  const sea = ocean(u, mirror.picture, wake.picture, grounds);
  stage.scene.add(sea);
  let width = 1,
    height = 1,
    sinceSky = Infinity;
  const camera = seaCamera(u);
  let tap: Stroke | null = null;
  const projectHand = (point: Stroke) => ({ x: point.x / height, y: 1 - point.y / height });
  const repeatAt = (point: Stroke) => !init.reducedMotion && skyContact.moonAt(projectHand(point));
  const stop = init.pointer.onPress?.((point) => {
    if (init.reducedMotion) return;
    // Register every phase change, even if two presses arrive between frames.
    if (repeatAt(point)) skyContact.nextPhase();
    tap = point;
    stage.invalidate();
  }, repeatAt);
  return {
    panel: { x: 0.221, y: 0.173, scale: 1, presence: 1 },
    wide: { x: 0.54, y: 0.166, scale: 1, presence: 1 },
    layout: (layout) => {
      const { anchor, quality } = layout;
      ({ width, height } = layout);
      u.aspect.value = width / height;
      camera.aim(0.5 + anchor.x / u.aspect.value, 0.5 + anchor.y);
      const share = Math.min(1.4, window.devicePixelRatio || 1) * (0.64 + 0.36 * quality);
      sky.setSize(width * share, height * share * (1 - HORIZON));
      mirror.setSize(54 * u.aspect.value, 54 * (1 - HORIZON));
      gust.size(u.aspect.value);
      wake.setSize(164 * u.aspect.value, 164 * WAKE_DEPTH * FORESHORTENING);
      sinceSky = Infinity;
      return anchor;
    },
    setLook: (next) => {
      look = toonSeaTuning(next.knobs);
      for (const key of LOOK_UNIFORMS) u[key].value = look[key];
      bank.shape(look.clouds);
      u.dark.value = next.dark ? 1 : 0;
      stage.setBloom(next.dark ? 0.144 : 0.055);
      sinceSky = Infinity;
    },
    frame: (dt, reactions) => {
      const { calm, stir } = reactions;
      u.calm.value = calm;
      u.stir.value = stir;
      u.time.value += dt * (1 - 0.53 * calm);
      u.wind.value += dt * 0.012 * (1 - calm);
      const movement = camera.move(dt, reactions, width, height, look.parallax);
      placeBanks(u);
      const hand = tap ?? init.pointer.now();
      const finger = hand ? projectHand(hand) : null;
      const air = finger && finger.y > HORIZON ? finger : null;
      // Layout and invalidation can request a still frame before the
      // next tick. Consume the press once, when time actually advances.
      const pressed = tap !== null && dt > 0;
      const skyActive = skyContact.update(dt, air, pressed);
      const point =
        finger && finger.y <= HORIZON ? { x: finger.x, y: finger.y * FORESHORTENING } : null;
      const exposure = brush(dt, point, pressed && point !== null, (a, b, pressure) => {
        u.hand.value.set(a.x, a.y, b.x, b.y);
        u.pressure.value = pressure;
        wake.render();
        tap = null;
      });
      u.agitation.value = look.wake * (1 - calm) * exposure;
      if (pressed && !point) tap = null;
      sinceSky += dt;
      if (sinceSky >= 0.07 || dt === 0 || movement > 0.001 || (sinceSky >= 0.028 && skyActive)) {
        sky.render();
        mirror.render();
        sinceSky = 0;
      }
    },
    dispose: () => {
      stage.scene.remove(sea);
      sea.material.dispose();
      sea.geometry.dispose();
      bank.model.dispose();
      gust.dispose();
      mirror.dispose();
      sky.dispose();
      stop?.();
      wake.dispose();
    },
  };
}
export function mountToonSea(host: HTMLElement, init: GpuBackdropInit): Promise<GpuBackdropScene> {
  return mountBackdrop(
    host,
    init,
    {
      bloom: { strength: 0.16, radius: 0.39 },
      lens: { aberration: 0.0013, streak: 0.085, grain: 0.013 },
      fadeSpace: "display",
      feather: { sides: 0, top: 0, bottom: 0.142 },
    },
    toonSea,
  );
}
