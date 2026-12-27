// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKDROP_BUDGETS, QUIET_ACTIVITY } from "@kb/ui-sdk";
import type { BackdropProps } from "@kb/appearance-kit";
import { fakeGl } from "@kb/ui-test-kit";
import type { UnicornScene } from "./unicorn-scene";
import type * as UnicornSceneModule from "./unicorn-scene";

/** What the runtime draws the scene on. */
let gl = fakeGl("card");
/** How often the runtime drew the scene over. */
const redraw = vi.fn<UnicornScene["renderNFrames"]>();
const scene: UnicornScene = {
  paused: false,
  isInView: true,
  interactivity: { mouse: { disabled: true } },
  curtain: {
    get gl() {
      return gl;
    },
  },
  renderNFrames: redraw,
  destroy: () => {},
};
vi.mock("./unicorn-scene", async (importOriginal) => ({
  ...(await importOriginal<typeof UnicornSceneModule>()),
  createUnicornScene: ((_element, _signal, onContext) => {
    onContext(scene);
    return Promise.resolve(scene);
  }) satisfies typeof UnicornSceneModule.createUnicornScene,
}));

const { UnicornWashBackdrop } = await import("./unicorn-backdrop");

const props = (pointer: BackdropProps["pointer"]): BackdropProps => ({
  color: "red",
  node: undefined,
  strength: "subtle",
  direction: "down",
  art: null,
  variant: null,
  opacity: 0.7,
  activity: QUIET_ACTIVITY,
  pointer,
  knobs: {},
  budget: BACKDROP_BUDGETS.canvas,
});

describe("the Unicorn backdrop", () => {
  let show: (isIntersecting: boolean) => void;
  let asked = 0;
  let due = new Map<number, FrameRequestCallback>();
  const frame = () => {
    const now = due;
    due = new Map();
    for (const run of now.values()) run(0);
  };

  /** The backdrop drawn on a page of its own, once its scene has arrived. */
  async function drawn(pointer: BackdropProps["pointer"] = { now: () => null }) {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    await act(async () => root.render(<UnicornWashBackdrop {...props(pointer)} />));
    return root;
  }

  beforeEach(() => {
    scene.paused = false;
    scene.isInView = true;
    scene.renderNFrames = redraw;
    redraw.mockClear();
    gl = fakeGl("card");
    asked = 0;
    due = new Map();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => {
      due.set((asked += 1), run);
      return asked;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => due.delete(id));
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(tell: (entries: { isIntersecting: boolean }[]) => void) {
          show = (isIntersecting) => tell([{ isIntersecting }]);
        }
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("asks for frames only while it plays: scrolled out of view, none, the runtime's own loop included", async () => {
    // The runtime's loop, by its rule: it ends when no scene is in view, and is started again by name.
    let loops = 1;
    vi.stubGlobal("UnicornStudio", { useNativeScroll: () => (loops = 1) });
    const runtimeLooks = () => {
      if (!scene.isInView) loops = 0;
    };
    let at: { x: number; y: number } | null = { x: 1, y: 1 };
    const root = await drawn({ now: () => at });
    for (let i = 0; i < 3; i += 1) frame();
    expect(scene.paused).toBe(false);
    expect(scene.interactivity.mouse.disabled).toBe(false);
    expect(due.size).toBe(1);

    show(false);
    runtimeLooks();
    expect(scene.paused).toBe(true);
    expect(loops).toBe(0);
    const before = asked;
    for (let i = 0; i < 5; i += 1) frame();
    expect(asked).toBe(before);

    show(true);
    at = null;
    frame();
    runtimeLooks();
    expect(scene.paused).toBe(false);
    expect(loops).toBe(1);
    expect(scene.interactivity.mouse.disabled).toBe(true);
    act(() => root.unmount());
    expect(due.size).toBe(0);
  });

  it("stands still where the processor draws it, whatever brings it back into view", async () => {
    gl = fakeGl("processor");
    const root = await drawn({ now: () => ({ x: 1, y: 1 }) });
    const held = () => scene.paused && !scene.isInView && due.size === 0;
    expect(held()).toBe(true);
    show(false);
    show(true);
    window.dispatchEvent(new Event("pointermove"));
    expect(held()).toBe(true);
    expect(asked).toBe(0);
    act(() => root.unmount());
  });

  it("leaves the runtime to draw a moving scene over as it does, and has a still drawn once", async () => {
    const moving = await drawn();
    scene.renderNFrames(2);
    expect(redraw).toHaveBeenCalledTimes(1);
    act(() => moving.unmount());

    gl = fakeGl("processor");
    const still = await drawn();
    // Another size: the runtime draws it over again.
    scene.renderNFrames(2);
    expect(redraw).toHaveBeenCalledTimes(1);
    act(() => still.unmount());
  });
});
