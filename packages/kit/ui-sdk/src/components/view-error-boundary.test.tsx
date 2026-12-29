import { act, createElement, Suspense, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type BuildEnv, watchForNewBuild } from "../lib/stale-build";
import { deferred, lazy } from "./deferred";
import { LazyPart } from "./lazy-part";
import { ViewError, ViewErrorBoundary } from "./view-error-boundary";

function Boom({ fail }: { fail: boolean }): ReactElement {
  if (fail) throw new Error("webgl kaboom");
  return createElement("div", { "data-testid": "ok" }, "ok");
}

/** A view whose chunk the server no longer has: the tab outlived its build. */
function Gone(): ReactElement {
  throw new TypeError(
    "Failed to fetch dynamically imported module: https://kb/static/composer-page-CSoHrcCV.js",
  );
}

/** A page of a build, but for where its server is. */
const AWAY_PAGE: Omit<BuildEnv, "away" | "reachable" | "onReachable"> = {
  build: "/static/index-part.js",
  storage: { getItem: () => null, setItem: () => {} },
  reload: () => {},
  idle: () => Promise.resolve(),
  carry: () => {},
  announce: () => {},
};

function Shell({ children }: { children: ReactNode }): ReactElement {
  return createElement(
    "div",
    { "data-testid": "shell-chrome" },
    createElement("header", null, "kb chrome"),
    createElement("main", null, children),
  );
}

/** The route `key`'s place, with `child` in it. */
function place(key: string, child: ReactElement): ReactElement {
  return createElement(ViewErrorBoundary, {
    resetKey: key,
    children: createElement(Suspense, { fallback: null }, child),
  });
}

