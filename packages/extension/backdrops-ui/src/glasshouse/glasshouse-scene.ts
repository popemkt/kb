import {
  Group,
  PerspectiveCamera,
  Raycaster,
  RenderTarget,
  Scene,
  SRGBColorSpace,
  TextureLoader,
  Vector2,
  Vector3,
} from "three/webgpu";
import { GLASSHOUSE, SPEED_KNOB } from "@kb/backdrops";
import { knobValue } from "@kb/model";
import type { SceneStage } from "@kb/scene-gpu";
import { mountBackdrop, type BackdropParts, type GpuBackdropInit } from "../gpu/gpu-scene";
import { variation } from "../scene/seed";
import { damp, smoothstep } from "../scene/math";
import {
  daylight,
  MIRROR_HEIGHT,
  MIRROR_LEFT,
  MIRROR_WIDTH,
  VALLEY_WIDTH,
  paintLandscape,
} from "./sun";
import { doorway, LINTEL } from "./joinery";
import { meadowBed, seeds } from "./meadow";
import { swing } from "./swing";
import meadowUrl from "./glasshouse.webp";
import cloudUrl from "./clouds.webp";
import hillUrl from "./hills.webp";
import skyUrl from "./sky.webp";
import portalUrl from "./portal.webp";

const DISTANCE = 8.4;
const EYE_X = -0.44;
const DOOR_HEIGHT = 0.657;
const HEIGHT = LINTEL / DOOR_HEIGHT;

/** The point on the horizontal plane that projects to x frame heights
 * from the door when the camera is at rest. */
function groundAt(x: number, z: number) {
  return new Vector3(EYE_X + (x * HEIGHT - EYE_X) * (1 - z / DISTANCE), 0, z);
}

const FOV = (360 / Math.PI) * Math.atan(HEIGHT / (2 * DISTANCE));

/** The off-axis camera keeps the verticals parallel. For the reflection
 * move the eye as far below the water as it stood above, and render only
 * the crop in which a reflection can fall. Both cameras see the same mesh. */
function optics(
  stage: SceneStage,
  bed: ReturnType<typeof meadowBed>,
  u: ReturnType<typeof daylight>,
) {
  const { camera, renderer } = stage;
  const mirror = new RenderTarget(1, 1, { samples: 4 });
  const reflected = new PerspectiveCamera(FOV, 1, 0.1, 20);
  reflected.coordinateSystem = camera.coordinateSystem;
  const view = new Scene();
  const house = new Group();
  view.add(house);
  stage.scene.add(view);
  function place(width: number, height: number, across: number, rise: number) {
    const { foot, scale } = u;
    const size = height * scale.value;
    const pan = across * 0.19;
    const tilt = rise * 0.156;
    const cx = EYE_X + pan;
    const cy = 0.61 - tilt;
    u.eye.value.set(pan, tilt);
    // Off-axis projection keeps z=0 locked to the host's anchor. At
    // infinity the full eye displacement is visible relative to it.
    u.horizon.value.set(-pan / (HEIGHT * VALLEY_WIDTH), tilt / HEIGHT);
    camera.position.set(cx, cy, DISTANCE);
    camera.zoom = scale.value;
    camera.setViewOffset(
      width,
      height,
      -foot.value.x * height - (cx / HEIGHT) * size,
      (0.5 - foot.value.y) * height + (cy / HEIGHT) * size,
      width,
      height,
    );

    camera.updateMatrixWorld();
  }
  function draw() {
    const { x: cx, y: cy } = camera.position;
    reflected.position.set(cx, -cy, DISTANCE);
    reflected.setViewOffset(
      1,
      1,
      0.5 - MIRROR_LEFT - cx / HEIGHT,
      0.5 - MIRROR_HEIGHT - cy / HEIGHT,
      MIRROR_WIDTH,
      MIRROR_HEIGHT,
    );
    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(mirror);
    renderer.render(view, reflected);
    renderer.setRenderTarget(bed.target);
    renderer.render(bed.scene, camera);
    renderer.setRenderTarget(previous);
  }
  return { house, mirror, place, draw };
}

function paintings() {
  const loader = new TextureLoader();
  const images = [
    loader.loadAsync(meadowUrl),
    loader.loadAsync(hillUrl),
    loader.loadAsync(cloudUrl),
    loader.loadAsync(skyUrl),
    loader.loadAsync(portalUrl),
  ] as const;
  return {
    ready: Promise.all(images).then((textures) => {
      for (const texture of textures) texture.colorSpace = SRGBColorSpace;
      const [meadow, hills, clouds, sky, portal] = textures;
      return { meadow, hills, clouds, sky, portal };
    }),
    dispose: () => {
      void Promise.allSettled(images).then((results) => {
        for (const result of results) if (result.status === "fulfilled") result.value.dispose();
      });
    },
  };
}

