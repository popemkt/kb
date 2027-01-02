/**
 * Down Is the Line, mounted: the eye, the two lands and the bare line between
 * them, what goes about on them, and what the page and the pointer do to it.
 * One world, drawn by whichever hand the load has drawn (`open-sky/hand.ts`).
 */
import { LINE } from "@kb/backdrops";
import { knobValue } from "@kb/model";
import { AdditiveBlending, Matrix4, Mesh, MeshBasicNodeMaterial, Vector3 } from "three/webgpu";
import { vec4 } from "three/tsl";
import type { SceneStage } from "@kb/scene-gpu";
import {
  mountBackdrop,
  type BackdropParts,
  type GpuBackdropInit,
  type GpuBackdropScene,
} from "../gpu/gpu-scene";
import { cloudSea, skyful } from "../open-sky/billows";
import { aim, easelOf, seenAt, type Pane, type View } from "../open-sky/easel";
import { mediumOf, type Medium } from "../open-sky/hand";
import { inkOf } from "../open-sky/ink";
import { openSky } from "../open-sky/open-sky";
import { pointerLean } from "../scene/lean";
import { hearing } from "../scene/reactions";
import { lerp, smoothstep } from "../scene/math";
import { variation, type Variation } from "../scene/seed";
import { lineUniforms, type Line, type Setting } from "./air";
import { beams, gulls, lanterns, rain, trail } from "./aloft";
import { bare, halo } from "./bare";
import { below } from "./below";
import { FLIGHTS, flightOf } from "./flight";
import { fallsOf, groundOf, type Ground } from "./ground";
import { yieldToPage } from "../gpu/sample-turns";
import { goers } from "./goers";
import { land } from "./land";
import { courier, farSide } from "./round";
import { falls, sea } from "./sea";
import { shadeOf } from "./shade";
import { standing, standsIn, type Stands } from "./stand";
import { stringOf, type Strung } from "./string";
import { loadWorld, type World } from "./world";

/** The tangent of half the frame's height, and where straight ahead is from the frame's middle, in its heights: down, for the line lies under the eye. */
const HALF = 0.28;
const AHEAD = -0.02;
/** Where the picture's middle is from straight ahead, in frame heights: by the bare line. */
const ASIDE = 0.134 / (HALF * 2);

const PATH = { noon: -1.04, swing: 0.886 } as const;
const KEPT = ["d8694e", "7cc653", "4f9c50", "ffe9a0", "ffb3cd", "1a1838", "ffffff"].map(inkOf);

const GREEN = new Set(["oak", "elm", "cherry", "bush", "fir", "cedar", "blossom"]);

interface Drawn {
  readonly size: (view: View, quality: number) => void;
  readonly draw: (view: View, dt: number) => void;
  /** Whoever lives where the hand points lets a lantern go. */
  readonly letGo: (view: View, to: { readonly x: number; readonly y: number }) => void;
  readonly dispose: () => void;
}

/** Everything of the world that stands still, one mesh to a kind. */
function standings({ stand }: Stands, { things }: World): readonly Mesh[] {
  return [...things.values()].flatMap((thing) => {
    const places = thing.name === "bridges" ? [new Matrix4()] : thing.places;
    if (places.length === 0) return [];
    const windy = GREEN.has(thing.name);
    const town = windy ? 0.25 : thing.name === "bridges" ? 0.1 : 0.7;
    return [stand(standing({ ...thing, places }).shape, { windy, town })];
  });
}