describe("ViewErrorBoundary", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;
  let consoleError: typeof console.error;

  beforeAll(() => {
    dom = new Window();
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.Node = dom.Node;
  });

  beforeEach(() => {
    consoleError = console.error;
    console.error = () => {};
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });

  afterEach(() => {
    console.error = consoleError;
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("renders children when healthy", () => {
    act(() => {
      root.render(
        createElement(ViewErrorBoundary, { children: createElement(Boom, { fail: false }) }),
      );
    });
    expect(container.querySelector('[data-testid="ok"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="view-error"]')).toBeNull();
  });

  it("contains a crash inside the view while shell chrome stays mounted", () => {
    act(() => {
      root.render(
        createElement(Shell, {
          children: createElement(ViewErrorBoundary, {
            title: "Graph crashed",
            children: createElement(Boom, { fail: true }),
          }),
        }),
      );
    });
    expect(container.querySelector('[data-testid="shell-chrome"]')).not.toBeNull();
    expect(container.textContent).toContain("kb chrome");
    expect(container.querySelector('[data-testid="view-error"]')).not.toBeNull();
    expect(container.textContent).toContain("Graph crashed");
    expect(container.textContent).toContain("webgl kaboom");
  });

  it("resetKey recovers after the child stops throwing", () => {
    function Controlled({ failProp }: { failProp: boolean }): ReactElement {
      return createElement(ViewErrorBoundary, {
        title: "Canvas crashed",
        resetKey: failProp ? "bad" : "good",
        children: createElement(Boom, { fail: failProp }),
      });
    }

    act(() => {
      root.render(createElement(Controlled, { failProp: true }));
    });
    expect(container.querySelector('[data-testid="view-error"]')).not.toBeNull();

    act(() => {
      root.render(createElement(Controlled, { failProp: false }));
    });
    expect(container.querySelector('[data-testid="ok"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="view-error"]')).toBeNull();
  });

  it("reloads into the new build once, saying so, when its view's chunk is gone", async () => {
    const storage = new Map<string, string>();
    let reloads = 0;
    /** The page as the shell installs it, of `build`, in a tab whose storage outlives its reloads. */
    const install = (build: string) =>
      watchForNewBuild(new EventTarget(), {
        build,
        storage: {
          getItem: (key) => storage.get(key) ?? null,
          setItem: (key, value) => void storage.set(key, value),
        },
        reload: () => void reloads++,
        idle: () => Promise.resolve(),
        away: () => false,
        reachable: () => Promise.resolve(true),
        onReachable: () => () => {},
        carry: () => {},
        announce: () => {},
      });
    const gallery = (key: string) =>
      createElement(ViewErrorBoundary, {
        title: "Gallery crashed",
        resetKey: key,
        children: createElement(Gone),
      });

    const old = install("/static/index-old.js");
    // Once the server answered and the page is idle: here at once.
    await act(async () => {
      root.render(gallery("first"));
    });
    expect(reloads).toBe(1);
    expect(container.textContent).toContain("kb was updated");
    expect(container.textContent).not.toContain("Gallery crashed");
    old();

    // A page of a build this tab reloaded for already: the failure is
    // shown, not reloaded again (stale-build.test models the fresh page).
    storage.set("kb.reloaded-for-build", "/static/index-same.js");
    const same = install("/static/index-same.js");
    await act(async () => {
      root.render(gallery("again"));
    });
    expect(reloads).toBe(1);
    expect(container.textContent).toContain("Gallery crashed");
    expect(container.textContent).toContain("Failed to fetch dynamically imported module");
    same();
  });

  it("waits for a server that is away, and draws the view once it is back", async () => {
    const server = { up: false, back: new Set<() => void>() };
    const announced: string[] = [];
    let reloads = 0;
    const stop = watchForNewBuild(new EventTarget(), {
      build: "/static/index-away.js",
      storage: { getItem: () => null, setItem: () => {} },
      reload: () => void reloads++,
      idle: () => Promise.resolve(),
      away: () => false,
      reachable: () => Promise.resolve(server.up),
      onReachable: (back) => {
        server.back.add(back);
        return () => void server.back.delete(back);
      },
      carry: () => {},
      announce: (state) => announced.push(state),
    });
    let asked = 0;
    const Canvases = lazy(async () => {
      asked += 1;
      if (!server.up)
        throw new TypeError("Failed to fetch dynamically imported module: /static/canvas-list.js");
      return { default: () => createElement("div", { "data-testid": "ok" }, "canvases") };
    });
    const faults: Error[] = [];
    const page = (key: string) =>
      createElement(ViewErrorBoundary, {
        title: "Canvas crashed",
        resetKey: key,
        onError: (error) => faults.push(error),
        children: createElement(Suspense, { fallback: null }, createElement(Canvases)),
      });

    await act(async () => {
      root.render(page("canvases"));
    });
    expect(container.textContent).toContain("kb is not reachable");
    expect(container.textContent).toContain("This page opens when kb is back.");
    // Asked for by hand while the server is away: the same answer, from a new load.
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="view-error-retry"]')?.click();
    });
    expect(asked).toBe(2);
    expect(container.textContent).toContain("kb is not reachable");

    server.up = true;
    await act(async () => {
      for (const back of server.back) back();
    });
    expect(container.querySelector('[data-testid="ok"]')).not.toBeNull();
    expect(asked).toBe(3);
    // Nobody waits any longer, nothing reloaded, and no provider was faulted.
    expect(server.back.size).toBe(0);
    expect([reloads, announced, faults]).toEqual([0, [], []]);
    stop();
  });

  it("keeps a part's fallback while its server is away, and the page around it, and draws it after", async () => {
    const server = { up: false, back: new Set<() => void>() };
    const stop = watchForNewBuild(new EventTarget(), {
      ...AWAY_PAGE,
      away: () => !server.up,
      reachable: () => Promise.resolve(server.up),
      onReachable: (back) => {
        server.back.add(back);
        return () => void server.back.delete(back);
      },
    });
    const Late = deferred(
      () => Promise.resolve(() => createElement("div", { "data-testid": "ok" }, "late")),
      { fallback: createElement("p", null, "loading") },
    );
    await act(async () => {
      root.render(place("page", createElement(Shell, { children: createElement(Late) })));
    });
    expect(container.textContent).toBe("kb chromeloading");
    server.up = true;
    await act(async () => {
      for (const back of server.back) back();
    });
    expect(container.textContent).toBe("kb chromelate");
    stop();
  });

  it("tells who asked for a part that its server is away, who may let it go and ask again", async () => {
    const server = { up: false, back: new Set<() => void>() };
    const stop = watchForNewBuild(new EventTarget(), {
      ...AWAY_PAGE,
      away: () => !server.up,
      reachable: () => Promise.resolve(server.up),
      onReachable: (back) => {
        server.back.add(back);
        return () => void server.back.delete(back);
      },
    });
    const Asked = lazy(() => Promise.resolve({ default: () => createElement("p", null, "asked") }));
    let away = 0;
    const press = () =>
      act(async () => {
        root.render(
          createElement(LazyPart, {
            onAway: () => {
              away += 1;
              root.render(null);
            },
            children: createElement(Asked),
          }),
        );
      });
    await press();
    expect([away, container.textContent]).toEqual([1, ""]);
    server.up = true;
    // Nothing of it comes by itself.
    await act(async () => {
      for (const back of server.back) back();
    });
    expect(container.textContent).toBe("");
    await press();
    expect([away, container.textContent]).toEqual([1, "asked"]);
    stop();
  });

  it("gives a part that crashes to the boundary over it", async () => {
    const Part = deferred(() => Promise.resolve(Boom));
    await act(async () => {
      root.render(place("page", createElement(Part, { fail: true })));
    });
    expect(container.textContent).toContain("webgl kaboom");
  });

  it("asks again for a view left while the server was away, rather than take its old failure for an update", async () => {
    const server = { up: false };
    let reloads = 0;
    const stop = watchForNewBuild(new EventTarget(), {
      build: "/static/index-left.js",
      storage: { getItem: () => null, setItem: () => {} },
      reload: () => void reloads++,
      idle: () => Promise.resolve(),
      away: () => false,
      reachable: () => Promise.resolve(server.up),
      onReachable: () => () => {},
      carry: () => {},
      announce: () => {},
    });
    const Left = lazy(async () => {
      if (!server.up) throw new TypeError("Importing a module script failed.");
      return { default: () => createElement("div", { "data-testid": "ok" }, "left") };
    });
    await act(async () => {
      root.render(place("left", createElement(Left)));
    });
    await act(async () => {
      root.render(place("home", createElement("p", null, "home")));
    });
    server.up = true;
    await act(async () => {
      root.render(place("left", createElement(Left)));
    });
    expect(container.querySelector('[data-testid="ok"]')).not.toBeNull();
    expect(reloads).toBe(0);
    stop();
  });

  it("ViewError retry button invokes onRetry", () => {
    let clicked = false;
    act(() => {
      root.render(
        createElement(ViewError, {
          title: "Canvas crashed",
          onRetry: () => {
            clicked = true;
          },
        }),
      );
    });
    const btn = container.querySelector('[data-testid="view-error-retry"]') as HTMLButtonElement;
    act(() => {
      btn.click();
    });
    expect(clicked).toBe(true);
  });
});
