/**
 * The page-head backdrop continuity contract (DESIGN-UI.md → Page-head
 * backdrops): a keystroke, an edit or moving to another page never resets
 * or restarts a backdrop. The page head is rendered in a pane, with each
 * contributed backdrop chosen:
 *
 * - the owner types 30 keys into a node and then makes an edit, and the
 *   pane's host keeps the one instance it mounted;
 * - the owner moves between pages that show the same backdrop, a page
 *   framed by its route and a page that frames itself among them (the
 *   outline's home and a node's page stand in two different scroll
 *   regions), and the host keeps the instance it mounted;
 * - a GPU backdrop (Lens, Black hole, Toon sea, The Blue Migration, Silk, Floating geometry,
 *   Gradient orbs, Wolf medallion, Light trails, Astral, Disc field) mounts
 *   its scene exactly once, with one renderer, and the scene's clock only
 *   moves forward.
 *
 * On a page nobody has touched for 30 seconds every one of them asks for no
 * frame, holds its picture, and goes on from it, the same instance on the
 * same clock, at the next move or when something happens on the page.
 *
 * One that stands still is drawn once: it is not drawn again for what the
 * owner types, for a move to another page or for a change from elsewhere,
 * which nothing of it shows (but the medallion's eyes, which light for one).
 *
 * Where there is no graphics card and the processor draws a GPU scene, none of
 * them moves: one drawn on a GPU context stands still from the moment it is
 * there, whoever mounts it, and the owner's typing draws it no more. A picture
 * the processor draws everywhere (a 2D canvas, a sheet's loops) plays on.
 *
 * A page that shows another backdrop crossfades to it: the one shown fades
 * out and its scene is let go once it has, or at once under reduced motion,
 * or at once when its family is unloaded on the way.
 *
 * Three's renderer is the stand-in (`FAKE_WEBGPU`), so the scenes are real
 * and their frames are driven here; so is the vendor's runtime Unicorn is
 * drawn by (`vendorRuntime`).
 */
import { Suspense, act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BUNDLED_DECLARATIONS, BUNDLED_FAMILIES } from "@kb/bundled";
import { NO_SWITCHES, familyOn, type WireNode } from "@kb/contracts";
import { BACKDROP_STRENGTH_OPTION_IDS, backdropOptionId } from "@kb/appearance";
import { SYSTEM_IDS, extensionNodeId, type PropValue } from "@kb/model";
import { foldSeed } from "@kb/seed";
import { BackdropPoint, PageBackdrop, PageBackdropHost } from "@kb/appearance-kit";
import {
  EMPTY_EDITOR,
  HoldStill,
  currentContributions,
  readTiming,
  syncUiPlugins,
  useNode,
  type PageEditor,
} from "@kb/ui-sdk";
import {
  FAKE_WEBGPU,
  fakeCanvasContexts,
  fakeGl,
  gpu,
  installDomGlobals,
  renders,
  type InstalledDom,
} from "@kb/ui-test-kit";
import type * as ThreeWebGpu from "three/webgpu";
import { mutations } from "@/actions/mutations";
import { PageFrame } from "@/components/layout/pane-frame";
import { fixtureGraph } from "@/api/fixture-graph";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { providePageEditor } from "@/stores/page-editor";
import { PaneWithHead } from "@/test-support/page-head";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { WAIT_MS } from "@/test-support/until";
import { BROWSER_EXTENSIONS } from "@/ui-plugins";

vi.mock("three/webgpu", async (importOriginal) => ({
  ...(await importOriginal<typeof ThreeWebGpu>()),
  ...FAKE_WEBGPU,
}));

const AT = "2026-01-01T00:00:00.000Z";
const CORE = extensionNodeId("core");
const TYPED = "n.typed";
const GPU_BACKDROPS = new Set([
  "backdrops.lens",
  "backdrops.black-hole",
  "backdrops.toon-sea",
  "backdrops.blue-migration",
  "backdrops.silk",
  "backdrops.floating-geometry",
  "backdrops.gradient-orbs",
  "backdrops.glasshouse",
  "backdrops.red-string",
  "backdrops.wolf-medallion",
  "backdrops.light-trails",
  "backdrops.astral",
  "backdrops.astral-schematic",
  "backdrops.disc-field",
  "backdrops.gliding",
  "backdrops.gliding-paint",
]);
/** The backdrops whose still shows what happened on the page: the medallion's eyes, lit. */
const SHOWS_WHAT_HAPPENED = new Set(["backdrops.wolf-medallion"]);