function drawnBy(
  medium: Medium,
  stage: SceneStage,
  u: Line,
  {
    vary,
    world,
    grounds,
    strung,
  }: {
    readonly vary: Variation;
    readonly world: World;
    readonly grounds: readonly Ground[];
    readonly strung: Strung;
  },
): Drawn {
  const sky = openSky(stage.renderer, {
    path: PATH,
    clouds: skyful(vary.stream("clouds"), { great: vary.range("great", -1, -0.8), cover: 1 }),
    sea: cloudSea(vary.stream("below")),
    vary,
    medium,
  });
  const easel = easelOf(medium, stage, { page: u, kept: KEPT });
  const { world: scene, eye, show, fill } = easel;
  const shade = shadeOf(stage.renderer, u);
  const setting: Setting = { u, sky, shade };
  const stands = standsIn(setting, show);
  const meshes: Mesh[] = [below(setting, show)];
  for (const ground of grounds) {
    meshes.push(land(setting, show, ground), sea(setting, show, ground));
    shade.add({ shape: ground.ground });
  }
  const falling = fallsOf(world);
  meshes.push(falls(setting, show, falling));
  shade.add({ shape: falling });
  for (const mesh of standings(stands, world)) {
    meshes.push(mesh);
    shade.add(stands.shading(mesh));
  }
  const flight = flightOf(world);
  // The first is under way before long.
  const after = FLIGHTS - vary.stream("plane").range(4, 14);
  const going = goers(stands, world, { rng: vary.stream("trains"), flight, after });
  for (const mesh of going.meshes) shade.add(stands.shading(mesh));
  const spark = courier(setting, world);
  const aloft = lanterns(setting, world, vary.stream("lanterns"));
  meshes.push(
    ...going.meshes,
    farSide(setting, show, world),
    gulls(setting, show, world, vary.stream("gulls")),
    rain(setting, world, vary.stream("rain")),
    aloft.mesh,
    beams(setting, world),
    trail(setting, flight, after),
    spark.mesh,
  );
  meshes.push(bare(setting, show, world, strung));
  const about = halo(setting, world, strung);
  const light = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  });
  light.fog = false;
  light.positionNode = about.place;
  light.colorNode = vec4(about.colour.mul(about.cover), 1);
  const glowing = new Mesh(about.shape, light);
  glowing.frustumCulled = false;
  glowing.renderOrder = 2;
  meshes.push(glowing);
  scene.add(...meshes);
  if (fill) stage.scene.add(fill);
  let sinceBeat = 0;
  let due = true;
  let quality = 1;
  let pane: Pane = { width: 1, height: 1 };
  const towards = new Vector3();
  return {
    size: (view, asked) => {
      quality = asked;
      const laid = easel.size(view, Math.min(2, window.devicePixelRatio || 1));
      pane = laid.pane;
      u.pixel.value = (2 * view.half) / (view.height * laid.fine);
      u.lines.value = view.height * laid.fine;
      due = true;
    },
    draw: (view, dt) => {
      sinceBeat += dt;
      if (!due && dt > 0 && sinceBeat < easel.beat) return;
      due = false;
      const since = sinceBeat;
      sinceBeat = 0;
      going.go(u.time.value);
      // Sent at dusk, it takes half the night to get there; the answer comes before morning.
      const night = (u.hour.value + 6) % 24;
      spark.go((night < 5.6 ? night - 0.8 : 10.9 - night) / 4.6);
      aim(eye, view, pane);
      const [x, y, z] = sky.day.towards(u.hour.value);
      shade.draw(since, towards.set(x, y, z), quality);
      easel.render();
    },
    letGo: (view, to) => aloft.letGo(view, to),
    dispose: () => {
      for (const mesh of meshes) {
        scene.remove(mesh);
        mesh.geometry.dispose();
        for (const material of [mesh.material].flat()) material.dispose();
      }
      if (fill) stage.scene.remove(fill);
      easel.dispose();
      shade.dispose();
      sky.dispose();
    },
  };
}

/** How long a page's stretch of the day lasts, in seconds, and which hours it runs through on a light page and a dark one. */
const STRETCH = 180;
const HOURS = { light: [7.2, 16.8], dark: [17.4, 29.6] } as const;
function hourOf(elapsed: number, dark: boolean): number {
  const [from, to] = HOURS[dark ? "dark" : "light"];
  const t = ((elapsed % STRETCH) + STRETCH) % STRETCH;
  return (from + ((to - from) * t) / STRETCH) % 24;
}

/** The world as it was modelled, and its two lands laid up. */
interface Laid {
  readonly world: World;
  readonly grounds: readonly Ground[];
}

