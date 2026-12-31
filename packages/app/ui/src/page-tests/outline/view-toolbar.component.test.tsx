/**
 * A frame's view toolbar and the control that shows it (DESIGN-UI.md → The
 * view toolbar): when it is shown, what the keyboard is on as it comes and
 * goes, and that each setting writes the frame's view node. Its buttons are a
 * finger wide to a finger, and each view is told apart by its icon alone.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultViewIdOf, present, SYSTEM_IDS } from "@kb/model";
import { bundledSeed } from "@kb/bundled";
import { CollectionTableView } from "@kb/collections";
import { collectionsUiPlugin } from "@kb/collections-ui";
import type { WireNode } from "@kb/contracts";
import { outlineNodes, ViewControl, ViewToolbar } from "@kb/outline-ui";
import { getViewConfig, syncUiPlugins } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { OutlineListView } from "@kb/views";
import { framedAs } from "@/fixtures/view-fields";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { syncPagePlugins } from "@/test-support/page-plugins";

const ISO = "2026-10-01T00:00:00.000Z";
const FRAME = "n.page";
const STATUS = "f.status";

type Props = WireNode["props"];

/** A page of two rows, one done and one not, shown as a table with `settings`, or as a plain list. */
function graph(settings?: Props): WireNode[] {
  const wire = (
    id: string,
    text: string,
    props: Props = {},
    children: string[] = [],
  ): WireNode => ({
    id,
    text,
    props,
    children,
    createdAt: ISO,
    updatedAt: ISO,
  });
  const status = (v: string): Props => ({ [STATUS]: [{ t: "str", v }] });
  const page = wire(FRAME, "A page", {}, ["n.a", "n.b"]);
  return [
    ...bundledSeed(ISO),
    wire(STATUS, "status", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] }),
    wire("n.a", "Alpha", status("done")),
    wire("n.b", "Beta", status("doing")),
    ...(settings === undefined ? [page] : framedAs(page, "table", settings)),
  ];
}

/** The settings the frame's view node holds now. */
const stored = () => {
  const nodes = outlineNodes();
  return getViewConfig(nodes.get(defaultViewIdOf(nodes.get(FRAME)) ?? "")?.props);
};

/** What the keyboard is on, by name. */
const focused = () => document.activeElement?.getAttribute("aria-label");

const button = (name: string) =>
  present(document.querySelector<HTMLElement>(`button[aria-label="${name}"]`), name);

/** Take `label` from the menu that is open. */
const pick = (label: string) =>
  act(async () =>
    present(
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
        option.textContent.startsWith(label),
      ),
      label,
    ).click(),
  );

