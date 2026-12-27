/** The page supplies the clock, the content anchor and the owner's eased signals. */
import { offscreenPass, type SceneStage } from "@kb/scene-gpu";
import { hueTurn, variation } from "../scene/seed";
import {
  mountBackdrop,
  type BackdropParts,
  type GpuBackdropInit,
  type GpuBackdropScene,
  groundsOf,
} from "../gpu/gpu-scene.ts";
import { orbFrame, orbUniforms, orbFragment } from "./orbs-shader";
import { layoutOrbs, ORB_FRAMING, orbMotion, orbsLook, placeOrbs } from "./orbs";

function gradientOrbs(stage: SceneStage, init: GpuBackdropInit): BackdropParts {
  const pair = layoutOrbs(variation(init.seed));
  const advance = orbMotion();
  const u = orbUniforms();
  const sky = offscreenPass(stage.renderer, () => orbFragment(u), { history: false });
  stage.scene.backgroundNode = orbFrame(u, sky.picture, groundsOf(stage));
  let look = orbsLook(init.knobs);
  let anchor = { x: 0, y: 0, scale: 1 };
  let width = 1;
  let height = 1;
  return {
    ...ORB_FRAMING,
    layout: (layout) => {
      ({ width, height, anchor } = layout);
      // The smallest feature is a diffuse limb several CSS pixels wide.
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
    },
    frame: (dt, reactions) => {
      const pointer = reactions.pointer;
      const motion = advance(dt, reactions, {
        x: ((pointer.x - width / 2) / height - anchor.x) / anchor.scale,
        y: 0.5 - pointer.y / height,
      });
      const placed = placeOrbs(pair, { ...anchor, aspect: width / height }, look, motion);
      for (const key of ["rising", "departing"] as const) {
        const orb = placed[key];
        u[key].body.value.set(orb.x, orb.y, orb.r);
        u[key].light.value.set(orb.lightX, orb.lightY);
      }
      u.far.value.set(placed.far.x, placed.far.y, placed.far.presence);
      u.bridge.value = placed.bridge;
      u.turn.value.set(...hueTurn(placed.hue));
      u.current.value = placed.current;
      u.warmth.value = placed.warmth;
      u.afterglow.value = placed.afterglow;
      u.echo.value = placed.echo;
      sky.render();
    },
    dispose: sky.dispose,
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
