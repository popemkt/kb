// @vitest-environment happy-dom
/**
 * What pauses a backdrop (DESIGN-UI.md → Page-head backdrops → A page at
 * rest): one watch, whoever draws. The clock is faked; the page's events
 * are real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REST_AFTER_MS, stirPage } from "./page-rest.ts";
import { holdAmbient, standsStill, watchPlayback, type PlaybackWatch } from "./playback.ts";

/** An IntersectionObserver the test drives by hand. */
class FakeObserver {
  static current: FakeObserver | null = null;
  readonly callback: (entries: { isIntersecting: boolean }[]) => void;
  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
    this.callback = callback;
    FakeObserver.current = this;
  }
  observe() {}
  disconnect() {
    FakeObserver.current = null;
  }
  show(isIntersecting: boolean) {
    this.callback([{ isIntersecting }]);
  }
}

/** A ResizeObserver the test drives by hand; each reports for the element of its own watch. */
class FakeSizes {
  static current: FakeSizes | null = null;
  readonly callback: (entries: { contentRect: { width: number; height: number } }[]) => void;
  constructor(callback: FakeSizes["callback"]) {
    this.callback = callback;
    FakeSizes.current = this;
  }
  observe() {}
  disconnect() {
    FakeSizes.current = null;
  }
  size(width: number, height: number) {
    this.callback([{ contentRect: { width, height } }]);
  }
}

const watches: PlaybackWatch[] = [];
/** A watch on an element of its own, and every answer it has told. */
function watched(reducedMotion?: boolean, software?: () => boolean) {
  const heard: boolean[] = [];
  const watch = watchPlayback(
    document.createElement("div"),
    (playing) => heard.push(playing),
    reducedMotion,
    software,
  );
  watches.push(watch);
  return { heard, watch };
}

