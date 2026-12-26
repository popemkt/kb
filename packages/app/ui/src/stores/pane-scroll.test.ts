/**
 * Back and Forward return to where a page was scrolled (DESIGN-UI.md →
 * Panes and layouts): the focused pane's offset at each history entry, put
 * back once the page is drawn as tall as it was, unless the person has
 * moved it meanwhile.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getPath, navigate, subscribePath } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { keepEntryScroll } from "./pane-scroll";
import { useWorkspaceStore } from "./workspace.store";

/** The history entry the page stands at. */
const here = () => ({ state: window.history.state as unknown, url: getPath() });

describe("the scroll Back returns to", () => {
  let dom: InstalledDom;
  let region: HTMLElement;
  let path: HTMLElement;
  let stops: Array<() => void> = [];

  beforeAll(() => {
    dom = installDomGlobals();
  });
  afterAll(() => dom.restore());
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "performance", "setTimeout", "Date"] });
    const { focused } = useWorkspaceStore.getState();
    document.body.innerHTML = `<div data-pane="${focused}"><div data-pane-path><main data-main-region="scroll"></main></div></div>`;
    path = document.querySelector<HTMLElement>("[data-pane-path]") ?? document.body;
    region = document.querySelector<HTMLElement>("main") ?? document.body;
    navigate("/node/list");
    draw(3000);
    stops = [subscribePath(() => {}), keepEntryScroll()];
  });
  afterEach(() => {
    for (const stop of stops) stop();
    vi.useRealTimers();
  });

  const event = (type: string) => new dom.window.Event(type) as unknown as Event;
  /** The page at the address, drawn `height` tall. */
  function draw(height: number) {
    path.setAttribute("data-pane-path", getPath());
    Object.defineProperty(region, "scrollHeight", { configurable: true, value: height });
    Object.defineProperty(region, "clientHeight", { configurable: true, value: 500 });
    if (region.scrollTop > height - 500) scrollTo(Math.max(0, height - 500));
  }
  function scrollTo(top: number) {
    region.scrollTop = top;
    region.dispatchEvent(event("scroll"));
  }
  /** Stand at entry `at` again, as the browser says a Back did. */
  function returnTo(at: { readonly state: unknown; readonly url: string }) {
    window.history.replaceState(at.state, "", at.url);
    window.dispatchEvent(event("popstate"));
  }

  it("puts the page back once it is drawn, and as tall as it was", () => {
    scrollTo(1400);
    const list = here();
    navigate("/node/one-of-them");
    draw(600);
    expect(region.scrollTop).toBe(100);

    returnTo(list);
    vi.advanceTimersByTime(50);
    // Still the other page's rows, then this page with few of its own.
    expect(region.scrollTop).toBe(100);
    draw(800);
    vi.advanceTimersByTime(50);
    expect(region.scrollTop).toBe(100);
    draw(3000);
    vi.advanceTimersByTime(50);
    expect(region.scrollTop).toBe(1400);
  });

  it("keeps nothing for a page opened again where one was left", () => {
    scrollTo(1400);
    const list = here();
    navigate("/node/one-of-them");
    draw(3000);
    scrollTo(700);
    returnTo(list);
    vi.advanceTimersByTime(50);
    // The same step of the history, the same page: another opening of it, left at its top.
    vi.setSystemTime(Date.now() + 1000);
    navigate("/node/one-of-them");
    draw(3000);
    region.scrollTop = 0;
    const again = here();
    navigate("/node/another");
    draw(3000);
    returnTo(again);
    draw(3000);
    vi.advanceTimersByTime(50);
    expect(region.scrollTop).toBe(0);
  });

  it("leaves the page alone once the person moves it", () => {
    scrollTo(1400);
    const list = here();
    navigate("/node/one-of-them");
    draw(600);
    returnTo(list);
    window.dispatchEvent(event("wheel"));
    draw(3000);
    vi.advanceTimersByTime(200);
    expect(region.scrollTop).toBe(100);
  });
});
