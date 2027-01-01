import { MIGRATION } from "@kb/backdrops";
import { knobValue } from "@kb/model";
import { mountBackdrop, groundsOf, type GpuBackdropMount } from "../gpu/gpu-scene";
import { variation } from "../scene/seed";
import { uniforms } from "./light";
import { billows, currents } from "./fields";
import { pod, dolly } from "./passage";
import { painting } from "./painting";
import { offscreenPass } from "@kb/scene-gpu";
import { migration } from "./crossing";
import { oceans } from "./tide";
import { almanac } from "./chart";

export const mountMigration: GpuBackdropMount = (host, init) =>
  mountBackdrop(
    host,
    init,
    {
      bloom: { strength: 0, radius: 0.39 },
      lens: { aberration: 0.00045, streak: 0, grain: 0.008 },
      fadeSpace: "display",
      feather: { sides: 0, top: 0, bottom: 0.083 },
    },
    (stage, mount) => {
      const vary = variation(mount.seed);
      const noise = currents(vary.stream("tide")),
        bank = billows(vary.stream("billows")),
        sheet = painting();
      const u = uniforms(noise);
      const eye = dolly();
      const sun = vary.range("sun", 0.5, 0.556);
      let passage = vary.range("arrival", -0.22, 0.22),
        pace = 1,
        width = 1,
        height = 1;
      const release = mount.pointer.onPress?.(({ x, y }) => {
        if (mount.reducedMotion) return;
        u.press.value.set(
          (x - width / 2) / height - u.center.value.x,
          y / height - u.center.value.y,
          0,
        );
        stage.invalidate();
      });
      const map = almanac(vary.stream("stars"));
      // A signed distance in alpha keeps the whale's two palettes registered
      // to the moving water, even when its pass runs at a lower density.
      const world = offscreenPass(stage.renderer, () => oceans(u, bank, sheet, map), {
        history: false,
      });
      stage.scene.backgroundNode = migration(u, world.picture, sheet, groundsOf(stage));
      return {
        panel: { x: 0.023, y: 0.454, scale: 0.48, presence: 1 },
        wide: { x: 0.073, y: 0.461, scale: 1, presence: 1 },
        layout: (layout) => {
          ({ width, height } = layout);
          const { anchor } = layout;
          u.aspect.value = width / height;
          u.zoom.value = anchor.scale;
          u.center.value.set(anchor.x, 0.5 - anchor.y - 0.461);
          const density =
            Math.min(1.51, window.devicePixelRatio || 1) * (0.66 + 0.34 * layout.quality);
          world.setSize(width * density, height * density);
          return anchor;
        },
        setLook: (look) => {
          u.dark.value = look.dark ? 1 : 0;
          pace = knobValue(look.knobs, MIGRATION.current);
          u.glow.value = knobValue(look.knobs, MIGRATION.glow);
          u.radiance.value = knobValue(look.knobs, MIGRATION.sun);
          u.stars.value = knobValue(look.knobs, MIGRATION.stars);
        },
        frame: (dt, r) => {
          const delta = dt * (1 - 0.66 * r.calm);
          u.time.value += delta;
          passage += delta * pace;
          const shift = eye(dt, r, width, height),
            scale = u.zoom.value;
          u.tilt.value.set(shift.x * scale, shift.y);
          u.sun.value.set((sun + shift.x * 0.007) * scale, 0.265 + shift.y * 0.006);
          const { mother, calf, next } = pod(passage, scale, u.time.value);
          u.body.value.set(mother.x, mother.y, mother.size, mother.pitch);
          u.calf.value.set(calf.x, calf.y, calf.size, calf.pitch);
          u.next.value.set(next.x, next.y, next.size, next.pitch);
          u.visible.value.set(mother.visibility, calf.visibility, next.visibility);
          u.age.value = mother.age;
          u.press.value.z = Math.min(5, u.press.value.z + dt);
          u.wave.value.set(Math.min(10, r.sinceNavigate()), r.ripple);
          u.light.value = r.impulse;
          world.render();
        },
        dispose: () => {
          release?.();
          map.dispose();
          world.dispose();
          sheet.dispose();
          noise.dispose();
          bank.dispose();
        },
      };
    },
  );
