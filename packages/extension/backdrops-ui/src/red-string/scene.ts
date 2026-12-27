import { Group, SRGBColorSpace, Texture } from "three/webgpu";
import { disposeGraph, screenFill, type SceneStage } from "@kb/scene-gpu";
import {
  mountBackdrop,
  type BackdropLayout,
  type BackdropParts,
  type GpuBackdropInit,
  type GpuBackdropMount,
} from "../gpu/gpu-scene";
import { variation } from "../scene/seed";
import { lighting } from "./dye";
import type { Rig } from "./rig";
import { knot } from "./knot";
import { loom, TOUCH } from "./loom";
import { atmosphere, evening, night } from "./sky";
import { breeze, occlude, settings, spin, type Pattern } from "./silk";
import { batch } from "./weave";

type Variant = "loom" | "twilight";
const variant = (id: string | null): Variant => (id === "loom" ? "loom" : "twilight");

/** The panorama lives in a chunk only twilight needs. If decoding fails,
 * the same sky has a procedural sunset under the silk. */
async function landscape() {
  const { default: url } = await import("./twilight.webp?inline");
  const blob = await (await fetch(url)).blob();
  const image = await createImageBitmap(blob, { imageOrientation: "flipY" });
  const map = new Texture(image);
  map.colorSpace = SRGBColorSpace;
  map.needsUpdate = true;
  return {
    map,
    dispose: () => {
      image.close();
      map.dispose();
    },
  };
}

export function pattern({ width, height, anchor }: BackdropLayout, id: Variant, ratio: number) {
  const aspect = width / height;
  const x = Math.min(anchor.x, aspect * 0.233);
  const pixel = 360 / (height * ratio);
  const celestial = id === "loom";
  const size = Math.min(anchor.scale, aspect * 0.7);
  const sx = celestial ? Math.min(1, aspect / 2.37) : size;
  const sy = celestial ? 1 : size;
  const hero = { x, y: 0.5 - (celestial ? TOUCH : 113) / 360, scale: celestial ? sx : size };
  // Reserve a little air beyond the last cut fibre, even in a portrait frame.
  const room = ((aspect * 0.5 + x) * 360) / sx;
  return { hero, sx, sy, pixel, hem: Math.max(0, (452 - room) / 262) };
}

function strands(vary: ReturnType<typeof variation>, id: Variant, u: ReturnType<typeof lighting>) {
  const arrangement = id === "loom" ? { cords: loom(vary), rig: undefined } : knot(vary);
  u.matrices = arrangement.rig?.joints.map((j) => j.matrix) ?? [];
  const threads = arrangement.cords.flatMap(spin);
  occlude(threads.filter(({ cord }) => cord.layer === "plait"));
  const layers = Map.groupBy(threads, ({ cord }) => cord.layer);
  return {
    rig: arrangement.rig,
    batches: Array.from(layers, ([layer, list]) => batch(layer, list, u)),
  };
}

function lightScene(u: ReturnType<typeof lighting>, a: ReturnType<ReturnType<typeof breeze>>) {
  u.time.value = a.wind;
  u.camera.value = a.camera;
  u.pulse.value = a.pulse;
  u.warmth.value = a.warmth;
}

function redString(stage: SceneStage, init: GpuBackdropInit): BackdropParts {
  const vary = variation(init.seed);
  const u = lighting();
  u.seed.value = vary.range("star-shift", 0, 20);
  const advance = breeze(vary.phase("wind"), () => layout?.width ?? 780);
  const group = new Group();
  stage.scene.add(group);
  stage.camera.position.z = 190;
  let look = settings(init.knobs);
  let fit: Pattern = { sx: 1, sy: 1, pixel: 1, hem: 0 };
  let layout: BackdropLayout | undefined;
  let batches: ReturnType<typeof batch>[] = [];
  let rig: Rig | undefined;
  let shown: Variant | undefined;
  const cloud = atmosphere(stage, u);
  let bake = false;
  let bakedHeight = 0;
  let painting: Awaited<ReturnType<typeof landscape>> | undefined;
  let loaded: Promise<void> | undefined;
  let gone = false;
  let requested = variant(init.variant);

  function resize(next: BackdropLayout) {
    const { width, height, quality } = next;
    layout = next;
    const placed = pattern(next, shown ?? requested, stage.renderer.getPixelRatio());
    fit = placed;
    const span = (360 * width) / height;
    const hook = placed.hero.x * 360;
    const resolution = Math.round(180 * quality);
    if (
      u.hook.value.x !== hook ||
      u.size.value.x !== span ||
      u.spread.value !== fit.sx ||
      resolution !== bakedHeight
    ) {
      bakedHeight = resolution;
      cloud.setSize((resolution * width) / height, resolution);
      bake = true;
    }
    u.size.value.set(span, 360);
    u.spread.value = fit.sx;
    u.hook.value.set(hook, 113 * (1 - fit.sy));
    rig?.fit(fit);
    for (const b of batches) b.cut(look, fit, quality);
    return placed.hero;
  }

  function build() {
    if (gone || shown === requested) return;
    disposeGraph(group);
    shown = requested;
    const celestial = shown === "loom";
    ({ batches, rig } = strands(vary, shown, u));
    group.add(...batches.map((b) => b.mesh));
    const sky = celestial
      ? night(u, cloud.picture, stage.ground)
      : evening(u, cloud.picture, stage.ground, painting?.map);
    group.add(screenFill(sky));
    if (layout) resize(layout);
    stage.invalidate();
  }

  // Keep the current scene intact until all of the incoming art is ready.
  function select(id: string | null) {
    requested = variant(id);
    if (requested === "loom") {
      build();
      return undefined;
    }
    loaded ??= landscape()
      .catch(() => undefined)
      .then((asset) => {
        if (gone) asset?.dispose();
        else painting = asset;
        return undefined;
      });
    return loaded.then(build);
  }

  return {
    ready: select(init.variant),
    panel: { x: 0.184, y: 0.314, scale: 0.75, presence: 1 },
    wide: { x: 0.512, y: 0.314, scale: 1, presence: 1 },
    setLook(next) {
      look = settings(next.knobs);
      u.rim.value = look.rim;
      u.dark.value = next.dark ? 1 : 0;
      u.water.value = look.water;
      u.stars.value = look.stars;
      void select(next.variant);
    },
    layout: resize,
    frame(dt, r) {
      const unit = 360 / (layout?.height ?? 360);
      const a = advance(
        dt,
        r,
        look,
        (r.pointer.x * unit - u.size.value.x * 0.5 - u.hook.value.x) / fit.sx,
        (r.pointer.y * unit - u.hook.value.y) / fit.sy,
      );

      lightScene(u, a);
      rig?.pose(a);
      if (bake) {
        cloud.render();
        bake = false;
      }
      for (const b of batches) b.draw?.(a, look, fit);
    },
    dispose() {
      gone = true;
      painting?.dispose();
      cloud.dispose();
      disposeGraph(group);
    },
  };
}

export const mountRedString: GpuBackdropMount = (host, init) =>
  mountBackdrop(
    host,
    init,
    {
      projection: { kind: "orthographic", height: 360 },
      bloom: { strength: 0, radius: 0 },
      fadeSpace: "display",
      feather: { sides: 0.031, top: 0.083, bottom: 0.157 },
      lens: { aberration: 0, grain: 0.006, streak: 0 },
    },
    redString,
  );
