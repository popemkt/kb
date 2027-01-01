/**
 * What a GPU backdrop's scene is built from (`mountBackdrop`): the load's
 * variation where it moves, and its one curated still where it stands still,
 * whichever reason holds it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKDROP_BUDGETS, TIMING_FALLBACK } from "@kb/ui-sdk";
import { gpu, installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import type * as ThreeWebGpu from "three/webgpu";
import { inTurn } from "./sample-turns";
import { mountBackdrop, type BackdropParts, type GpuBackdropInit } from "./gpu-scene";

vi.mock("three/webgpu", async (importOriginal) => ({
  ...(await importOriginal<typeof ThreeWebGpu>()),
  ...(await import("@kb/ui-test-kit")).FAKE_WEBGPU,
}));

const LOAD = 123;
const STILL = 7;

const init = (reducedMotion: boolean): GpuBackdropInit => ({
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
  reducedMotion,
  timing: TIMING_FALLBACK,
  seed: LOAD,
  stillSeed: STILL,
  pointer: { now: () => null },
  content: { left: 0, width: 720 },
  budget: BACKDROP_BUDGETS.gpu,
  knobs: {},
});

const PARTS: BackdropParts = {
  panel: { x: 0, y: 0, scale: 1, presence: 1 },
  wide: { x: 0, y: 0, scale: 1, presence: 1 },
  frame: () => undefined,
  layout: () => null,
  setLook: () => undefined,
  dispose: () => undefined,
};

describe("what a GPU backdrop's scene is built from", () => {
  let installed: InstalledDom;
  beforeEach(() => {
    installed = installDomGlobals();
    // The reveal asks for the frame it fades the canvas in on.
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
  });
  afterEach(() => {
    gpu.software = null;
    vi.unstubAllGlobals();
    installed.restore();
  });

  it.each(["draw", "remove"])(
    "waits for idle after the sample's assets arrive: %s",
    async (end) => {
      const assets = Promise.withResolvers<void>();
      const built = Promise.withResolvers<void>();
      const waiting = Promise.withResolvers<() => void>();
      const cancel = vi.fn();
      const idle = vi.fn((run: () => void) => {
        waiting.resolve(run);
        return 42;
      });
      vi.stubGlobal("requestIdleCallback", idle);
      vi.stubGlobal("cancelIdleCallback", cancel);
      const controller = new AbortController();
      const frame = vi.fn();
      const dispose = vi.fn();
      const host = document.createElement("div");
      const pending = inTurn(
        (beforeFirstFrame) =>
          mountBackdrop(
            host,
            { ...init(true), beforeFirstFrame },
            { bloom: { strength: 0, radius: 0 } },
            () => {
              built.resolve();
              return { ...PARTS, ready: assets.promise, frame, dispose };
            },
          ),
        controller.signal,
      );
      await built.promise;
      expect(idle).not.toHaveBeenCalled();
      assets.resolve();
      const draw = await waiting.promise;
      expect(idle).toHaveBeenCalledWith(expect.any(Function), { timeout: 250 });
      expect(frame).not.toHaveBeenCalled();
      if (end === "remove") {
        controller.abort();
        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
        expect(cancel).toHaveBeenCalledWith(42);
        expect(frame).not.toHaveBeenCalled();
      } else {
        draw();
        const scene = await pending;
        expect(frame).toHaveBeenCalledTimes(1);
        scene.dispose();
        controller.abort();
        expect(cancel).not.toHaveBeenCalled();
      }
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(host.querySelector("canvas")).toBeNull();
    },
  );

  it.each([
    { reducedMotion: false, software: null, still: false },
    { reducedMotion: true, software: null, still: true },
    { reducedMotion: false, software: "WebGPU", still: true },
    { reducedMotion: false, software: "WebGL2", still: true },
  ] as const)("reduced motion $reducedMotion, software $software", async (given) => {
    gpu.software = given.software;
    let built: Pick<GpuBackdropInit, "seed" | "reducedMotion"> | null = null;
    const scene = await mountBackdrop(
      document.createElement("div"),
      init(given.reducedMotion),
      { bloom: { strength: 0, radius: 0 } },
      (_stage, { seed, reducedMotion }) => {
        built = { seed, reducedMotion };
        return PARTS;
      },
    );
    expect(built).toEqual({ seed: given.still ? STILL : LOAD, reducedMotion: given.still });
    scene.dispose();
  });
});