function line(stage: SceneStage, init: GpuBackdropInit, { world, grounds }: Laid): BackdropParts {
  const vary = variation(init.seed);
  const u = lineUniforms();
  const strung = stringOf(world);
  const heard = hearing();
  let medium = mediumOf(init.variant ?? null);
  const [first, last] = world.rims;
  // From where the rock under the falls ends to where the terraces do.
  for (const [i, place] of u.bare.entries()) {
    const at = world.line.at(lerp(first + 5, last - 17, i / (u.bare.length - 1))).at;
    place.set(...at);
  }
  let drawn = drawnBy(medium, stage, u, { vary, world, grounds, strung });
  const start = vary.range("hour", 0.1, 0.6);
  const view: { -readonly [K in keyof View]: View[K] } = {
    half: HALF,
    width: 1,
    height: 1,
    ahead: { x: 0, y: 0 },
    eye: { x: 0, y: 0, z: 0 },
  };
  let dark = init.dark;
  let elapsed = 0;
  let quality = 1;
  let rains = LINE.rain.default;
  let brush = LINE.brush.default;
  let follows = LINE.sway.default;
  let untilNext = 2;
  const lean = pointerLean(3);
  const idle = vary.stream("idle");
  const stop = init.pointer.onPress?.((at) => {
    if (init.reducedMotion) return;
    const to = seenAt(view, at);
    strung.press(view, to);
    drawn.letGo(view, to);
    stage.invalidate();
  });
  return {
    panel: { x: 0.1, y: 0.5, scale: 0.8, presence: 1 },
    wide: { x: 0.62, y: 0.5, scale: 1, presence: 1 },
    layout: ({ width, height, anchor, ...laid }) => {
      quality = laid.quality;
      view.width = width;
      view.height = height;
      view.half = HALF / anchor.scale;
      view.ahead = {
        x: width / 2 + (anchor.x - ASIDE * anchor.scale) * height,
        y: (0.5 + AHEAD - anchor.y) * height,
      };
      drawn.size(view, quality);
      return anchor;
    },
    setLook: (next) => {
      dark = next.dark;
      u.dark.value = dark ? 1 : 0;
      u.lamps.value = knobValue(next.knobs, LINE.lamps);
      rains = knobValue(next.knobs, LINE.rain);
      brush = knobValue(next.knobs, LINE.brush);
      follows = knobValue(next.knobs, LINE.sway);
      const asked = mediumOf(next.variant ?? null);
      if (asked !== medium) {
        drawn.dispose();
        medium = asked;
        drawn = drawnBy(medium, stage, u, { vary, world, grounds, strung });
        drawn.size(view, quality);
      }
      stage.setBloom(dark ? 0.16 : 0);
    },
    frame: (dt, reactions) => {
      const { calm } = reactions;
      elapsed += dt * (1 - 0.5 * calm);
      const head = lean.follow(dt, reactions, view, follows);
      view.eye = { x: head.x * 2.1 + Math.sin(elapsed * 0.11) * 0.4, y: head.y * 0.8, z: 0 };
      u.time.value = elapsed;
      const over = init.pointer.now();
      strung.pass(view, over && seenAt(view, over), brush * (1 - calm));
      // What is written here goes over to the other side; what comes from elsewhere comes from there.
      const happened = heard(dt, reactions);
      if (happened) strung.send(happened === "word" ? 1 : -1, 1);
      untilNext -= dt;
      if (untilNext < 0) {
        untilNext = idle.range(5, 12);
        strung.send(idle.next() < 0.5 ? 1 : -1, 0.3);
      }
      strung.advance(dt);
      const hour = hourOf(elapsed + start * STRETCH, dark);
      u.hour.value = hour;
      u.rain.value = dark ? 0 : rains * smoothstep(0.1, 0.6, Math.sin(elapsed * 0.06 + 0.4));
      drawn.draw(view, dt);
    },
    dispose: () => {
      stop?.();
      drawn.dispose();
      for (const { shape } of world.things.values()) shape.dispose();
      for (const { facing, ink } of grounds) {
        facing.dispose();
        ink.dispose();
      }
    },
  };
}

export async function mountLine(
  host: HTMLElement,
  init: GpuBackdropInit,
): Promise<GpuBackdropScene> {
  const world = await loadWorld();
  const [left, right] = world.lands;
  const near = groundOf(left, world);
  // Each is a fair piece of work: the page has a turn between them.
  await yieldToPage();
  const grounds = [near, groundOf(right, world)];
  return mountBackdrop(
    host,
    init,
    {
      projection: { kind: "perspective", fov: 40 },
      near: 1,
      far: 4000,
      bloom: { strength: 0.16, radius: 0.5 },
      lens: { aberration: 0, streak: 0, grain: 0.01 },
      fadeSpace: "display",
      feather: { sides: 0, top: 0, bottom: 0.03 },
    },
    (stage, asked) => line(stage, asked, { world, grounds }),
  );
}
