/**
 * How an Astral instrument stands on the scene kit, whatever draws it: the
 * eye on it, the pointer over its frame, the lamp's arm, the page's events
 * and the sky's slow pass.
 */
import { offscreenPass, type SceneStage } from "@kb/scene-gpu";
import type { Vector3 } from "three/webgpu";
import { TAU } from "../scene/math";
import type { Reactions } from "../scene/reactions";
import type { BackdropLayout, GpuBackdropInit } from "../gpu/gpu-scene";

/**
 * The camera: orthographic, as a technical drawing is projected, the frame
 * one world unit high at any depth, so world units are frame units; it
 * stands back far enough that every part lies before it.
 */
export const PROJECTION = { kind: "orthographic", height: 1 } as const;
export const EYE = 4;

/** A point on the frame (frame units), or on the element (pixels). */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** The pointer over the frame (frame units) and how near it is; at rest, over the hero and not near. */
export interface Over extends Point {
  readonly near: number;
}

/** A point of an element `size` large, on the frame: height 1, centre 0, y up. */
export const framePoint = (
  size: { readonly width: number; readonly height: number },
  { x, y }: Point,
): Point => ({
  x: (x - size.width / 2) / size.height,
  y: (size.height / 2 - y) / size.height,
});

/** The pointer's presses on the frame, the latest held until a frame takes it. */
export function presses(
  stage: SceneStage,
  pointer: GpuBackdropInit["pointer"],
  onFrame: (at: Point) => Point,
) {
  let held: Point | null = null;
  const stop = pointer.onPress?.((at) => {
    if (stage.reduced()) return;
    held = onFrame(at);
    stage.invalidate();
  });
  return {
    take: (): Point | null => {
      const taken = held;
      held = null;
      return taken;
    },
    stop: () => stop?.(),
  };
}

/** How the eye drifts round an instrument, -1–1: two unrelated periods, from `phase`. */
export const driftWave = (time: number, period: number, phase: number): number =>
  0.62 * Math.sin((TAU * time) / period + phase) +
  0.38 * Math.sin((TAU * time) / (period * 1.618) + phase * 1.7);

/** The lamp's response to the pointer: quick to follow, slow to return (s). */
const LAMP_ATTACK = 0.3;
const LAMP_RELEASE = 0.55;

/** A lamp's arm: where it rests (a direction), and how far it swings toward the pointer, per frame height it is away. */
export interface LampArm {
  readonly rest: Vector3;
  readonly reach: number;
}

/** The lamp swung on `arm` toward the pointer: quick to follow, slow to return. */
export function swingLamp(
  lamp: Vector3,
  { rest, reach }: LampArm,
  over: Over,
  anchor: Point,
  dt: number,
) {
  if (dt <= 0) return;
  const pull = reach * over.near;
  const aim = rest.clone();
  aim.x += (over.x - anchor.x) * pull;
  aim.y += (over.y - anchor.y) * pull;
  aim.normalize();
  const toward = aim.distanceToSquared(rest) > lamp.distanceToSquared(rest);
  lamp.lerp(aim, 1 - Math.exp(-dt / (toward ? LAMP_ATTACK : LAMP_RELEASE))).normalize();
}

/** When the owner's writes have stirred the scene this much, it is one event; it rearms below `REARM`. */
const STIR_EVENT = 0.35;
const REARM = 0.15;

/** What the owner did, as one event: a write (once its stir passes a mark), a page change, something noticed. */
export function ownerEvents() {
  let armed = true;
  let navigated = Infinity;
  let noticed = 0;
  return (reactions: Reactions): boolean => {
    let event = false;
    if (armed && reactions.stir > STIR_EVENT) {
      armed = false;
      event = true;
    } else if (!armed && reactions.stir < REARM) armed = true;
    const since = reactions.sinceNavigate();
    if (since < navigated) event = true;
    navigated = since;
    if (reactions.noticed.count !== noticed) {
      noticed = reactions.noticed.count;
      event = true;
    }
    return event;
  };
}

/** The sky's slow fields: how often they are drawn again (s), and their texels per CSS pixel. */
const SLOW_EVERY = 0.25;
const SLOW_TEXEL = 0.5;

/** A sky's slow fields, drawn by `draw`: soft, a texel about every other CSS pixel, drawn again a few times a second and on a new layout. */
export function slowFields(stage: SceneStage, draw: Parameters<typeof offscreenPass>[1]) {
  const pass = offscreenPass(stage.renderer, draw, { history: false });
  let since = Infinity;
  return {
    picture: pass.picture,
    layout: ({ width, height }: BackdropLayout) => {
      pass.setSize(width * SLOW_TEXEL, height * SLOW_TEXEL);
      since = Infinity;
    },
    frame: (dt: number) => {
      since += dt;
      if (since < SLOW_EVERY && dt > 0) return;
      pass.render();
      since = 0;
    },
    dispose: () => pass.dispose(),
  };
}
