/**
 * Text contrast as the page paints it (DESIGN-UI.md → Design tokens → Inks →
 * Text contrast): core's setting names the level on `<html>`; unset, it is
 * the standard, or strong while the device asks for more contrast; whoever
 * paints outside CSS hears a change of level as a change of appearance; and
 * the next boot starts at the level last painted.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { BUNDLED_DECLARATIONS } from "@kb/bundled";
import { TEXT_CONTRAST_OPTION_IDS, TEXT_CONTRASTS } from "@kb/appearance";
import { extensionNodeId, SYSTEM_IDS } from "@kb/model";
import { foldSeed } from "@kb/seed";
import { browserHost, syncUiPlugins } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { designSystemsUiPlugin } from "@/design-systems";
import { PAINTED_STORAGE_KEY, startDesignSystems } from "@/stores/design-system.store";
import { useGraphStore } from "@/stores/graph.store";
import { usePrefsStore } from "@/stores/prefs.store";
import { syncPagePlugins } from "@/test-support/page-plugins";

const SEED = foldSeed(BUNDLED_DECLARATIONS, "2026-01-01T00:00:00.000Z").nodes;
const CORE = extensionNodeId("core");

/** The graph, with core's node choosing the option node `option` (none: nothing chosen). */
function choosing(option?: string): void {
  const nodes = SEED.map((node) =>
    node.id === CORE && option !== undefined
      ? {
          ...node,
          props: {
            ...node.props,
            [SYSTEM_IDS.textContrastField]: [{ t: "ref" as const, v: option }],
          },
        }
      : node,
  );
  useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures");
}

const level = () => document.documentElement.getAttribute("data-text-contrast");
const recorded = () => JSON.parse(localStorage.getItem(PAINTED_STORAGE_KEY) ?? "null");

let installed: InstalledDom;
let stop: () => void;
const g = globalThis as Record<string, unknown>;
const savedStorage = g.localStorage;

beforeAll(() => {
  installed = installDomGlobals();
  g.localStorage = installed.window.localStorage;
  syncPagePlugins([designSystemsUiPlugin]);
  choosing();
  stop = startDesignSystems();
});
beforeEach(() => {
  usePrefsStore.setState({ moreContrast: false });
  choosing();
});
afterAll(() => {
  stop();
  syncUiPlugins([]);
  g.localStorage = savedStorage;
  installed.restore();
});

it("paints the level core's setting chooses, and keeps it for the next boot", () => {
  for (const chosen of TEXT_CONTRASTS) {
    choosing(TEXT_CONTRAST_OPTION_IDS[chosen]);
    expect(level()).toBe(chosen);
    expect(recorded()).toMatchObject({ id: "kb", textContrast: chosen });
  }
});

it("unset, or naming no level, is the standard, and strong while the device asks for more", () => {
  expect(level()).toBe("standard");
  usePrefsStore.setState({ moreContrast: true });
  expect(level()).toBe("strong");
  choosing("n.no-level");
  expect(level()).toBe("strong");
  usePrefsStore.setState({ moreContrast: false });
  expect(level()).toBe("standard");
});

it("a level chosen is kept whatever the device asks for", () => {
  choosing(TEXT_CONTRAST_OPTION_IDS.soft);
  usePrefsStore.setState({ moreContrast: true });
  expect(level()).toBe("soft");
});

it("is a change of appearance to what copies the inks out", () => {
  const keys = TEXT_CONTRASTS.map((chosen) => {
    choosing(TEXT_CONTRAST_OPTION_IDS[chosen]);
    return browserHost().appearance().key;
  });
  expect(new Set(keys).size).toBe(TEXT_CONTRASTS.length);
});

it("a crossfade to a level is begun once, however the graph moves before it is drawn", () => {
  const begun: (() => void)[] = [];
  document.startViewTransition = (update) => {
    if (typeof update === "function") begun.push(() => void update());
    const done = Promise.resolve();
    return {
      ready: done,
      finished: done,
      updateCallbackDone: done,
      skipTransition: () => {},
    } as ViewTransition;
  };
  try {
    choosing(TEXT_CONTRAST_OPTION_IDS.strong);
    choosing(TEXT_CONTRAST_OPTION_IDS.strong);
    expect(begun).toHaveLength(1);
    begun[0]?.();
    expect(level()).toBe("strong");
  } finally {
    Reflect.deleteProperty(document, "startViewTransition");
  }
});