/** The tab is hidden, or shown again. */
function tab(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { value: hidden, configurable: true });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IntersectionObserver", FakeObserver);
  vi.stubGlobal("ResizeObserver", FakeSizes);
});
afterEach(() => {
  for (const watch of watches.splice(0)) watch.dispose();
  Reflect.deleteProperty(document, "hidden");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("watchPlayback", () => {
  it("plays while visible and on screen, and tells each change once", () => {
    const { heard, watch } = watched();
    expect(watch.playing()).toBe(true);
    FakeObserver.current?.show(false);
    FakeObserver.current?.show(false);
    FakeObserver.current?.show(true);
    expect(heard).toEqual([false, true]);
    watch.dispose();
    expect(FakeObserver.current).toBeNull();
  });

  it("never plays under reduced motion", () => {
    const { heard, watch } = watched(true);
    FakeObserver.current?.show(true);
    vi.advanceTimersByTime(REST_AFTER_MS);
    document.body.dispatchEvent(new Event("pointermove", { bubbles: true }));
    expect(watch.playing()).toBe(false);
    expect(heard).toEqual([false]);
  });

  it("never plays what the processor draws, from when that is known", () => {
    let software = false;
    const { heard, watch } = watched(false, () => software);
    expect(watch.playing()).toBe(true);
    software = true;
    expect(watch.playing()).toBe(false);
    FakeObserver.current?.show(true);
    vi.advanceTimersByTime(REST_AFTER_MS);
    window.dispatchEvent(new Event("pointermove"));
    tab(true);
    tab(false);
    expect(watch.playing()).toBe(false);
    expect(heard).toEqual([false]);
  });

  it("rests once nothing has stirred the page for its stretch, and plays at the next move", () => {
    const { heard, watch } = watched();
    vi.advanceTimersByTime(REST_AFTER_MS - 1);
    expect(watch.playing()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(watch.playing()).toBe(false);
    window.dispatchEvent(new Event("pointermove"));
    expect(watch.playing()).toBe(true);
    // A move begins a whole stretch again.
    vi.advanceTimersByTime(REST_AFTER_MS - 1);
    expect(heard).toEqual([false, true]);
    vi.advanceTimersByTime(1);
    expect(heard).toEqual([false, true, false]);
  });

  it.each(["pointermove", "pointerdown", "keydown", "wheel", "touchmove", "scroll"])(
    "hears a %s, whatever stops it on its way",
    (type) => {
      const { watch } = watched();
      const box = document.body.appendChild(document.createElement("div"));
      box.addEventListener(type, (event) => event.stopPropagation());
      vi.advanceTimersByTime(REST_AFTER_MS);
      expect(watch.playing()).toBe(false);
      // A scroll of a box within the page does not bubble.
      box.dispatchEvent(new Event(type));
      expect(watch.playing()).toBe(true);
      box.remove();
    },
  );

  it("wakes when what it watches is given another size, whatever resized it", () => {
    const { heard, watch } = watched();
    vi.advanceTimersByTime(REST_AFTER_MS);
    // What it is first seen at, and the same size told again, are no change.
    FakeSizes.current?.size(1060, 400);
    FakeSizes.current?.size(1060, 400);
    expect(watch.playing()).toBe(false);
    FakeSizes.current?.size(1280, 400);
    expect(watch.playing()).toBe(true);
    vi.advanceTimersByTime(REST_AFTER_MS);
    FakeSizes.current?.size(1280, 300);
    expect(heard).toEqual([false, true, false, true]);
    watch.dispose();
    expect(FakeSizes.current).toBeNull();
  });

  it("stays awake while something goes on happening, on one timer that a move never sets again", () => {
    const { heard } = watched();
    const set = vi.spyOn(globalThis, "setTimeout");
    // Four stretches, a move every 10 ms, and what the page tells of itself.
    for (let ms = 0; ms < 4 * REST_AFTER_MS; ms += 10) {
      vi.advanceTimersByTime(10);
      if (ms % 1000 === 0) stirPage();
      else window.dispatchEvent(new Event("pointermove"));
    }
    expect(heard).toEqual([]);
    expect(set.mock.calls.length).toBeLessThanOrEqual(4);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("holds no timer at rest", () => {
    const { heard } = watched();
    vi.advanceTimersByTime(REST_AFTER_MS);
    expect(heard).toEqual([false]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("hears the page once for every backdrop on it, and nothing once the last has gone", () => {
    const listen = vi.spyOn(window, "addEventListener");
    const unlisten = vi.spyOn(window, "removeEventListener");
    const all = [watched(), watched(), watched()];
    const heardOnce = listen.mock.calls.length;
    expect(new Set(listen.mock.calls.map(([type]) => type)).size).toBe(heardOnce);
    for (const [, , how] of listen.mock.calls) expect(how).toMatchObject({ passive: true });
    vi.advanceTimersByTime(REST_AFTER_MS);
    expect(all.map(({ heard }) => heard)).toEqual([[false], [false], [false]]);
    all[0]?.watch.dispose();
    all[1]?.watch.dispose();
    expect(unlisten).not.toHaveBeenCalled();
    window.dispatchEvent(new Event("pointermove"));
    expect(all.map(({ heard }) => heard.length)).toEqual([1, 1, 2]);
    all[2]?.watch.dispose();
    expect(unlisten.mock.calls.length).toBe(heardOnce);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("plays when its tab is shown again, however long it was hidden", () => {
    const { heard, watch } = watched();
    tab(true);
    vi.advanceTimersByTime(10 * REST_AFTER_MS);
    expect(watch.playing()).toBe(false);
    tab(false);
    expect(watch.playing()).toBe(true);
    expect(heard).toEqual([false, true]);
  });

  it("stays paused out of view, whatever stirs the page", () => {
    const { heard, watch } = watched();
    FakeObserver.current?.show(false);
    vi.advanceTimersByTime(REST_AFTER_MS);
    stirPage();
    expect(watch.playing()).toBe(false);
    expect(heard).toEqual([false]);
  });

  it("wakes a page at rest when a backdrop is newly drawn on it", () => {
    const first = watched();
    vi.advanceTimersByTime(REST_AFTER_MS);
    const second = watched();
    expect([first.watch.playing(), second.watch.playing()]).toEqual([true, true]);
  });
});

describe("standsStill", () => {
  it.each([
    [false, false, false],
    [true, false, true],
    [false, true, true],
    [true, true, true],
  ])("reduced motion %s, drawn in software %s: %s", (reducedMotion, software, still) => {
    expect(standsStill(reducedMotion, software)).toBe(still);
  });
});

describe("holdAmbient", () => {
  it("holds the loops a sheet runs in the element while the page rests", () => {
    const box = document.createElement("div");
    const drop = holdAmbient(box);
    const play = () => box.style.getPropertyValue("--kb-ambient-play");
    expect(play()).not.toBe("paused");
    vi.advanceTimersByTime(REST_AFTER_MS);
    expect(play()).toBe("paused");
    window.dispatchEvent(new Event("keydown"));
    expect(play()).toBe("running");
    drop?.();
    expect(vi.getTimerCount()).toBe(0);
  });
});