/** The browser entries of the families on in a store with no switch written, as the page loads them. */
const PAGE_FAMILIES = await Promise.all(
  BUNDLED_FAMILIES.filter((declaration) => familyOn(declaration, NO_SWITCHES, () => {})).flatMap(
    (declaration) => BROWSER_EXTENSIONS[declaration.name]?.load() ?? [],
  ),
);
const SEED = foldSeed(BUNDLED_DECLARATIONS, AT).nodes;
/** Every declared backdrop, by its option under the backdrop field (`backdropOptionId`). */
const DECLARED = (SEED.find((node) => node.id === SYSTEM_IDS.backdropField)?.children ?? []).map(
  (option) => option.replace(/^sys\.backdrop\./, ""),
);

/** A ref to the option `id`, as a field's value. */
const chosen = (id: string): PropValue => ({ t: "ref", v: id });

/** Two pages that show what core chooses, and one that chooses its own. */
const PAGE_A = "n.page-a";
const PAGE_B = "n.page-b";
const PAGE_OWN = "n.page-own";

/** One of the owner's nodes, with `props`. */
const owned = (id: string, order: string, props: WireNode["props"] = {}): WireNode => ({
  id,
  text: id,
  children: [],
  props,
  order,
  createdAt: AT,
  updatedAt: AT,
});

/**
 * The seed with `backdrop` chosen on core's node, one node of the owner's
 * to type into, two pages that show core's choice and one that chooses
 * `own` for itself.
 */
function graphChoosing(backdrop: string, own = backdrop): WireNode[] {
  const typed = owned(TYPED, "a");
  return [
    ...SEED.map((node) =>
      node.id === CORE
        ? {
            ...node,
            props: {
              ...node.props,
              [SYSTEM_IDS.backdropField]: [chosen(backdropOptionId(backdrop))],
              [SYSTEM_IDS.backdropStrengthField]: [chosen(BACKDROP_STRENGTH_OPTION_IDS.vivid)],
            },
          }
        : node,
    ),
    typed,
    owned(PAGE_A, "b"),
    owned(PAGE_B, "c"),
    owned(PAGE_OWN, "d", { [SYSTEM_IDS.backdropField]: [chosen(backdropOptionId(own))] }),
  ];
}

/**
 * A pane at `at` (null, the outline's home), as the shell frames each: the
 * home in the scroll region its route frames it in, a node's page in the
 * one its view frames it in, under the route's own frame (`/node/<id>` is
 * framed `full`), so moving between them changes the region the backdrop
 * stands in. Each page is a fresh subtree, as a route's page is.
 */
function Pane({ at, bare = false }: { readonly at: string | null; readonly bare?: boolean }) {
  const node = useNode(at ?? undefined);
  const head = bare
    ? null
    : createElement(PageBackdrop, {
        color: "red",
        ...(node === undefined ? {} : { node }),
      });
  const page = createElement("section", { key: at ?? "home", "data-page": at ?? "home" }, head);
  return createElement(
    PageBackdropHost,
    null,
    at === null
      ? createElement(PageFrame, { frame: "scroll", children: page })
      : createElement(PageFrame, {
          frame: "full",
          children: createElement(PageFrame, { frame: "scroll", children: page }),
        }),
  );
}

/** An editor with `active` being edited, or none. */
function editing(active: string | null): PageEditor {
  const idle = EMPTY_EDITOR.getState();
  return { getState: () => ({ ...idle, activeNodeId: active }), subscribe: () => () => undefined };
}

/** Every backdrop the page's kernel holds now, by its declared id. */
const contributed = () => currentContributions(BackdropPoint).map(({ value }) => value.key.id);

