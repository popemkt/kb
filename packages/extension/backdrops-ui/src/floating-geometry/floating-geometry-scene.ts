/** Floating geometry. A cut crystal and broken glass over a smoky field. */
import { screenUV } from "three/tsl";
import {
  CustomBlending,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NodeMaterial,
  OneFactor,
  OneMinusSrcAlphaFactor,
  PlaneGeometry,
} from "three/webgpu";
import { offscreenPass, type SceneStage, type TslNode } from "@kb/scene-gpu";
import { hueTurn, variation } from "../scene/seed";
import {
  mountBackdrop,
  type BackdropParts,
  type GpuBackdropInit,
  type GpuBackdropScene,
  groundsOf,
  lightOrInk,
} from "../gpu/gpu-scene.ts";
import { HEAD_HEIGHT } from "../gpu/head";
import { textScrim } from "../gpu/text-scrim";
import { air, glassUniforms, pane, seam, strip } from "./floating-geometry-shader.ts";
import { glassLook, glassView } from "./motion";
import {
  GLASS_WIDE,
  GLASS_PANEL,
  fieldRadius,
  layoutField,
  layoutWeb,
  placeGlass,
  type Sheet,
} from "./web.ts";

/** A change of field radius affects the live count. Give each buffer room
 * for the next folds so a resize can reuse the whole draw, even when a
 * wider region crosses several fold boundaries in quick succession. */
function instanceSpace(count: number) {
  const capacity = 2 ** Math.ceil(Math.log2(count));
  const geometry = new InstancedBufferGeometry();
  const quad = new PlaneGeometry();
  geometry.setIndex(quad.index);
  geometry.setAttribute("position", quad.getAttribute("position"));
  const make = (name: string) => {
    const attr = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
    geometry.setAttribute(name, attr);
    return attr.setUsage(DynamicDrawUsage);
  };
  const finish = make("finish");
  const a = make("cornerA"),
    b = make("cornerB"),
    c = make("cornerC"),
    d = make("cornerD");
  return { geometry, capacity, finish, a, b, c, d, attributes: [finish, a, b, c, d] };
}

