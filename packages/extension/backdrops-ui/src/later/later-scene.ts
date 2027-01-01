/**
 * Later, mounted: the eye over the water, the rings where their law has them
 * now, and what the page and the pointer do to them. One world, drawn by
 * whichever hand the load has drawn (`open-sky/hand.ts`).
 */
import { PerspectiveCamera, Scene } from "three/webgpu";
import { LATER } from "@kb/backdrops";
import { knobValue } from "@kb/model";
import type { SceneStage } from "@kb/scene-gpu";
import {
  groundsOf,
  mountBackdrop,
  type BackdropParts,
  type GpuBackdropInit,
  type GpuBackdropScene,
} from "../gpu/gpu-scene";
import { skyful } from "../open-sky/billows";
import { mediumOf, type Medium } from "../open-sky/hand";
import { inkOf } from "../open-sky/ink";
import { openSky } from "../open-sky/open-sky";
import { paletteOf, pixelPicture } from "../open-sky/pixels";
import type { Reactions } from "../scene/reactions";
import { clamp, damp } from "../scene/math";
import type { Rng } from "../scene/rng";
import { variation, type Variation } from "../scene/seed";
import { exposed, laterUniforms, type Later, type Show } from "./air";
import { far } from "./far";
import { line } from "./line";
import {
  chime,
  facing,
  goOver,
  KEEPER,
  missOf,
  nowAt,
  PLATFORM_AT,
  RINGS,
  settle,
  STRETCH,
  sway,
  waterUnder,
  type Ray,
  type Standing,
} from "./plan";
import { platform } from "./platform";
import { rings } from "./rings";
import { touches, water, waterMirror, type Touches, type View } from "./water";

/** The tangent of half the frame's height. */
const HALF = 0.37;
/** How high over the water the eye is. */
const EYE = 2.75;
/** Where the platform stands from straight ahead, in frame heights. */
const ASIDE = PLATFORM_AT.x / -PLATFORM_AT.z / (HALF * 2);

/** What the day's own colours lack: the train and the machine, a lamp, skin, and the dark of a line. */
const KEPT = ["d8404a", "8a2440", "ffd27a", "fff6d8", "f0b898", "1a1838", "ffffff", "58b88a"].map(
  inkOf,
);

/** How often pixel art moves: on fours, as it was always animated. */
const BEAT = 1 / 15;

/** The world in one hand: what the stage shows of it, and how to lay it out and draw it. */
function drawnBy(medium: Medium, stage: SceneStage, u: Later, touched: Touches, vary: Variation) {
  const grounds = groundsOf(stage);
  const sky = openSky(stage.renderer, {
    path: { noon: 0.16, swing: 0.5 },
    clouds: skyful(vary.stream("clouds"), { great: vary.range("great", -0.85, -0.6), cover: 1 }),
    vary,
    medium,
  });
  const onPage: Show = (shown) => exposed(u, grounds, shown);
  const dotted = medium === "pixel";
  const world = dotted ? new Scene() : stage.scene;
  const show: Show = dotted ? (shown) => shown : onPage;
  const eye = dotted ? new PerspectiveCamera(40, 1, 0.3, 7000) : stage.camera;
  const mirror = waterMirror(stage.renderer, world);
  const sea = water(u, sky, show, mirror, touched);
  const meshes = [
    rings(u, sky, show),
    sea,
    far(u, sky, show),
    line(u, sky, show),
    platform(u, sky, show),
  ];
  world.add(...meshes);
  const dots = dotted ? pixelPicture(stage.renderer, world, paletteOf(56, KEPT), onPage) : null;
  if (dots) stage.scene.add(dots.fill);
  let sinceBeat = Infinity;
  /** The window on the picture, past the frame's edge by what the last dots stick out. */
  let pane = { width: 1, height: 1 };

  return {
    size: (view: View, quality: number) => {
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const { width, height, half } = view;
      const laid = dots?.setSize(width, height, ratio);
      const fine = laid ? 1 / laid.dot : ratio;
      pane = laid
        ? { width: laid.columns * laid.dot, height: laid.rows * laid.dot }
        : { width, height };
      u.pixel.value = (2 * half) / (height * fine);
      u.lines.value = height * fine;
      mirror.size(view, laid ? fine : 0.35 * ratio * (0.5 + 0.5 * quality));
      sinceBeat = Infinity;
    },
    draw: (view: View, dt: number) => {
      sinceBeat += dt;
      if (dots && dt > 0 && sinceBeat < BEAT) return;
      sinceBeat = 0;
      const { width, height, half, ahead, eye: from } = view;
      eye.fov = (Math.atan(half) * 360) / Math.PI;
      eye.position.set(from.x, from.y, from.z);
      eye.setViewOffset(
        width,
        height,
        width / 2 - ahead.x,
        height / 2 - ahead.y,
        pane.width,
        pane.height,
      );
      eye.updateMatrixWorld();
      mirror.aim(view);
      mirror.render(sea);
      dots?.render(eye);
    },
    dispose: () => {
      for (const mesh of meshes) {
        world.remove(mesh);
        mesh.geometry.dispose();
        for (const material of [mesh.material].flat()) material.dispose();
      }
      if (dots) stage.scene.remove(dots.fill);
      dots?.dispose();
      mirror.dispose();
      sky.dispose();
    },
  };
}

