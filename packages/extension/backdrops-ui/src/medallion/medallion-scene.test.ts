/**
 * What has the wolf medallion's still drawn again beyond a new size or look:
 * something that happens on the page, which its eyes light for and go dark
 * after.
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
