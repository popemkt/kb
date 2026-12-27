import { resolveDark } from "./prefs.store";
import type * as PrefsStore from "./prefs.store";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { present } from "@kb/model";

/** Minimal localStorage + document stubs so the store persists in node. */
function fakeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

function fakeDocument() {
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  return {
    documentElement: {
      classList: {
        toggle: (name: string, force: boolean) => {
          if (force) classes.add(name);
          else classes.delete(name);
          return force;
        },
        contains: (name: string) => classes.has(name),
      },
      setAttribute: (k: string, v: string) => void attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      removeAttribute: (k: string) => void attrs.delete(k),
    },
  };
}

function fakeWindow() {
  type StorageHandler = (e: { type: string; key: string | null; newValue: string | null }) => void;
  const listeners = new Map<string, Set<StorageHandler>>();
  return {
    addEventListener(type: string, handler: StorageHandler) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(handler);
    },
    removeEventListener(type: string, handler: StorageHandler) {
      listeners.get(type)?.delete(handler);
    },
    dispatchEvent(event: { type: string; key: string | null; newValue: string | null }) {
      for (const handler of listeners.get(event.type) ?? []) {
        handler(event);
      }
      return true;
    },
    matchMedia: () => ({ matches: false, addEventListener: () => {} }),
  };
}

const g = globalThis as Record<string, unknown>;
let prefs: typeof PrefsStore;

beforeAll(async () => {
  g.localStorage = fakeStorage();
  g.document = fakeDocument();
  g.window = fakeWindow();
  prefs = await import("./prefs.store");
});

afterAll(() => {
  delete g.localStorage;
  delete g.document;
  delete g.window;
});

describe("loadPrefs", () => {
  it("defaults when key is missing or malformed", () => {
    expect(prefs.loadPrefs(null)).toEqual(prefs.DEFAULT_PREFS);
    expect(prefs.loadPrefs("not json")).toEqual(prefs.DEFAULT_PREFS);
    expect(prefs.loadPrefs("42")).toEqual(prefs.DEFAULT_PREFS);
  });

  it("parses valid values and rejects unknown ones", () => {
    expect(prefs.loadPrefs('{"theme":"dark","width":"full","sidebarOpen":false}', 1280)).toEqual({
      theme: "dark",
      width: "full",
      sidebarOpen: false,
      settingsFolds: {},
    });
    expect(
      prefs.loadPrefs('{"settingsFolds":{"motion":false,"effects":"no"}}', 1280).settingsFolds,
    ).toEqual({});
    expect(prefs.loadPrefs('{"settingsFolds":{"motion":false}}', 1280).settingsFolds).toEqual({
      motion: false,
    });
    expect(prefs.loadPrefs('{"theme":"neon","width":"wide"}', 1280)).toEqual({
      ...prefs.DEFAULT_PREFS,
      sidebarOpen: true,
    });
  });

  it("ignores the retired designSystem pref: the design system is core's setting now", () => {
    const loaded = prefs.loadPrefs('{"theme":"dark","designSystem":"themes.paper"}', 1280);
    expect(loaded).toEqual({ ...prefs.DEFAULT_PREFS, theme: "dark" });
    expect("designSystem" in loaded).toBe(false);
  });

  it("ignores the retired backdrop prefs: the backdrop is core's settings now", () => {
    const loaded = prefs.loadPrefs(
      '{"theme":"dark","headerBackdrop":"gradient","backdropStrength":"vivid","backdropDirection":"up"}',
      1280,
    );
    expect(loaded).toEqual({ ...prefs.DEFAULT_PREFS, theme: "dark" });
    for (const key of ["headerBackdrop", "backdropStrength", "backdropDirection"]) {
      expect(key in loaded).toBe(false);
    }
  });

  it("ignores a stale enabledPlugins key (the server switches extensions now)", () => {
    expect(prefs.loadPrefs('{"enabledPlugins":["lab"]}', 1280)).toEqual({
      ...prefs.DEFAULT_PREFS,
      sidebarOpen: true,
    });
  });

  it("ignores a stale showAllFields key (debug visibility is per node now)", () => {
    // The device-wide switch is gone; a payload written by an older build must
    // not resurrect it as a pref, and must not fail to parse either.
    const loaded = prefs.loadPrefs('{"theme":"dark","showAllFields":true}', 1280);
    expect(loaded).toEqual({ ...prefs.DEFAULT_PREFS, theme: "dark" });
    expect("showAllFields" in loaded).toBe(false);
  });

  it("ignores the retired font pref: the face belongs to the design system", () => {
    const loaded = prefs.loadPrefs('{"theme":"dark","font":"outfit"}', 1280);
    expect(loaded).toEqual({ ...prefs.DEFAULT_PREFS, theme: "dark" });
    expect("font" in loaded).toBe(false);
  });

  it("defaults sidebarOpen from viewport when key is absent", () => {
    expect(prefs.defaultSidebarOpen(1280)).toBe(true);
    expect(prefs.defaultSidebarOpen(800)).toBe(false);
    expect(prefs.loadPrefs(null, 800).sidebarOpen).toBe(false);
    expect(prefs.loadPrefs('{"theme":"system"}', 1280).sidebarOpen).toBe(true);
  });
});

describe("resolveDark", () => {
  it("explicit themes ignore the system preference", () => {
    expect(resolveDark("dark", false)).toBe(true);
    expect(resolveDark("light", true)).toBe(false);
  });

  it("system follows the media query", () => {
    expect(resolveDark("system", true)).toBe(true);
    expect(resolveDark("system", false)).toBe(false);
  });
});