/** One draw per surface or seam layer, from the same projected joints. */
function batch(
  stage: SceneStage,
  order: number,
  vertex: TslNode<"vec4">,
  fragment: TslNode<"vec4">,
) {
  const material = new NodeMaterial();
  material.vertexNode = vertex;
  material.fragmentNode = fragment;
  material.depthTest = false;
  material.depthWrite = false;
  material.transparent = true;
  material.blending = CustomBlending;
  material.blendSrc = OneFactor;
  material.blendDst = OneMinusSrcAlphaFactor;
  const mesh = new Mesh(new InstancedBufferGeometry(), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = order;
  stage.scene.add(mesh);
  let space: ReturnType<typeof instanceSpace> | undefined;
  return (sheets: readonly Sheet[], kind: "faces" | "rims") => {
    const count = sheets.reduce((total, s) => total + s[kind].length, 0);
    if (!space || count > space.capacity) {
      space = instanceSpace(count);
      mesh.geometry.dispose();
      mesh.geometry = space.geometry;
    }
    const { finish, a, b, c, d, attributes } = space;
    mesh.geometry.instanceCount = count;
    return () => {
      let i = 0;
      for (const sheet of sheets) {
        for (const part of sheet[kind]) {
          const start = part.a,
            end = part.b,
            third = part.c ?? end,
            fourth = part.d ?? start;
          finish.setXYZW(i, part.light, part.phase, sheet.depth, part.cut);
          a.setXYZW(i, start.x, start.y, start.z, start.heat);
          b.setXYZW(i, end.x, end.y, end.z, end.heat);
          c.setXYZW(i, third.x, third.y, third.z, third.heat);
          d.setXYZW(i, fourth.x, fourth.y, fourth.z, part.d ? fourth.heat : -1);
          i++;
        }
      }
      for (const attr of attributes) attr.needsUpdate = true;
    };
  };
}

const BLOOM = 0.22;

function floatingGeometry(stage: SceneStage, init: GpuBackdropInit): BackdropParts {
  const vary = variation(init.seed);
  const web = layoutWeb(vary);
  const view = glassView(vary);
  const u = glassUniforms(groundsOf(stage), textScrim());
  u.hue.value.set(...hueTurn(vary.range("hue", -0.05, 0.05)));
  const field = offscreenPass(stage.renderer, () => air(u), { history: false });
  stage.scene.backgroundNode = field.picture(screenUV).rgb;
  const surface = pane(u, field.picture);
  const rim = seam(u);
  const layer = (order: number) => {
    const planes = batch(stage, order, strip(u, 0), surface);
    const edges = batch(stage, order + 1, strip(u, 9), rim);
    return (sheets: Sheet[]) => {
      const faces = planes(sheets, "faces");
      const seams = edges(sheets, "rims");
      return {
        sheets,
        update: () => {
          faces();
          seams();
        },
      };
    };
  };
  const spread = layer(1);
  const foreground = layer(3);
  let look = glassLook(init.knobs);
  let near = foreground(web.active(look.shards));
  let radius = 0;
  let far = spread(layoutField(vary, radius));
  let width = 1;
  let height = 1;

  return {
    panel: GLASS_PANEL,
    wide: GLASS_WIDE,
    layout: (layout) => {
      width = layout.width;
      height = layout.height;
      const aspect = width / height;
      const hub = placeGlass(layout.anchor, aspect, vary);
      u.origin.value.set(0.5 + hub.x / aspect, 0.5 - hub.y);
      u.span.value.set(aspect, 1).multiplyScalar(HEAD_HEIGHT / hub.scale);
      u.pixel.value = u.span.value.y / stage.renderer.domElement.height;
      u.lineArea.value = Math.max(1, (0.71 * u.span.value.y) / height);
      u.scrim.layout(layout);
      const texels = 0.48 * layout.quality;
      field.setSize(width * texels, height * texels);
      const next = fieldRadius((aspect * 0.5 + Math.abs(hub.x)) * u.span.value.y);
      if (next !== radius) {
        radius = next;
        far = spread(layoutField(vary, radius));
      }
      return hub;
    },
    setLook: (next) => {
      const update = glassLook(next.knobs);
      if (update.shards !== look.shards) near = foreground(web.active(update.shards));
      look = update;
      u.dark.value = next.dark ? 1 : 0;
      lightOrInk(stage, next, BLOOM);
    },
    frame: (dt, reactions) => {
      const camera = view(dt, reactions, width, height, u.span.value.y);
      const { eye, time, active } = camera;
      u.eye.value.set(eye.x, eye.y);
      const { stir, impulse, ripple } = reactions;
      // Shorten the write envelope, keeping the typing attenuation linear.
      const motion = {
        ...camera,
        look,
        halfSpan: u.span.value.x / 2,
        wave: web.cascade(dt, stir * impulse ** 6),
      };
      for (const part of [far, near]) {
        for (const sheet of part.sheets) sheet.pose(motion);
        part.update();
      }
      u.time.value = time;
      u.key.value.set(web.key.x, web.key.y);
      u.inner.value = web.key.inner;
      u.fill.value.set(web.fill.x, web.fill.y);
      u.gold.value = look.gold * (1 + 0.22 * ripple);
      u.sweep.value = look.sweep * active;
      field.render();
    },
    dispose: field.dispose,
  };
}

export function mountFloatingGeometry(
  host: HTMLElement,
  init: GpuBackdropInit,
): Promise<GpuBackdropScene> {
  return mountBackdrop(
    host,
    init,
    {
      bloom: { strength: BLOOM, radius: 0.56 },
      feather: { sides: 0, top: 0, bottom: 0.052 },
      lens: { aberration: 0, streak: 0, grain: 0.011 },
    },
    floatingGeometry,
  );
}
