/**
 * The tucked view bar and the keyboard (DESIGN-UI.md → Outline layout → The
 * page's title): opening it, folding it by its ×, by Escape or by a press
 * elsewhere, and closing the settings that held it open, and none of them
 * leaves the keyboard on nothing. Its buttons are a finger wide to a finger,
 * and each view's is told apart by its icon alone, as a narrow bar draws it.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { present } from "@kb/model";
import { bundledSeed } from "@kb/bundled";
import { collectionsUiPlugin } from "@kb/collections-ui";
import { ViewSettingsPopoverHost, ViewToolbar } from "@kb/outline-ui";
import { browserHost, syncUiPlugins } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { OutlineListView } from "@kb/views";
import { useGraphStore } from "@/stores/graph.store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { syncPagePlugins } from "@/test-support/page-plugins";

const ISO = "2026-10-01T00:00:00.000Z";
const FRAME = "n.page";

/** What the keyboard is on, by name. */
const focused = () => document.activeElement?.getAttribute("aria-label");
/** Whether the view settings the bar opens are open. */
const settings = () => document.querySelector("[data-view-settings-popover]") !== null;
/** Escape, pressed where the keyboard is. */
const escape = () =>
  act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });

describe("the tucked view bar", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    syncPagePlugins([outlineUiPlugin, collectionsUiPlugin]);
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
    syncUiPlugins([]);
  });

  beforeEach(async () => {
    const page = { id: FRAME, text: "A page", props: {}, children: [] };
    useGraphStore
      .getState()
      .hydrateFromWire(
        [...bundledSeed(ISO), { ...page, createdAt: ISO, updatedAt: ISO }],
        1,
        "fixtures",
      );
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () =>
      root.render(<ViewToolbar frameId={FRAME} view={OutlineListView} tucked />),
    );
  });
  afterEach(() => {
    act(() => {
      root.unmount();
      browserHost().setViewSettingsFrame(null);
    });
    container.remove();
  });

  const button = (name: string) =>
    present(container.querySelector<HTMLElement>(`[aria-label="${name}"]`), name);
  /** Press the button the keyboard is on, or `name` first given it. */
  const press = (name: string) =>
    act(async () => {
      button(name).focus();
      button(name).click();
    });

  it("gives the keyboard to its first view when it opens, and to the gear when it closes", async () => {
    await press("View options");
    expect(focused()).toBe("List");
    await press("Collapse view options");
    expect(focused()).toBe("View options");
  });

  it("gives it to the gear when the settings that held it open close", async () => {
    act(() => browserHost().setViewSettingsFrame(FRAME));
    await press("View settings");
    expect(focused()).toBe("View options");
  });

  it("keeps it on the settings button while the bar stays open", async () => {
    await press("View options");
    await press("View settings");
    expect(focused()).toBe("View settings");
    await press("View settings");
    expect(focused()).toBe("View settings");
  });

  it("folds on Escape, the keyboard on it or not, after the settings it opened", async () => {
    const bar = () => container.querySelector("[data-view-toolbar]") !== null;
    await act(async () =>
      root.render(
        <>
          <ViewToolbar frameId={FRAME} view={OutlineListView} tucked />
          <ViewSettingsPopoverHost />
        </>,
      ),
    );
    await press("View options");
    await press("View settings");
    expect([bar(), settings()]).toEqual([true, true]);
    await escape();
    expect([bar(), settings(), focused()]).toEqual([true, false, "View settings"]);
    await escape();
    expect([bar(), focused()]).toEqual([false, "View options"]);

    await press("View options");
    (document.activeElement as HTMLElement).blur();
    await escape();
    expect([bar(), focused()]).toEqual([false, "View options"]);
  });

  it("leaves it where it is when the pressed button did not hold it", async () => {
    const words = document.createElement("input");
    container.after(words);
    words.focus();
    await act(async () => button("View options").click());
    expect(document.activeElement).toBe(words);
    words.remove();
  });

  it("has only buttons a finger can press", async () => {
    expect(button("View options").closest(".kb-finger-targets")).not.toBeNull();
    expect(button("View options").hasAttribute("data-icon-button")).toBe(true);
    await press("View options");
    const narrow = [...container.querySelectorAll("button")].filter(
      (each) => !each.className.split(" ").includes("pointer-coarse:min-w-11"),
    );
    expect(narrow).toEqual([]);
  });

  it("draws each view by an icon no other view has, and its name", async () => {
    await press("View options");
    const views = [...container.querySelectorAll("[data-mode-button]")];
    expect(views.map((view) => view.textContent)).toEqual([
      "List",
      "Table",
      "Board",
      "Cards",
      "List with detail",
      "Calendar",
    ]);
    // The one chosen is drawn bold, which is its state and not its picture.
    const drawn = views.map((view) => view.querySelector("svg > path")?.getAttribute("d"));
    expect(drawn).not.toContain(undefined);
    expect(new Set(drawn).size).toBe(views.length);
  });
});
