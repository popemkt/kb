/**
 * The scene contract (`sceneContract`, `@kb/ui-test-kit`) over the GPU
 * backdrops' scenes, Lens, each of Black hole's looks, Toon sea, Silk, Floating geometry, Gradient orbs, Wolf medallion, Light trails, each of the two Astrals' compositions, Later and Down Is the Line by each hand and Disc field, each on a dark
 * page and a light one: each draws an offscreen pass (the nebula, the hole,
 * the sky, the silk), so the stand-in renderer counts those too, and a
 * hidden scene must still draw nothing.
 */
import { expect, it, vi } from "vitest";
import {
  BLACK_HOLE_BACKDROP,
  RED_STRING_BACKDROP,
  ASTRAL_VARIANTS,
  DRAWN_VARIANTS,
} from "@kb/backdrops";
import type { ScenePalette } from "@kb/scene";
import { BACKDROP_BUDGETS, TIMING_FALLBACK } from "@kb/ui-sdk";
import { gpu, installDomGlobals, sceneContract } from "@kb/ui-test-kit";
import type * as ThreeWebGpu from "three/webgpu";
import { BLACK_HOLE_VARIANTS } from "../black-hole/black-hole-scene";
import {
  mountBackdrop,
  type GpuBackdropInit,
  type GpuBackdropMount,
  type GpuBackdropScene,
} from "./gpu-scene";

vi.mock("three/webgpu", async (importOriginal) => ({
  ...(await importOriginal<typeof ThreeWebGpu>()),
  ...(await import("@kb/ui-test-kit")).FAKE_WEBGPU,
}));

const DARK: ScenePalette = {
  ground: "rgb(10, 10, 12)",
  edge: "rgb(10, 10, 12)",
  hue: "rgb(90, 80, 160)",
  ink: "rgb(230, 230, 240)",
  accent: "rgb(210, 140, 40)",
};
const LIGHT: ScenePalette = { ...DARK, ground: "rgb(250, 250, 250)", edge: "rgb(250, 250, 250)" };

const init = (dark: boolean, reducedMotion: boolean): GpuBackdropInit => ({
  palette: dark ? DARK : LIGHT,
  dark,
  presence: 1,
  direction: "down",
  art: null,
  variant: null,
  reducedMotion,
  timing: TIMING_FALLBACK,
  seed: 7,
  stillSeed: 7,
  pointer: { now: () => null },
  content: { left: 0, width: 720 },
  budget: BACKDROP_BUDGETS.gpu,
  knobs: {},
});

const mounts: Record<string, () => Promise<GpuBackdropMount>> = {
  "rain relay": () => import("../relay/relay-scene").then((m) => m.mountRelay),
  lens: () => import("../lens/lens-scene").then((m) => m.mountLens),
  "toon sea": () => import("../toon-sea/toon-sea-scene").then((m) => m.mountToonSea),
  silk: () => import("../silk/silk-scene").then((m) => m.mountSilk),
  "floating geometry": () =>
    import("../floating-geometry/floating-geometry-scene").then((m) => m.mountFloatingGeometry),
  glasshouse: () => import("../glasshouse/glasshouse-scene").then((m) => m.mountGlasshouse),
  "gradient orbs": () => import("../orbs/orbs-scene").then((m) => m.mountGradientOrbs),
  ...Object.fromEntries(
    (RED_STRING_BACKDROP.variants ?? []).map(({ id }) => [
      `red string ${id}`,
      () =>
        import("../red-string/scene").then(
          (m): GpuBackdropMount =>
            (host, given) =>
              m.mountRedString(host, { ...given, variant: id }),
        ),
    ]),
  ),
  "wolf medallion": () => import("../medallion/medallion-scene").then((m) => m.mountWolfMedallion),
  "light trails": () =>
    import("../light-trails/light-trails-scene").then((m) => m.mountLightTrails),
  ...Object.fromEntries(
    BLACK_HOLE_VARIANTS.map((variant) => [
      `black hole ${variant}`,
      () =>
        import("../black-hole/black-hole-scene").then(
          (m): GpuBackdropMount =>
            (host, given) =>
              m.mountBlackHole(host, { ...given, variant }),
        ),
    ]),
  ),
  ...Object.fromEntries(
    ASTRAL_VARIANTS.map(({ id: variant }) => [
      `astral ${variant}`,
      () =>
        import("../astral/astral-scene").then(
          (m): GpuBackdropMount =>
            (host, given) =>
              m.mountAstral(host, { ...given, variant }),
        ),
    ]),
  ),
  ...Object.fromEntries(
    ASTRAL_VARIANTS.map(({ id: variant }) => [
      `astral schematic ${variant}`,
      () =>
        import("../astral-schematic/schematic-scene").then(
          (m): GpuBackdropMount =>
            (host, given) =>
              m.mountAstralSchematic(host, { ...given, variant }),
        ),
    ]),
  ),
  ...Object.fromEntries(
    DRAWN_VARIANTS.map(({ id: variant }) => [
      `later ${variant}`,
      () =>
        import("../later/later-scene").then(
          (m): GpuBackdropMount =>
            (host, given) =>
              m.mountLater(host, { ...given, variant }),
        ),
    ]),
  ),
  ...Object.fromEntries(
    DRAWN_VARIANTS.map(({ id: variant }) => [
      `down is the line ${variant}`,
      () =>
        import("../down-line/line-scene").then(
          (m): GpuBackdropMount =>
            (host, given) =>
              m.mountLine(host, { ...given, variant }),
        ),
    ]),
  ),
  "disc field": () => import("../disc-field/disc-field-scene").then((m) => m.mountDiscField),
  "gliding paint study": () => import("../gliding/paint-study").then((m) => m.mountPaintStudy),
  gliding: () => import("../gliding/gliding-scene").then((m) => m.mountGliding),
  ichiraku: () => import("../ichiraku/ichiraku-scene").then((m) => m.mountIchiraku),
};

