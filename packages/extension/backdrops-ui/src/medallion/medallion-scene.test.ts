/**
 * What has the wolf medallion's still drawn again beyond a new size or look:
 * art that arrives after the frame that was asked for it, and something that
 * happens on the page, which its eyes light for and go dark after.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKDROP_BUDGETS, TIMING_FALLBACK } from "@kb/ui-sdk";
import {
  fakeCanvasContexts,
  gpu,
  installDomGlobals,
  renders,
  type InstalledDom,
} from "@kb/ui-test-kit";
import type * as ThreeWebGpu from "three/webgpu";
import type { GpuBackdropInit, GpuBackdropScene, GpuLook } from "../gpu/gpu-scene";
import { mountWolfMedallion } from "./medallion-scene";

vi.mock("three/webgpu", async (importOriginal) => ({
  ...(await importOriginal<typeof ThreeWebGpu>()),
  ...(await import("@kb/ui-test-kit")).FAKE_WEBGPU,
}));

const LOOK: GpuLook = {
  palette: {
    ground: "rgb(10, 10, 12)",
    edge: "rgb(10, 10, 12)",
    hue: "rgb(90, 80, 160)",
    ink: "rgb(230, 230, 240)",
    accent: "rgb(210, 140, 40)",
  },
  dark: true,
  presence: 1,
  direction: "down",
  art: null,
  variant: null,
  knobs: {},
};
const STILL: GpuBackdropInit = {
  ...LOOK,
  reducedMotion: true,
  timing: TIMING_FALLBACK,
  seed: 7,
  stillSeed: 7,
  pointer: { now: () => null },
  content: { left: 0, width: 720 },
  budget: BACKDROP_BUDGETS.gpu,
};

/** The frames asked for, run by `frames`. */
let queued: ((now: number) => void)[] = [];
function frames(): void {
  while (queued.length > 0) for (const run of queued.splice(0)) run(performance.now());
}

/** Let what was fetched be read and put in place, and draw what is asked for then. */
async function settled(): Promise<void> {
  for (let i = 0; i < 50; i++) await Promise.resolve();
  frames();
}

/** Serve a manifest that names one glyph, an image, which arrives when it is let. */
function slowGlyph(): { readonly arrive: () => void } {
  const manifest = { ok: true, json: async () => ({ glyphs: [{ image: "a.png" }] }) };
  const { promise, resolve } = Promise.withResolvers<unknown>();
  vi.stubGlobal("createImageBitmap", async () => ({ width: 8, height: 8, close: () => {} }));
  vi.stubGlobal("fetch", async (url: string) => (url.endsWith(".json") ? manifest : promise));
  return { arrive: () => resolve({ ok: true, blob: async () => ({}) }) };
}

/** The frames the scene has drawn. */
const drawn = () => (gpu.last === null ? 0 : renders(gpu.last));

describe("the wolf medallion standing still", () => {
  let installed: InstalledDom;
  let scene: GpuBackdropScene;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    installed = installDomGlobals();
    fakeCanvasContexts(installed.window.HTMLCanvasElement.prototype);
    vi.stubGlobal("requestAnimationFrame", (run: (now: number) => void) => queued.push(run));
    vi.stubGlobal("cancelAnimationFrame", () => {
      queued = [];
    });
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext = () => document.createElement("canvas").getContext("2d");
      },
    );
    vi.stubGlobal("Path2D", class {});
    scene = await mountWolfMedallion(document.createElement("div"), STILL);
    scene.setRunning(true);
    frames();
  });
  afterEach(() => {
    scene.dispose();
    queued = [];
    vi.unstubAllGlobals();
    installed.restore();
    vi.useRealTimers();
  });

  it("is drawn once more when the art's glyphs arrive, however long after its look was set", async () => {
    const image = slowGlyph();
    scene.setLook({ ...LOOK, art: "/assets/signs.json" });
    await settled();
    const before = drawn();
    await settled();
    expect(drawn()).toBe(before);

    image.arrive();
    await settled();
    expect(drawn()).toBe(before + 1);
  });

  it("is not drawn for the glyphs of art no longer asked for", async () => {
    const image = slowGlyph();
    scene.setLook({ ...LOOK, art: "/assets/signs.json" });
    await settled();
    scene.setLook(LOOK);
    await settled();
    const before = drawn();
    image.arrive();
    await settled();
    expect(drawn()).toBe(before);
  });

  it("lights its eyes for what happens on the page, and is drawn dark again once they were held", () => {
    const before = drawn();
    scene.notice("arrivals");
    frames();
    expect(drawn()).toBe(before + 1);
    vi.advanceTimersByTime(4000);
    frames();
    expect(drawn()).toBe(before + 2);
    vi.advanceTimersByTime(60_000);
    frames();
    expect(drawn()).toBe(before + 2);
    // What passes shows nothing in a still.
    scene.write();
    scene.navigate();
    frames();
    expect(drawn()).toBe(before + 2);
  });
});