describe("the view toolbar", () => {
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
  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => {
      root.unmount();
      useUiStore.setState({ viewToolbars: {} });
    });
    container.remove();
  });

  /** The control and the toolbar's place, over the page as `settings` make it. */
  // The view's settings load the first time the toolbar opens.
  async function withSettings(change: () => void) {
    await act(async () => change());
    if (bar()) await act(() => vi.dynamicImportSettled());
  }
  async function mount(settings?: Props) {
    useGraphStore.getState().hydrateFromWire(graph(settings), 1, "fixtures");
    const view = settings === undefined ? OutlineListView : CollectionTableView;
    await withSettings(() =>
      root.render(
        <>
          <ViewControl frameId={FRAME} view={view} by={null} />
          <ViewToolbar frameId={FRAME} depth={0} />
        </>,
      ),
    );
  }

  const bar = () => container.querySelector<HTMLElement>('[role="toolbar"]');
  /** Press the button named `name`, the keyboard on it first, as a press puts it. */
  const press = (name: string) =>
    withSettings(() => {
      button(name).focus();
      button(name).click();
    });
  it("is shown and hidden by the control, which points at it while it is shown", async () => {
    await mount();
    expect(bar()).toBeNull();
    await press("Show view toolbar");
    const control = button("Hide view toolbar");
    expect(control.getAttribute("aria-expanded")).toBe("true");
    expect(control.getAttribute("aria-controls")).toBe(bar()?.id);
    expect(document.activeElement).toBe(control);
    await press("Hide view toolbar");
    expect(bar()).toBeNull();
    expect(focused()).toBe("Show view toolbar");
  });

  it("is hidden by Escape, which gives the keyboard back to the control", async () => {
    await mount();
    await press("Show view toolbar");
    await act(async () => {
      button("Filter").focus();
      button("Filter").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(bar()).toBeNull();
    expect(focused()).toBe("Show view toolbar");
  });

  it.each([
    ["a filter", { [SYSTEM_IDS.viewFilterField]: [{ t: "str", v: '{:text "alp"}' }] }],
    [
      "a sort",
      {
        [SYSTEM_IDS.viewSortField]: [{ t: "ref", v: STATUS }],
        [SYSTEM_IDS.viewSortDirField]: [{ t: "str", v: "asc" }],
      },
    ],
  ] satisfies [string, Props][])("shows by itself while the view has %s", async (_, settings) => {
    await mount(settings);
    expect(stored().filters.length + stored().sort.length).toBe(1);
    expect(bar()).not.toBeNull();
    // Until the person says otherwise.
    await press("Hide view toolbar");
    expect(bar()).toBeNull();
  });

  it("offers the settings the view reads, and no others", async () => {
    await mount();
    await press("Show view toolbar");
    const names = () =>
      [...present(bar(), "toolbar").querySelectorAll("button[aria-haspopup]")].map((each) =>
        each.getAttribute("aria-label"),
      );
    expect(names()).toContain("Filter");
    expect(names()).not.toContain("Calculate");
    await act(async () => root.render(null));
    await mount({});
    expect(names()).toEqual(["Sort", "Fields", "Calculate", "100 rows a page", "Filter"]);
  });

  it("adds a filter by its field and value, says it, and takes it away", async () => {
    await mount({});
    await withSettings(() => useUiStore.getState().showViewToolbar(FRAME, true));
    await press("Filter");
    await pick("status");
    await pick("done");
    await vi.waitFor(() => expect(stored().filters).toHaveLength(1));
    expect(document.querySelector("[data-choice-menu]")).toBeNull();
    const filter = present(bar()?.querySelector("[data-view-filter]"), "the filter");
    expect(filter.textContent).toBe("status: done");
    await press("Remove filter status: done");
    await vi.waitFor(() => expect(stored().filters).toEqual([]));
    expect(bar()?.querySelector("[data-view-filter]")).toBeNull();
  });

  it("says a filter again in its place", async () => {
    await mount({
      [SYSTEM_IDS.viewFilterField]: [
        { t: "str", v: `{:field ${STATUS} :eq "done"}` },
        { t: "str", v: '{:text "alp"}' },
      ],
    });
    await press("status: done");
    await pick("doing");
    const said = () =>
      [...(bar()?.querySelectorAll("[data-view-filter]") ?? [])].map((each) => each.textContent);
    await vi.waitFor(() => expect(said()).toEqual(["status: doing", "“alp”"]));
  });

  it("sorts up, then down, then not, by the same press", async () => {
    await mount({});
    await withSettings(() => useUiStore.getState().showViewToolbar(FRAME, true));
    await press("Sort");
    for (const dir of [["asc"], ["desc"], []]) {
      await pick("status");
      await vi.waitFor(() => expect(stored().sort.map((sort) => sort.dir)).toEqual(dir));
    }
  });

  it("chooses a column's calculation in two steps of one menu", async () => {
    await mount({ [SYSTEM_IDS.viewDisplayField]: [{ t: "ref", v: STATUS }] });
    await withSettings(() => useUiStore.getState().showViewToolbar(FRAME, true));
    await press("Calculate");
    await pick("status");
    await pick("Count");
    await vi.waitFor(() => expect(stored().calc).toEqual({ [STATUS]: "count" }));
  });

  it("has only buttons a finger can press", async () => {
    await mount({ [SYSTEM_IDS.viewFilterField]: [{ t: "str", v: '{:text "alp"}' }] });
    expect(button("Hide view toolbar").closest(".kb-finger-targets")).not.toBeNull();
    expect(button("Hide view toolbar").hasAttribute("data-icon-button")).toBe(true);
    const narrow = [...present(bar(), "toolbar").querySelectorAll("button")].filter(
      (each) => !/pointer-coarse:(min-)?w-11/.test(each.className),
    );
    expect(narrow).toEqual([]);
  });

  it("draws each view and each setting by an icon no other has, and names it", async () => {
    await mount({});
    await withSettings(() => useUiStore.getState().showViewToolbar(FRAME, true));
    const views = [...present(bar(), "toolbar").querySelectorAll("[data-mode-button]")];
    expect(views.map((view) => view.getAttribute("aria-label"))).toEqual([
      "List",
      "Table",
      "Board",
      "Cards",
      "List with detail",
      "Calendar",
    ]);
    // The one chosen is drawn bold, which is its state and not its picture.
    const buttons = [...present(bar(), "toolbar").querySelectorAll("button")];
    const drawn = buttons.map((each) => each.querySelector("svg > path")?.getAttribute("d"));
    expect(drawn).not.toContain(undefined);
    expect(new Set(drawn).size).toBe(buttons.length);
  });
});