/** How far over the water a hand reaches, and how long it lies still before something else touches it. */
const REACH = 110;
const QUIET = 3.4;

/** What the hand does: a ring it passes swings after it, one it presses goes right over, and the water rings where it is touched. */
function handling(standing: readonly Standing[], touched: Touches, rng: Rng) {
  let last: Ray | null = null;
  const nearest = (ray: Ray): Standing | null => {
    const under = standing.filter((ring) => missOf(ring, ray) < 1.12);
    // The one in front: the eye sees it first.
    return under.reduce<Standing | null>(
      (a, b) => (a === null || b.plan.z > a.plan.z ? b : a),
      null,
    );
  };
  return {
    press: (ray: Ray) => {
      const ring = nearest(ray);
      if (ring) goOver(ring);
      const at = waterUnder(ray, REACH);
      if (at) touched.touch(at.x, at.z, 1);
    },
    pass: (ray: Ray | null, dt: number, calm: number) => {
      const moved =
        ray && last && dt > 0 ? clamp((ray.x - last.x) / Math.max(dt, 0.008), -4, 4) : 0;
      last = ray;
      if (ray && moved !== 0) {
        for (const ring of standing) {
          if (missOf(ring, ray) < 1.15) {
            ring.spin += moved * dt * 2.2 * Math.min(1, 24 / ring.plan.radius + 0.25) * (1 - calm);
          }
        }
        const at = waterUnder(ray, REACH);
        const before = at ? touched.last(at.x, at.z) : null;
        if (at && before && (before.far > 2.4 || before.ago > 1.4)) {
          touched.touch(at.x, at.z, Math.min(0.8, 0.3 + Math.abs(moved) * 0.4) * (1 - calm));
        }
      }
      // Left alone, something still touches it now and then: a fish, a drop from a ring.
      if (touched.last(0, 0).ago > QUIET) {
        touched.touch(rng.range(-8, 13), -rng.range(9, 32), 0.45);
      }
    },
  };
}

/** What happens on the page runs out along the rings as light: a write, a move to another page, a word from elsewhere. */
function bell() {
  let since = Infinity;
  let heard = { stir: 0, count: 0 };
  return (dt: number, { stir, startle, noticed, sinceNavigate }: Reactions) => {
    since += dt;
    const struck =
      stir > heard.stir + 0.08 ||
      sinceNavigate() <= dt ||
      (startle > 0 && noticed.count !== heard.count);
    if (struck && since > 1.2) since = 0;
    heard = { stir, count: noticed.count };
    return since;
  };
}