/** The observers the page's hosts construct, which a test DOM lacks: everything is in view, nothing resizes. */
class InView {
  private readonly report: (entries: { isIntersecting: boolean }[]) => void;
  constructor(report: (entries: { isIntersecting: boolean }[]) => void) {
    this.report = report;
  }
  observe() {
    queueMicrotask(() => this.report([{ isIntersecting: true }]));
  }
  unobserve() {}
  disconnect() {}
}
/** The size every element is told it has, changed by `widen` with no word from the window. */
class Sized {
  private static readonly live = new Set<Sized>();
  private static width = 1060;
  private readonly report: (entries: { contentRect: { width: number; height: number } }[]) => void;
  constructor(report: Sized["report"]) {
    this.report = report;
  }
  static widen(by: number) {
    Sized.width += by;
    for (const observer of Sized.live) observer.tell();
  }
  private tell() {
    this.report([{ contentRect: { width: Sized.width, height: 400 } }]);
  }
  observe() {
    Sized.live.add(this);
    queueMicrotask(() => this.tell());
  }
  unobserve() {}
  disconnect() {
    Sized.live.delete(this);
  }
}

/** The backdrop a page head in `container` shows. */
const shownIn = (container: HTMLElement) =>
  container.querySelector<HTMLElement>(".kb-header-backdrop")?.dataset.backdrop;

/**
 * The vendor's runtime, by its rules: it draws every scene from one loop,
 * which ends once it counts no scene in view and is started again by name.
 */
function vendorRuntime() {
  const scenes = new Set<{ isInView: boolean }>();
  let looping = false;
  const loop = () => {
    looping = [...scenes].some(({ isInView }) => isInView);
    if (looping) askFrame(loop);
  };
  const start = () => {
    if (!looping) loop();
  };
  return {
    scenes,
    addScene: () => {
      const scene = {
        paused: false,
        isInView: true,
        interactivity: { mouse: { disabled: true } },
        renderNFrames: () => {},
        curtain: { gl: fakeGl(gpu.software === null ? "card" : "processor") },
        destroy: () => scenes.delete(scene),
      };
      scenes.add(scene);
      start();
      return Promise.resolve(scene);
    },
    useNativeScroll: start,
  };
}

/** What of a page head is not there yet: a lazy chunk, or a GPU scene. */
const ON_ITS_WAY = "[data-deferred-pending], [data-scene-state='loading']";

/** Let the lazy chunks load and a GPU scene mount, frames running meanwhile. */
async function settle(container: HTMLElement): Promise<void> {
  const deadline = performance.now() + WAIT_MS;
  for (let quiet = 0; quiet < 10;) {
    await act(() => new Promise((done) => setTimeout(done, 5)));
    frames(1);
    quiet = container.querySelector(ON_ITS_WAY) === null ? quiet + 1 : 0;
    if (performance.now() > deadline) throw new Error(`still loading after ${WAIT_MS} ms`);
  }
}

/** The frames asked for (`requestAnimationFrame`) and not let go, run by `frames`, never inline. */
let queued = new Map<number, (now: number) => void>();
let asked = 0;
function askFrame(run: (now: number) => void): number {
  asked += 1;
  queued.set(asked, run);
  return asked;
}
/** Step `n` frames of 16 ms: the queued frames and the live renderer's animation loop. */
let clock = 0;
function frames(n: number): void {
  for (let i = 0; i < n; i++) {
    clock += 16;
    const due = queued;
    queued = new Map();
    for (const run of due.values()) run(clock);
    gpu.last?.loop?.(clock);
  }
}