function glasshouse(stage: SceneStage, init: GpuBackdropInit): BackdropParts {
  const { camera, renderer } = stage;
  const u = daylight();
  const varied = variation(init.seed);
  u.weather.value = varied.range("patina", -2, 2);
  const bed = meadowBed(varied.stream("daisies"), u);
  stage.scene.add(seeds(varied.stream("seeds"), u));
  const plates = paintings();
  const { house, mirror, place, draw } = optics(stage, bed, u);
  let door: ReturnType<typeof doorway> | undefined;
  async function load() {
    const valley = await plates.ready;
    paintLandscape(stage, u, {
      ...valley,
      mirror: mirror.texture,
      bed: bed.target.texture,
    });
    door = doorway(house, u, valley.clouds, valley.portal);
  }
  let width = 1,
    height = 1;

  let time = varied.phase("wind");
  let opening = knobValue(init.knobs, GLASSHOUSE.opening);
  let look = init.knobs;
  const motion = swing(opening);
  const ray = new Raycaster();
  const stop = init.pointer.onPress?.(({ x, y }) => {
    ray.setFromCamera(new Vector2((2 * x) / width - 1, 1 - (2 * y) / height), camera);
    if (ray.intersectObject(house).length > 0) {
      motion.press();
      stage.invalidate();
    }
  });
  const knob = new Vector3();
  let across = 0,
    rise = 0;
  return {
    ready: load(),
    panel: { x: 0.067, y: 0.4295, scale: 0.91, presence: 1 },
    wide: { x: 0.437, y: 0.4295, scale: 1, presence: 1 },
    layout: (layout) => {
      ({ width, height } = layout);
      const { anchor, quality } = layout;
      const scale = Math.min(anchor.scale, (width / height) * 1.51);
      const x = Math.min(width / height / 2 - 0.396 * scale, anchor.x);
      u.scale.value = scale;
      u.foot.value.set(x, 0.5 - anchor.y + (DOOR_HEIGHT * scale) / 2);
      u.aspect.value = width / height;
      bed.layout(width / height, groundAt, quality);
      const pixels = height * scale * renderer.getPixelRatio() * (0.41 + 0.36 * quality);
      mirror.setSize(Math.ceil(MIRROR_WIDTH * pixels), Math.ceil(MIRROR_HEIGHT * pixels));
      return { ...anchor, x, scale };
    },
    setLook: (next) => {
      look = next.knobs;
      u.dark.value = next.dark ? 1 : 0;
      u.sun.value = knobValue(look, GLASSHOUSE.sunlight);
      u.spill.value = knobValue(look, GLASSHOUSE.spill);
      const value = knobValue(look, GLASSHOUSE.opening);
      if (value !== opening) motion.scrub(value);
      opening = value;
    },
    frame: (dt, r) => {
      if (!door) return;
      const size = height * u.scale.value;
      const { x, y, near } = r.pointer;
      const still = stage.reduced() || knobValue(look, SPEED_KNOB) === 0;
      const travel = knobValue(look, GLASSHOUSE.parallax);
      const movement = (1 - r.calm * 0.91) * travel;
      // The camera's idle excursion reaches its full size at the default
      // setting. Turning up the pointer gain should not amplify the drift.
      const idle = Math.min(1, travel / GLASSHOUSE.parallax.default) * (1 - r.calm * 0.91);
      const drift = Math.sin(time * 0.273) * 0.092 + Math.sin(time * 0.491) * 0.041;
      const pan = Math.tanh(3.1 * (x / width - 0.5)) * near * movement + drift * idle;
      const tilt = (y / height - 0.5) * near * movement + Math.sin(time * 0.351) * 0.045 * idle;
      across = still || travel === 0 ? 0 : damp(across, pan, 4, dt);
      rise = still || travel === 0 ? 0 : damp(rise, tilt, 4, dt);
      place(width, height, across, rise);
      door.handle.getWorldPosition(knob).project(camera);
      const approach =
        Math.hypot(((knob.x + 1) * width) / 2 - x, ((1 - knob.y) * height) / 2 - y) / size;
      const state = motion.advance(
        dt,
        (1 - smoothstep(0.03, 0.19, approach)) * near * (1 - r.calm),
        still,
      );
      time += dt * (1 - r.calm * 0.81);
      u.time.value = time;
      u.wind.value = knobValue(look, GLASSHOUSE.breeze) * (1 - r.calm * 0.66);
      u.breeze.value =
        (Math.sin(time * 1.19) * 0.64 + Math.sin(time * 0.793) * 0.43) * u.wind.value;
      u.hint.value = state.hint;
      u.open.value = state.opening;
      u.wave.value = r.stir + Math.abs(state.jolt) * 0.23;
      u.water.value = knobValue(look, GLASSHOUSE.water) * (1 - 0.76 * r.calm);
      door.pivot.rotation.y = state.angle;
      door.sole();
      door.handle.rotation.z = -state.turn * 0.98;
      door.inside.rotation.z = state.turn * 0.98;
      door.charm.rotation.z =
        state.turn * 1.19 +
        Math.sin(time * 2.76) * 0.086 * knobValue(look, GLASSHOUSE.breeze) +
        state.jolt * 0.12;
      draw();
    },
    dispose: () => {
      stop?.();
      mirror.dispose();
      bed.dispose();
      plates.dispose();
    },
  };
}

export const mountGlasshouse = (host: HTMLElement, init: GpuBackdropInit) =>
  mountBackdrop(
    host,
    init,
    {
      projection: { kind: "perspective", fov: FOV },
      bloom: { strength: 0.066, radius: 0.24 },
      lens: { aberration: 0, streak: 0, grain: 0.009 },
      fadeSpace: "display",
      feather: { sides: 0.012, top: 0.018, bottom: 0.028 },
    },
    glasshouse,
  );