describe("usePrefsStore", () => {
  it("persists setter changes to localStorage[kb-prefs]", () => {
    prefs.usePrefsStore.getState().setTheme("dark");
    prefs.usePrefsStore.getState().setWidth("full");
    prefs.usePrefsStore.getState().setSidebarOpen(false);
    prefs.usePrefsStore.getState().setSettingsFold("motion", false);
    const raw = (g.localStorage as Storage).getItem(prefs.PREFS_STORAGE_KEY);
    expect(JSON.parse(present(raw, "raw json"))).toEqual({
      theme: "dark",
      width: "full",
      sidebarOpen: false,
      settingsFolds: { motion: false },
    });
  });

  it("toggleSidebar persists collapse state", () => {
    prefs.usePrefsStore.getState().setSidebarOpen(true);
    prefs.usePrefsStore.getState().toggleSidebar();
    expect(prefs.usePrefsStore.getState().sidebarOpen).toBe(false);
    const raw = (g.localStorage as Storage).getItem(prefs.PREFS_STORAGE_KEY);
    expect(JSON.parse(present(raw, "raw json")).sidebarOpen).toBe(false);
  });

  it("applies the theme class and the width to <html>, and leaves data-theme to the painter", () => {
    (g.document as Document).documentElement.setAttribute("data-theme", "painted");
    prefs.usePrefsStore.getState().setTheme("dark");
    const root = (
      g.document as {
        documentElement: {
          classList: { contains(n: string): boolean };
          getAttribute(k: string): string | null;
        };
      }
    ).documentElement;
    expect(root.classList.contains("dark")).toBe(true);
    expect(root.getAttribute("data-theme")).toBe("painted");
    expect(root.getAttribute("data-width")).toBe("full");

    prefs.usePrefsStore.getState().setTheme("light");
    expect(root.classList.contains("dark")).toBe(false);
  });
});

describe("initPrefs cross-tab sync", () => {
  it("publishes OS theme changes for canvas renderers without persisting the device signal", () => {
    const previousWindow = g.window;
    const listeners: Array<(event: { matches: boolean }) => void> = [];
    g.window = {
      ...fakeWindow(),
      matchMedia: () => ({
        matches: false,
        addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => {
          listeners.push(listener);
        },
      }),
    };
    try {
      prefs.usePrefsStore.getState().setTheme("system");
      prefs.initPrefs();
      present(listeners[0], "OS theme listener")({ matches: true });
      expect(prefs.usePrefsStore.getState().systemDark).toBe(true);
      expect(
        resolveDark(
          prefs.usePrefsStore.getState().theme,
          prefs.usePrefsStore.getState().systemDark,
        ),
      ).toBe(true);
      expect((g.document as Document).documentElement.classList.contains("dark")).toBe(true);
      const stored = JSON.parse(
        present((g.localStorage as Storage).getItem(prefs.PREFS_STORAGE_KEY), "stored preferences"),
      );
      expect(stored).not.toHaveProperty("systemDark");
    } finally {
      g.window = previousWindow;
      prefs.usePrefsStore.setState({ systemDark: false });
    }
  });

  it("follows what the device says: its own colours over the page, and more contrast", () => {
    const previousWindow = g.window;
    const listeners = new Map<string, (event: { matches: boolean }) => void>();
    g.window = {
      ...fakeWindow(),
      matchMedia: (media: string) => ({
        matches: false,
        addEventListener: (_type: string, listener: (event: { matches: boolean }) => void) => {
          listeners.set(media, listener);
        },
      }),
    };
    try {
      prefs.initPrefs();
      const painted = { painted: "kb", textContrast: "standard" };
      const look = () => prefs.appearanceIn(painted, prefs.usePrefsStore.getState());
      const own = look();
      expect(own.designSystem).toBe("kb");
      present(
        listeners.get("(forced-colors: active)"),
        "forced colours listener",
      )({
        matches: true,
      });
      expect(look().designSystem).toBe("forced-colors");
      expect(look().key).not.toBe(own.key);
      expect(look()).toBe(look());
      expect(prefs.usePrefsStore.getState().moreContrast).toBe(false);
      present(
        listeners.get("(prefers-contrast: more)"),
        "more contrast listener",
      )({ matches: true });
      expect(prefs.usePrefsStore.getState().moreContrast).toBe(true);
    } finally {
      g.window = previousWindow;
      prefs.usePrefsStore.setState({ forcedColors: false, moreContrast: false });
    }
  });

  it("storage event updates store state and re-applies html attrs", () => {
    (g.localStorage as Storage).setItem(
      prefs.PREFS_STORAGE_KEY,
      JSON.stringify({ theme: "dark", width: "full" }),
    );

    prefs.initPrefs();

    (g.localStorage as Storage).setItem(
      prefs.PREFS_STORAGE_KEY,
      JSON.stringify({ theme: "light", width: "centered" }),
    );

    (g.window as ReturnType<typeof fakeWindow>).dispatchEvent({
      type: "storage",
      key: prefs.PREFS_STORAGE_KEY,
      newValue: '{"theme":"light","width":"centered"}',
    });

    expect(prefs.usePrefsStore.getState()).toMatchObject({
      theme: "light",
      width: "centered",
    });

    const root = (
      g.document as {
        documentElement: {
          classList: { contains(n: string): boolean };
          getAttribute(k: string): string | null;
        };
      }
    ).documentElement;
    expect(root.classList.contains("dark")).toBe(false);
    expect(root.getAttribute("data-width")).toBe("centered");
  });
});
