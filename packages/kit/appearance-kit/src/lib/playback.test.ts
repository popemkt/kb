// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchPlayback } from "./playback.ts";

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

describe("watchPlayback", () => {
  beforeEach(() => {
    vi.stubGlobal("IntersectionObserver", FakeObserver);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("plays while visible and on screen, and tells each change once", () => {
    const heard: boolean[] = [];
    const watch = watchPlayback(document.createElement("div"), (p) => heard.push(p));
    expect(watch.playing()).toBe(true);
    FakeObserver.current?.show(false);
    FakeObserver.current?.show(false);
    FakeObserver.current?.show(true);
    expect(heard).toEqual([false, true]);
    watch.dispose();
    expect(FakeObserver.current).toBeNull();
  });

  it("never plays under reduced motion", () => {
    const heard: boolean[] = [];
    const watch = watchPlayback(document.createElement("div"), (p) => heard.push(p), true);
    FakeObserver.current?.show(true);
    expect(watch.playing()).toBe(false);
    expect(heard).toEqual([false]);
    watch.dispose();
  });
});
