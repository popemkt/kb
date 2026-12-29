/** The page supplies the clock, the content anchor and the owner's eased signals. */
import { offscreenPass, type SceneStage } from "@kb/scene-gpu";
import { smoothstep } from "../scene/math";
import { hueTurn, variation } from "../scene/seed";
import {
  mountBackdrop,
  type BackdropParts,
  type GpuBackdropInit,
  type GpuBackdropScene,
  groundsOf,
} from "../gpu/gpu-scene.ts";
import { orbFrame, orbUniforms, orbFragment } from "./orbs-shader";
import { layoutOrbs, orbMotion, orbContact, orbsLook, placeOrbs } from "./orbs";

function gradientOrbs(stage: SceneStage, init: GpuBackdropInit): BackdropParts {
  const pair = layoutOrbs(variation(init.seed));
  const advance = orbMotion();
  const contacts = { rising: orbContact(), departing: orbContact() };
  const u = orbUniforms(pair.far.length, pair.foreground.length);
  const sky = offscreenPass(stage.renderer, () => orbFragment(u), { history: false });
  stage.scene.backgroundNode = orbFrame(u, sky.picture, groundsOf(stage));
  let look = orbsLook(init.knobs);
  let anchor = { x: 0, y: 0, scale: 1 };
  let width = 1;
  let height = 1;
  // Touch has no hover. Give a tap time to compress the same spring.
  let tap: { x: number; y: number; remaining: number } | null = null;
  const stop = init.pointer.onPress?.(({ x, y }) => {
    if (init.reducedMotion) return;
    tap = { x, y, remaining: 0.23 };
    stage.invalidate();
  });
  return {
    panel: pair.panel,
    wide: pair.wide,
    layout: (layout) => {
      ({ width, height, anchor } = layout);
      // The shader filters the nap at the actual texel footprint.
      // The final dither and grain still land at device resolution.
      const texels = 0.45 + 0.55 * layout.quality;
      sky.setSize(width * texels, height * texels);
      u.aspect.value = width / height;
      return anchor;
    },
    setLook: (next) => {
      look = orbsLook(next.knobs);
      u.dark.value = next.dark ? 1 : 0;
      u.glow.value = look.glow;
      u.air.value = look.air;
      u.fluff.value = look.fluff;
    },
    frame: (dt, reactions) => {
      const pointer = reactions.pointer;
      const motion = advance(dt, reactions, {
        x: ((pointer.x - width / 2) / height - anchor.x) / anchor.scale,
        y: 0.5 - pointer.y / height,
      });
      const placed = placeOrbs(pair, { ...anchor, aspect: width / height }, look, motion);
      const brush = tap ?? init.pointer.now();
      const point = brush && { x: (brush.x - width / 2) / height, y: 0.5 - brush.y / height };
      const force = (tap ? 1.45 : 1) * (1 - reactions.calm);
      if (tap && (tap.remaining -= dt) <= 0) tap = null;
      for (const key of ["rising", "departing"] as const) {
        const orb = placed[key];
        // A brush across the text below the small orb should glide past it.
        const reach = key === "departing" && point ? smoothstep(0.12, 0.26, point.y) : 1;
        const patch = contacts[key](dt, orb, point, force * reach, look);
        u[key].contact.value.set(patch.x, patch.y, patch.depth, patch.displaced);
        u[key].body.value.set(orb.x, orb.y, orb.r);
        u[key].light.value.set(orb.lightX, orb.lightY);
      }
      for (const plane of ["far", "foreground"] as const) {
        for (const [i, body] of placed[plane].entries()) {
          u[plane][i]?.value.set(body.x, body.y, body.r, body.presence);
        }
      }
      u.bridge.value = placed.bridge;
      u.turn.value.set(...hueTurn(placed.hue));
      u.current.value = placed.current;
      u.warmth.value = placed.warmth;
      u.afterglow.value = placed.afterglow;
      u.echo.value = placed.echo;
      sky.render();
    },
    dispose: () => {
      stop?.();
      sky.dispose();
    },
  };
}

export function mountGradientOrbs(
  host: HTMLElement,
  init: GpuBackdropInit,
): Promise<GpuBackdropScene> {
  return mountBackdrop(
    host,
    init,
    {
      bloom: { strength: 0, radius: 0 },
      lens: { aberration: 0, streak: 0, grain: 0.009 },
      fadeSpace: "display",
      feather: { sides: 0, top: 0.03, bottom: 0.03 },
    },
    gradientOrbs,
  );
}
