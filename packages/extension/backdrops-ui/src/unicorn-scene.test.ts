import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fakeGl, installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { createUnicornScene, followPointer } from "./unicorn-scene";

describe("the Unicorn scene's cursor", () => {
  test("follows only while the page's pointer source has the pointer over its frame", () => {
    const scene = { interactivity: { mouse: { disabled: false } } };
    let at: { x: number; y: number } | null = null;
    const pointer = { now: () => at };
    followPointer(scene, pointer);
    expect(scene.interactivity.mouse.disabled).toBe(true);
    at = { x: 40, y: 20 };
    followPointer(scene, pointer);
    expect(scene.interactivity.mouse.disabled).toBe(false);
  });
});

/** The runtime hands over `made` from now on. */
const runtimeMakes = (made: object) =>
  Object.assign(window, { UnicornStudio: { addScene: () => Promise.resolve(made) } });
const create = (onContext: (scene: unknown) => void = () => {}, signal?: AbortSignal) =>
  createUnicornScene(
    document.createElement("div"),
    signal ?? new AbortController().signal,
    onContext,
  );

describe("a Unicorn scene's start", () => {
  let installed: InstalledDom;
  let frames: FrameRequestCallback[] = [];
  const nextFrame = async () => {
    const due = frames;
    frames = [];
    for (const callback of due) callback(0);
    await Promise.resolve();
  };
  /** The runtime's own scene: `addScene` resolves it while its planes are still being made. */
  const scene = {
    initializing: true,
    paused: false,
    isInView: true,
    interactivity: { mouse: { disabled: true } },
    curtain: { gl: fakeGl("card") },
    destroy: () => {},
  };
  beforeEach(() => {
    installed = installDomGlobals();
    frames = [];
    scene.initializing = true;
    Object.assign(globalThis, {
      requestAnimationFrame: (callback: FrameRequestCallback) => frames.push(callback),
    });
    runtimeMakes(scene);
  });
  afterEach(() => {
    delete (window as { UnicornStudio?: unknown }).UnicornStudio;
    installed.restore();
  });

  test("is handed over only once the runtime has started it, so it can be destroyed at once", async () => {
    let handed: unknown = null;
    let met: unknown = null;
    void create((made) => {
      met = made;
    }).then((ready) => {
      handed = ready;
    });
    await nextFrame();
    await nextFrame();
    expect(met, "with a context, and still starting").toBe(scene);
    expect(handed, "still starting").toBeNull();
    scene.initializing = false;
    await nextFrame();
    expect(handed).toBe(scene);
  });

  test("is not started when its backdrop goes before the runtime has loaded", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(create(undefined, controller.signal)).rejects.toThrow();
  });

  test.each([
    ["no curtain at all", undefined],
    ["a curtain with no context", { gl: null }],
  ])("is let go where the browser gives the runtime %s", async (_what, curtain) => {
    const destroy = vi.fn();
    const onContext = vi.fn();
    runtimeMakes({ ...scene, curtain, destroy });
    await expect(create(onContext)).rejects.toThrow("no WebGL context");
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(onContext).not.toHaveBeenCalled();
  });
});