describe("a keystroke or an edit never restarts a page-head backdrop", () => {
  let installed: InstalledDom;
  const vendor = vendorRuntime();
  const saved = new Map<string, unknown>();
  const g = globalThis as Record<string, unknown>;

  beforeAll(() => {
    installed = installDomGlobals();
    g.IS_REACT_ACT_ENVIRONMENT = true;
    const stand: Record<string, unknown> = {
      IntersectionObserver: InView,
      ResizeObserver: Sized,
      getComputedStyle: installed.window.getComputedStyle.bind(installed.window),
      requestAnimationFrame: askFrame,
      cancelAnimationFrame: (id: number) => queued.delete(id),
    };
    for (const [key, value] of Object.entries(stand)) {
      saved.set(key, g[key]);
      g[key] = value;
    }
    Object.assign(window, { UnicornStudio: vendor });
    fakeCanvasContexts(installed.window.HTMLCanvasElement.prototype);
    syncPagePlugins(PAGE_FAMILIES);
  });
  afterAll(() => {
    syncUiPlugins([]);
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, fixtureGraph.rev, "fixtures");
    for (const [key, value] of saved) {
      if (value === undefined) delete g[key];
      else g[key] = value;
    }
    installed.restore();
  });

  it("covers every contributed backdrop, the GPU ones among them", () => {
    expect(DECLARED.toSorted()).toEqual(contributed().toSorted());
    expect(DECLARED).toEqual(expect.arrayContaining(["backdrops.lens", "backdrops.black-hole"]));
  });

  describe.each(DECLARED)("%s", (id) => {
    let container: HTMLElement;
    let root: Root;

    beforeAll(async () => {
      useGraphStore.getState().hydrateFromWire(graphChoosing(id), 1, "fixtures");
      gpu.last = null;
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      act(() => root.render(createElement(PaneWithHead, { color: "red" })));
      await settle(container);
    });
    afterAll(() => {
      act(() => root.unmount());
      container.remove();
      act(() => providePageEditor(EMPTY_EDITOR));
    });

    it("keeps one instance and one clock through 30 keystrokes and an edit", async () => {
      const frame = container.querySelector(".kb-header-backdrop");
      expect(frame?.getAttribute("data-backdrop")).toBe(id);
      const gpuHost = () => container.querySelector(".kb-gpu-backdrop");
      // What the backdrop mounted: a GPU host's scene element, else the backdrop's own root.
      const mounted = () =>
        gpuHost() ?? container.querySelector(".kb-header-backdrop")?.firstElementChild;
      const shown = mounted() ?? null;
      expect(shown).not.toBeNull();
      const renderer = gpu.last;
      const live = gpu.live.size;
      const gpuScene = container.querySelector<HTMLElement>(".kb-gpu-backdrop");
      const clocks: number[] = [];
      const readClock = () => {
        const canvas = gpuScene?.querySelector("canvas");
        const at = Number(canvas?.dataset.clock ?? Number.NaN);
        if (!Number.isNaN(at)) clocks.push(at);
      };
      frames(3);
      readClock();

      act(() => providePageEditor(editing(TYPED)));
      let text = "";
      for (let key = 0; key < 30; key++) {
        text += "x";
        await act(() => mutations.updateNodeContent(TYPED, text));
        frames(2);
        readClock();
      }
      act(() => providePageEditor(editing(null)));
      await act(() =>
        mutations.updateProp(CORE, SYSTEM_IDS.backdropStrengthField, {
          t: "ref",
          v: BACKDROP_STRENGTH_OPTION_IDS.soft,
        }),
      );
      frames(3);
      readClock();
      await settle(container);

      // The slot never replaced what it mounted.
      expect(mounted()).toBe(shown);
      // The GPU backdrops' scenes are the ones with a clock to keep.
      if (GPU_BACKDROPS.has(id)) expect(gpuScene).not.toBeNull();
      if (gpuScene === null) return;
      // A GPU backdrop's scene was made once: the same renderer, no second one.
      expect(gpuScene.dataset.sceneState).toBe("ready");
      expect(gpu.last).toBe(renderer);
      expect(gpu.live.size).toBe(live);
      // And its clock only moved forward, across every keystroke and the edit.
      expect(clocks.length).toBeGreaterThan(30);
      for (let i = 1; i < clocks.length; i++) {
        expect(clocks[i]).toBeGreaterThanOrEqual(clocks[i - 1] ?? 0);
      }
      expect(clocks.at(-1)).toBeGreaterThan(clocks[0] ?? 0);
    });
  });

  describe.each(DECLARED)("%s across pages", (id) => {
    let container: HTMLElement;
    let root: Root;

    beforeAll(async () => {
      useGraphStore.getState().hydrateFromWire(graphChoosing(id), 1, "fixtures");
      gpu.last = null;
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      act(() => root.render(createElement(Pane, { at: null })));
      await settle(container);
    });
    afterAll(() => {
      act(() => root.unmount());
      container.remove();
    });

    it("keeps one instance and one clock from page to page", async () => {
      const mounted = () =>
        container.querySelector(".kb-gpu-backdrop") ??
        container.querySelector(".kb-header-backdrop")?.firstElementChild;
      const shown = mounted() ?? null;
      expect(shown).not.toBeNull();
      const regionAtHome = container.querySelector("[data-main-region]");
      const renderer = gpu.last;
      const live = gpu.live.size;
      const gpuScene = container.querySelector<HTMLElement>(".kb-gpu-backdrop");
      const clocks: number[] = [];
      const readClock = () => {
        const at = Number(gpuScene?.querySelector("canvas")?.dataset.clock ?? Number.NaN);
        if (!Number.isNaN(at)) clocks.push(at);
      };
      frames(3);
      readClock();
      for (const at of [PAGE_A, PAGE_B, null, PAGE_A, PAGE_B, null, PAGE_B]) {
        act(() => root.render(createElement(Pane, { at })));
        frames(2);
        readClock();
        // The head is drawn in the region the page stands in, behind the page.
        const page = container.querySelector(`[data-page="${at ?? "home"}"]`);
        expect(
          page?.closest("[data-main-region]")?.querySelector("[data-page-backdrop]"),
        ).not.toBeNull();
        expect(container.querySelectorAll(".kb-header-backdrop")).toHaveLength(1);
      }
      await settle(container);

      // The pages stood in another region than the home's, and the host kept what it mounted.
      expect(container.querySelector("[data-main-region]")).not.toBe(regionAtHome);
      expect(mounted()).toBe(shown);
      if (gpuScene === null) return;
      expect(gpuScene.isConnected).toBe(true);
      expect(gpu.last).toBe(renderer);
      expect(gpu.live.size).toBe(live);
      expect(clocks.length).toBeGreaterThan(7);
      for (let i = 1; i < clocks.length; i++) {
        expect(clocks[i]).toBeGreaterThanOrEqual(clocks[i - 1] ?? 0);
      }
      expect(clocks.at(-1)).toBeGreaterThan(clocks[0] ?? 0);
    });
  });

  describe.each(DECLARED)("%s on a page at rest", (id) => {
    let container: HTMLElement;
    let root: Root;

    beforeAll(async () => {
      // The page's clock runs as time does, and is moved on by hand.
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "performance"],
        shouldAdvanceTime: true,
      });
      useGraphStore.getState().hydrateFromWire(graphChoosing(id), 1, "fixtures");
      gpu.last = null;
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      act(() => root.render(createElement(PaneWithHead, { color: "red" })));
      await settle(container);
    });
    afterAll(() => {
      act(() => root.unmount());
      container.remove();
      vi.useRealTimers();
    });

    it("asks for no frame, and goes on from its picture at a move, a write and another size", async () => {
      const frame = container.querySelector<HTMLElement>(".kb-header-backdrop");
      const shown = frame?.firstElementChild;
      expect(shown).toBeDefined();
      const renderer = gpu.last;
      const canvas = () => container.querySelector<HTMLElement>(".kb-gpu-backdrop canvas");
      const clockNow = () => Number(canvas()?.dataset.clock ?? 0);
      /** Whether a frame is asked for by what a script draws, and what the sheets' loops are told. */
      const asks = () => queued.size > 0 || (gpu.last?.loop ?? null) !== null;
      const loops = () => frame?.style.getPropertyValue("--kb-ambient-play");
      const drawn = asks();
      if (GPU_BACKDROPS.has(id) || vendor.scenes.size > 0) expect(drawn).toBe(true);
      const rest = async () => {
        await act(async () => vi.advanceTimersByTime(30_000));
        // What was asked for before it rested is run, and asks for nothing more.
        frames(2);
      };
      const wakes: (() => unknown)[] = [
        () =>
          act(() =>
            window.dispatchEvent(new installed.window.PointerEvent("pointermove") as never),
          ),
        () => act(() => mutations.updateNodeContent(TYPED, "written elsewhere")),
        // The sidebar opened from another window: this one hears of nothing but the new size.
        () => act(() => Sized.widen(220)),
      ];

      frames(3);
      for (const wake of wakes) {
        await rest();
        const heldAt = clockNow();
        expect(asks()).toBe(false);
        expect(loops()).toBe("paused");
        frames(5);
        expect(clockNow()).toBe(heldAt);

        await wake();
        expect(asks()).toBe(drawn);
        expect(loops()).toBe("running");
        frames(1);
        // The first frame begins from the picture held, and the next moves it by a frame's time.
        expect(clockNow()).toBe(heldAt);
        frames(1);
        expect(clockNow() - heldAt).toBeLessThan(0.05);
      }
      expect(container.querySelector(".kb-header-backdrop")?.firstElementChild).toBe(shown);
      expect(gpu.last).toBe(renderer);
    });
  });

  describe.each(DECLARED)("%s standing still", (id) => {
    let container: HTMLElement;
    let root: Root;
    const show = (at: string) =>
      act(() => root.render(createElement(HoldStill, null, createElement(Pane, { at }))));

    beforeAll(async () => {
      useGraphStore.getState().hydrateFromWire(graphChoosing(id), 1, "fixtures");
      gpu.last = null;
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      show(PAGE_A);
      await settle(container);
    });
    afterAll(() => {
      act(() => root.unmount());
      container.remove();
      act(() => providePageEditor(EMPTY_EDITOR));
    });

    it("is not drawn again for 30 keystrokes, a move to another page or a change from elsewhere", async () => {
      expect(shownIn(container)).toBe(id);
      const renderer = gpu.last;
      // A picture no scene on a GPU draws: nothing of it is counted here.
      if (renderer === null) return;
      const drawn = renders(renderer);
      expect(drawn).toBe(1);

      act(() => providePageEditor(editing(TYPED)));
      let text = "";
      for (let key = 0; key < 30; key++) {
        text += "x";
        await act(() => mutations.updateNodeContent(TYPED, text));
        frames(2);
      }
      act(() => providePageEditor(editing(null)));
      show(PAGE_B);
      await settle(container);
      expect(gpu.last).toBe(renderer);
      expect(renders(renderer)).toBe(drawn);

      act(() => useUiStore.getState().noteEvent("arrivals"));
      frames(3);
      expect(renders(renderer)).toBe(drawn + (SHOWS_WHAT_HAPPENED.has(id) ? 1 : 0));
    });
  });

  describe.each(DECLARED)("%s drawn by the processor", (id) => {
    let container: HTMLElement;
    let root: Root;
    afterEach(() => {
      act(() => root.unmount());
      container.remove();
      act(() => providePageEditor(EMPTY_EDITOR));
      gpu.software = null;
    });

    /** The head on a page of its own, `software` drawing it or a card: whether it asks for frames, and on what it is drawn. */
    async function shown(software: typeof gpu.software) {
      gpu.software = software;
      gpu.last = null;
      const context = vi.spyOn(installed.window.HTMLCanvasElement.prototype, "getContext");
      useGraphStore.getState().hydrateFromWire(graphChoosing(id), 1, "fixtures");
      container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
      act(() => root.render(createElement(PaneWithHead, { color: "red" })));
      await settle(container);
      expect(shownIn(container)).toBe(id);
      // A frame asked for once (a change to draw) is drawn; what goes on asking moves.
      frames(3);
      const moves = () => queued.size > 0 || (gpu.last?.loop ?? null) !== null;
      const kinds = context.mock.calls.map<string>(([kind]) => kind);
      context.mockRestore();
      // None here is given a GPU context of its own making, so one that asks for it is not seen to stand still.
      expect(
        kinds.filter((kind) => kind !== "2d"),
        `${id} makes a GPU context itself: give it a stand-in, as Unicorn's runtime has`,
      ).toEqual([]);
      const onGpuContext = () => gpu.last !== null || vendor.scenes.size > 0;
      return { moves, onGpuContext: onGpuContext() };
    }

    it("stands still if it is drawn on a GPU context, and is not drawn again as the owner types", async () => {
      const card = await shown(null);
      const moved = card.moves();
      if (card.onGpuContext) expect(moved).toBe(true);
      act(() => root.unmount());
      container.remove();
      queued = new Map();

      const { moves, onGpuContext } = await shown("WebGL2");
      expect(onGpuContext).toBe(card.onGpuContext);
      expect(moves()).toBe(moved && !onGpuContext);
      const drawn = gpu.last === null ? 0 : renders(gpu.last);
      act(() => providePageEditor(editing(TYPED)));
      for (const text of ["w", "wr", "written"]) {
        await act(() => mutations.updateNodeContent(TYPED, text));
        frames(2);
      }
      act(() => {
        window.dispatchEvent(new installed.window.PointerEvent("pointermove") as never);
      });
      frames(2);
      expect(moves()).toBe(moved && !onGpuContext);
      expect(gpu.last === null ? 0 : renders(gpu.last)).toBe(drawn);
    });
  });

  describe("a page that shows another backdrop", () => {
    const LENS = "backdrops.lens";
    const BLACK_HOLE = "backdrops.black-hole";
    let container: HTMLElement;
    let root: Root;

    const layers = (state: "shown" | "leaving") =>
      container.querySelectorAll<HTMLElement>(`[data-backdrop-layer="${state}"]`);
    const shownBackdrop = () =>
      layers("shown")[0]?.querySelector<HTMLElement>(".kb-header-backdrop")?.dataset.backdrop;
    /** The pane at `at`, held still or not. */
    const pane = (at: string | null, still: boolean) =>
      still
        ? createElement(HoldStill, null, createElement(Pane, { at }))
        : createElement(Pane, { at });

    const observers = g.MutationObserver;

    beforeAll(() => {
      container = document.createElement("div");
      document.body.appendChild(container);
      // The motion hooks hear the owner's setting change through the window's observer, as a page's do.
      g.MutationObserver = (window as unknown as Record<string, unknown>).MutationObserver;
    });
    afterAll(() => {
      container.remove();
      g.MutationObserver = observers;
    });

    /** The pane at a page showing core's Lens, its scene running; Lens's renderer. */
    async function atLens(still: boolean) {
      useGraphStore.getState().hydrateFromWire(graphChoosing(LENS, BLACK_HOLE), 1, "fixtures");
      gpu.last = null;
      root = createRoot(container);
      act(() => root.render(pane(PAGE_A, still)));
      await settle(container);
      expect(shownBackdrop()).toBe(LENS);
      const lens = gpu.last;
      expect(lens).not.toBeNull();
      return lens;
    }

    it("crossfades to it, and lets the one it leaves go once its fade's time is up", async () => {
      const lens = await atLens(false);
      act(() => root.render(pane(PAGE_OWN, false)));
      await settle(container);
      // Both are drawn while the one shown fades out over the one coming in.
      expect(shownBackdrop()).toBe(BLACK_HOLE);
      const leaving = layers("leaving");
      expect(leaving).toHaveLength(1);
      expect(gpu.live.has(lens as never)).toBe(true);
      const fades = leaving[0]?.getAnimations() ?? [];
      expect(fades.length).toBeGreaterThan(0);
      // Its time up, it is let go, its scene with it, though no frame drew its fade on (a test DOM
      // draws none, as a page whose GPU is busy may not): the fade shows it, the clock ends it.
      await act(() => new Promise((done) => setTimeout(done, (readTiming().theme + 0.1) * 1000)));
      await settle(container);
      expect(fades.every((fade) => fade.playState !== "finished")).toBe(true);
      expect(layers("leaving")).toHaveLength(0);
      expect(gpu.live.has(lens as never)).toBe(false);
      act(() => root.unmount());
    });

    it("lets the one it leaves go when its fade's time is up, though the page suspends meanwhile", async () => {
      // A page above the host that suspends hides the host with it, and its effects are
      // disconnected until the page shows again: the leaving layer's time runs on regardless.
      const never = new Promise<never>(() => undefined);
      function Waits({ wait }: { readonly wait: boolean }) {
        if (wait) throw never;
        return null;
      }
      const suspending = (at: string, wait: boolean) =>
        createElement(
          Suspense,
          { fallback: null },
          createElement(Pane, { at }),
          createElement(Waits, { wait }),
        );
      useGraphStore.getState().hydrateFromWire(graphChoosing(LENS, BLACK_HOLE), 1, "fixtures");
      gpu.last = null;
      root = createRoot(container);
      act(() => root.render(suspending(PAGE_A, false)));
      await settle(container);
      const lens = gpu.last;
      expect(shownBackdrop()).toBe(LENS);
      act(() => root.render(suspending(PAGE_OWN, false)));
      await settle(container);
      expect(layers("leaving")).toHaveLength(1);
      // The page suspends and shows again, over and over, for three times the fade's length.
      const fade = readTiming().theme * 1000;
      const started = performance.now();
      while (performance.now() - started < 3 * fade) {
        act(() => root.render(suspending(PAGE_OWN, true)));
        await act(() => new Promise((done) => setTimeout(done, fade / 3)));
        act(() => root.render(suspending(PAGE_OWN, false)));
        await act(() => new Promise((done) => setTimeout(done, fade / 3)));
      }
      await settle(container);
      expect(layers("leaving")).toHaveLength(0);
      expect(gpu.live.has(lens as never)).toBe(false);
      expect(shownBackdrop()).toBe(BLACK_HOLE);
      act(() => root.unmount());
    });

    it("swaps at once under reduced motion", async () => {
      const lens = await atLens(true);
      act(() => root.render(pane(PAGE_OWN, true)));
      expect(layers("leaving")).toHaveLength(0);
      await settle(container);
      expect(shownBackdrop()).toBe(BLACK_HOLE);
      expect(gpu.live.has(lens as never)).toBe(false);
      act(() => root.unmount());
    });

    /** Whether any layer the host draws still runs a fade. */
    const fading = () =>
      [...container.querySelectorAll<HTMLElement>("[data-backdrop-layer]")].some((layer) =>
        layer.getAnimations().some((fade) => fade.playState !== "finished"),
      );
    /** Motion reduced as the owner's setting paints it, read by every motion hook. */
    const reduceMotion = async (reduced: boolean) => {
      act(() => {
        if (reduced) document.documentElement.setAttribute("data-motion", "reduced");
        else document.documentElement.removeAttribute("data-motion");
      });
      await settle(container);
    };

    it("cuts a crossfade under way when motion is reduced, and swaps at once after", async () => {
      const lens = await atLens(false);
      act(() => root.render(pane(PAGE_OWN, false)));
      await settle(container);
      expect(layers("leaving")).toHaveLength(1);
      expect(fading()).toBe(true);
      try {
        await reduceMotion(true);
        // The one it was leaving is gone and the one it was showing stands still, both at once.
        expect(layers("leaving")).toHaveLength(0);
        expect(gpu.live.has(lens as never)).toBe(false);
        expect(shownBackdrop()).toBe(BLACK_HOLE);
        expect(fading()).toBe(false);
        // The next page swaps without a fade.
        act(() => root.render(pane(PAGE_A, false)));
        expect(layers("leaving")).toHaveLength(0);
        await settle(container);
        expect(shownBackdrop()).toBe(LENS);
        expect(fading()).toBe(false);
      } finally {
        await reduceMotion(false);
        act(() => root.unmount());
      }
    });

    it("cuts a held backdrop when motion is reduced on a page with no head", async () => {
      const lens = await atLens(false);
      act(() => root.render(createElement(Pane, { at: PAGE_B, bare: true })));
      await settle(container);
      // No head declared: what was shown is held, then fades; it left the page with the space it was drawn in.
      expect(layers("leaving")).toHaveLength(0);
      expect(gpu.live.has(lens as never)).toBe(true);
      try {
        await reduceMotion(true);
        expect(gpu.live.has(lens as never)).toBe(false);
        act(() => root.render(pane(PAGE_OWN, false)));
        await settle(container);
        expect(shownBackdrop()).toBe(BLACK_HOLE);
        expect(layers("leaving")).toHaveLength(0);
        expect(fading()).toBe(false);
      } finally {
        await reduceMotion(false);
        act(() => root.unmount());
      }
    });

    it("lets the one it leaves go at once when its family is unloaded", async () => {
      const lens = await atLens(false);
      act(() => root.render(pane(PAGE_OWN, false)));
      await settle(container);
      expect(layers("leaving")).toHaveLength(1);
      // The backdrops' family goes while Lens fades: nothing of it is drawn any more.
      act(() =>
        syncPagePlugins(PAGE_FAMILIES.filter((plugin) => !plugin.name.startsWith("backdrops"))),
      );
      await settle(container);
      expect(layers("leaving")).toHaveLength(0);
      expect(gpu.live.has(lens as never)).toBe(false);
      act(() => syncPagePlugins(PAGE_FAMILIES));
      act(() => root.unmount());
    });
  });
});