function later(stage: SceneStage, init: GpuBackdropInit): BackdropParts {
  const vary = variation(init.seed);
  const u = laterUniforms();
  const touched = touches();
  let medium = mediumOf(init.variant);
  let drawn = drawnBy(medium, stage, u, touched, vary);

  const standing: Standing[] = RINGS.map((plan) => ({ plan, turn: 0, spin: 0 }));
  const start = vary.range("hour", 0.04, 0.66);
  const view: { -readonly [K in keyof View]: View[K] } = {
    half: HALF,
    width: 1,
    height: 1,
    ahead: { x: 0, y: 0 },
    eye: { x: 0, y: EYE, z: 0 },
  };
  let dark = init.dark;
  let hoursEach = 1;
  let elapsed = 0;
  let quality = 1;
  let sinceWrite = Infinity;
  const head = { x: 0, y: 0 };
  const hand = handling(standing, touched, vary.stream("drops"));
  const rung = bell();
  /** The line from the eye through a point of the frame. */
  const rayTo = ({ x, y }: { readonly x: number; readonly y: number }): Ray => {
    const perPixel = (2 * view.half) / view.height;
    return { from: view.eye, x: (x - view.ahead.x) * perPixel, y: (view.ahead.y - y) * perPixel };
  };
  const stop = init.pointer.onPress?.((at) => {
    if (init.reducedMotion) return;
    hand.press(rayTo(at));
    stage.invalidate();
  });

  const place = () => {
    const now = nowAt(elapsed + start * STRETCH, dark);
    u.hour.value = now.hour;
    u.time.value = elapsed;
    for (const [i, { plan, turn }] of standing.entries()) {
      const swaying = sway(plan, i, elapsed);
      const yaw = plan.yaw + turn + swaying.yaw;
      const pitch = plan.pitch + swaying.pitch;
      const bob = Math.sin(elapsed * 0.2 + i) * plan.radius * 0.008;
      u.middles[i]?.set(plan.x, plan.y + bob, plan.z, plan.radius);
      u.faces[i]?.set(...facing(yaw, pitch), plan.band);
      u.hours[i]?.set(hoursEach, chime(i, sinceWrite), 0, 0);
    }
    const last = RINGS.length;
    u.middles[last]?.set(KEEPER.x, KEEPER.y, now.keeper.z, KEEPER.radius);
    u.faces[last]?.set(0, 0, 1, KEEPER.band);
    u.hours[last]?.set(now.keeper.hours, 0, 0, 0);
  };

  return {
    panel: { x: 0.2, y: 0.55, scale: 0.8, presence: 1 },
    wide: { x: 0.52, y: 0.55, scale: 1, presence: 1 },
    layout: ({ width, height, anchor, ...laid }) => {
      quality = laid.quality;
      view.width = width;
      view.height = height;
      view.half = HALF / anchor.scale;
      view.ahead = {
        x: width / 2 + (anchor.x - ASIDE * anchor.scale) * height,
        y: (0.5 - anchor.y) * height,
      };
      drawn.size(view, quality);
      return anchor;
    },
    setLook: (next) => {
      dark = next.dark;
      u.dark.value = dark ? 1 : 0;
      hoursEach = knobValue(next.knobs, LATER.hours);
      u.ripples.value = knobValue(next.knobs, LATER.ripples);
      u.lamps.value = knobValue(next.knobs, LATER.lamps);
      const asked = mediumOf(next.variant);
      if (asked !== medium) {
        drawn.dispose();
        medium = asked;
        drawn = drawnBy(medium, stage, u, touched, vary);
        drawn.size(view, quality);
      }
      stage.setBloom(dark ? 0.16 : 0.05);
    },
    frame: (dt, reactions) => {
      const { calm, pointer } = reactions;
      elapsed += dt * (1 - 0.5 * calm);
      sinceWrite = rung(dt, reactions);
      const reach = pointer.near * (1 - calm);
      head.x = damp(head.x, clamp((pointer.x / view.width) * 2 - 1, -1, 1) * reach, 3, dt);
      head.y = damp(head.y, clamp(1 - (pointer.y / view.height) * 2, -1, 1) * reach, 3, dt);
      view.eye = {
        x: head.x * 1.2 + Math.sin(elapsed * 0.13) * 0.4,
        y: EYE + head.y * 0.5 + Math.sin(elapsed * 0.17) * 0.08,
        z: 0,
      };
      const over = init.pointer.now();
      hand.pass(over && rayTo(over), dt, calm);
      for (const ring of standing) settle(ring, dt);
      touched.advance(dt);
      place();
      drawn.draw(view, dt);
    },
    dispose: () => {
      stop?.();
      drawn.dispose();
    },
  };
}

export function mountLater(host: HTMLElement, init: GpuBackdropInit): Promise<GpuBackdropScene> {
  return mountBackdrop(
    host,
    init,
    {
      projection: { kind: "perspective", fov: 40 },
      near: 0.3,
      far: 7000,
      bloom: { strength: 0.16, radius: 0.5 },
      lens: { aberration: 0, streak: 0, grain: 0.01 },
      fadeSpace: "display",
      feather: { sides: 0, top: 0, bottom: 0.142 },
    },
    later,
  );
}