sceneContract(
  Object.entries(mounts).flatMap(([name, load]) =>
    [true, false].map(
      (dark) =>
        [
          `${name} (${dark ? "dark" : "light"})`,
          async (host: HTMLElement, reduced: boolean) => (await load())(host, init(dark, reduced)),
        ] as const,
    ),
  ),
  "still",
);

it("draws a look for every variant the black hole's key declares, and no other", () => {
  expect(BLACK_HOLE_VARIANTS.toSorted()).toEqual(
    (BLACK_HOLE_BACKDROP.variants ?? []).map((variant) => variant.id).toSorted(),
  );
});

it("draws offscreen passes at the new quality before the stage composites a frame", async () => {
  const dom = installDomGlobals();
  vi.stubGlobal("cancelAnimationFrame", () => {});
  let scene: GpuBackdropScene | undefined;
  try {
    const composition = { x: 0, y: 0, scale: 1, presence: 1 };
    let quality = 1;
    let painted: number | null = null;
    scene = await mountBackdrop(
      document.createElement("div"),
      init(true, false),
      { bloom: { strength: 0, radius: 0 } },
      () => ({
        wide: composition,
        panel: composition,
        layout: (layout) => {
          quality = layout.quality;
          // Resizing a target loses the picture the stage is about to sample.
          painted = null;
          return null;
        },
        frame: () => {
          painted = quality;
        },
        setLook: () => {},
        dispose: () => {},
      }),
    );
    scene.resize(800, 360);
    scene.setRunning(true);
    const renderer = gpu.last;
    if (!renderer?.loop) throw new Error("no running scene");
    // Slow intervals drive the real meter through every adaptive step.
    const floor = Number(renderer.domElement.dataset.qualityFloor);
    for (let i = 0; i < 600; i++) {
      renderer.loop(i * 33);
      expect(painted).toBe(quality);
    }
    expect(quality).toBe(floor);
  } finally {
    scene?.dispose();
    vi.unstubAllGlobals();
    dom.restore();
  }
});

it("keeps the glass buffers alive through wide resizes and a return to phone", async () => {
  const dom = installDomGlobals();
  vi.stubGlobal("cancelAnimationFrame", () => {});
  const { InstancedBufferGeometry } = await import("three/webgpu");
  const release = vi.spyOn(InstancedBufferGeometry.prototype, "dispose");
  let scene: GpuBackdropScene | undefined;
  try {
    const { mountFloatingGeometry } = await import("../floating-geometry/floating-geometry-scene");
    scene = await mountFloatingGeometry(document.createElement("div"), init(true, true));
    scene.resize(1220, 360);
    release.mockClear();
    for (const width of [1060, 1220, 1700, 2340, 390, 1700]) {
      scene.setContent({ left: 0, width });
      scene.resize(width, 360);
      expect(release).not.toHaveBeenCalled();
    }
  } finally {
    release.mockRestore();
    scene?.dispose();
    vi.unstubAllGlobals();
    dom.restore();
  }
});
