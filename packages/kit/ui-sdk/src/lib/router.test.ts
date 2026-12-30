import { afterEach, describe, expect, it, vi } from "vitest";
import { outlineLocationOf, outlinePath, type OutlineLocation } from "./router";

interface Entry {
  readonly path: string;
  readonly state: unknown;
}

/** The History interface used by both the browser and desktop shell. */
class TestWindow extends EventTarget {
  private active = 0;
  private entries: Entry[] = [{ path: "/", state: null }];

  get location() {
    return new URL(this.entries[this.active]?.path ?? "/", "https://kb.test");
  }

  get history() {
    return {
      state: this.entries[this.active]?.state,
      replaceState: (state: unknown, _unused: string, path: string) => {
        this.entries[this.active] = { path, state };
      },
      pushState: (state: unknown, _unused: string, path: string) => {
        this.entries.splice(this.active + 1, this.entries.length, { path, state });
        this.active += 1;
      },
      go: (delta: number) => {
        const next = this.active + delta;
        if (this.entries[next] === undefined) return;
        this.active = next;
        this.dispatchEvent(new Event("popstate"));
      },
    };
  }
}

async function freshRouter() {
  vi.resetModules();
  return import("./router");
}

describe("in-app history", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("notifies on traversal, keeps replacements in place and drops forward on a branch", async () => {
    vi.stubGlobal("window", new TestWindow());
    const { canGo, getPath, go, navigate, replacePath, subscribePath } = await freshRouter();
    const changed = vi.fn(getPath);
    const stop = subscribePath(changed);
    try {
      expect(canGo()).toEqual({ back: false, forward: false });
      navigate("/node/backlog");
      replacePath("/node/launch");
      expect(canGo()).toEqual({ back: true, forward: false });
      go(-1);
      expect(canGo()).toEqual({ back: false, forward: true });
      expect(changed.mock.results.map(({ value }) => value)).toEqual([
        "/node/backlog",
        "/node/launch",
        "/",
      ]);
      go(1);
      expect(getPath()).toBe("/node/launch");
      go(-1);
      navigate("/node/spec");
      go(1);
      expect(getPath()).toBe("/node/spec");
      expect(canGo()).toEqual({ back: true, forward: false });
    } finally {
      stop();
    }
  });

  it("retains back on reload while forward stays unknown until observed", async () => {
    const page = new TestWindow();
    vi.stubGlobal("window", page);
    const { navigate } = await freshRouter();
    navigate("/node/atlas");
    navigate("/node/backlog");
    page.history.go(-1);

    const { canGo, go, subscribePath } = await freshRouter();
    const stop = subscribePath(() => {});
    try {
      expect(canGo()).toEqual({ back: true, forward: false });
      go(1);
      expect(page.location.pathname).toBe("/node/atlas");
      page.history.go(1);
      go(-1);
      expect(canGo()).toEqual({ back: true, forward: true });
    } finally {
      stop();
    }
  });

  it("clears callback parameters in the same entry and preserves its state", async () => {
    const page = new TestWindow();
    vi.stubGlobal("window", page);
    const { canGo, getPath, go, navigate, replacePath } = await freshRouter();
    const callback = "/calendar/connect";
    navigate(`${callback}?code=one-shot#return`);
    page.history.replaceState(
      Object.assign({ marker: "kept" }, page.history.state),
      "",
      `${callback}?code=one-shot#return`,
    );
    replacePath(callback);
    expect(page.location.href).toBe(`https://kb.test${callback}`);
    expect(page.history.state).toMatchObject({ marker: "kept" });
    expect(canGo()).toEqual({ back: true, forward: false });
    go(-1);
    expect(getPath()).toBe("/");
    go(1);
    expect(page.location.href).toBe(`https://kb.test${callback}`);
  });
});

describe("the outline location", () => {
  const places: readonly [OutlineLocation, string][] = [
    [{ scope: null, zoom: null }, "/"],
    [{ scope: null, zoom: "n.a" }, "/outline/n.a"],
    [{ scope: "/inbox", zoom: null }, "/inbox/outline"],
    [{ scope: "/inbox", zoom: "a" }, "/inbox/outline/a"],
    [{ scope: "/cases/q1", zoom: "b" }, "/cases/q1/outline/b"],
    [{ scope: "/cases/q1/jan", zoom: "c" }, "/cases/q1/jan/outline/c"],
    [{ scope: "/cases/q1/jan", zoom: null }, "/cases/q1/jan/outline"],
    [{ scope: "/example/o.1", zoom: null }, "/example/o.1/outline"],
    [{ scope: "/example/o.1", zoom: "n.a" }, "/example/o.1/outline/n.a"],
    [{ scope: null, zoom: "a b/c" }, "/outline/a%20b%2Fc"],
  ];

  it.each(places)("%o is %s, and reads back", (at, path) => {
    expect(outlinePath(at)).toBe(path);
    expect(outlineLocationOf(path, at.scope)).toEqual(at);
  });

  it("normalizes each scope segment without splitting an encoded slash", () => {
    expect(outlineLocationOf("/example/a%2Eb%2fc/outline/a%2Eb", "/example/a.b%2Fc")).toEqual({
      scope: "/example/a.b%2Fc",
      zoom: "a.b",
    });
  });

  it("names no place for any other path, or one that does not decode", () => {
    for (const path of [
      "/outline",
      "/graph",
      "/node/n.a",
      "/example/o.1",
      "/example/o.1/graph",
      "/outline/%E0%A4%A",
      "/example/%E0%A4%A/outline/id",
    ]) {
      expect(outlineLocationOf(path, null)).toBeNull();
      expect(outlineLocationOf(path, "/example/o.1")).toBeNull();
    }
  });
});
