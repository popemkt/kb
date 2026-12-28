/**
 * Trash on the page (DESIGN-UI.md → Trash): `sys.trash` in the table that is
 * its default view, each row with what can be done with it, and the bar a
 * pane has over it and over a page that is in it. Drawn as a pane draws them.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledSeed } from "@kb/bundled";
import { collectionsUiPlugin } from "@kb/collections-ui";
import type { WireNode } from "@kb/contracts";
import {
  extensionNodeId,
  LOCK_KEEPS_OPTION_IDS,
  lockNodeId,
  present,
  type PropValue,
  SYSTEM_IDS,
} from "@kb/model";
import { useOutlineStore } from "@kb/outline-ui";
import { browserHost, syncUiPlugins } from "@kb/ui-sdk";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { nodePath } from "@kb/views";
import { mutations } from "@/actions/mutations";
import { PaneFrame } from "@/components/layout/pane-frame";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { inTrash } from "@/test-support/trash-graph";
import { until } from "@/test-support/until";
import { CORE_UI_PLUGINS } from "@/ui-plugins";

const AT = "2026-12-27T00:00:00.000Z";
const TRASH = nodePath(SYSTEM_IDS.trash);
const wire = (id: string, text: string, order: string, children: string[] = []): WireNode => ({
  id,
  text,
  order,
  props: {},
  children,
  createdAt: AT,
  updatedAt: AT,
});

const nameOf = (each: Element) => each.getAttribute("aria-label") ?? each.textContent;
const asked = () => useUiStore.getState().purgeAsked;

const ref = (v: string): PropValue[] => [{ t: "ref", v }];
/** What the menu of row `id` lists last: what takes it away or puts it back. */
const offered = (id: string) =>
  browserHost()
    .nodeCommands({ nodeId: id, frameId: null, nodeIds: [id] }, { close() {}, openStep() {} })
    .filter(({ removes }) => removes)
    .map(({ label }) => label);

describe("Trash on the page", () => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = installDomGlobals();
    const g = globalThis as Record<string, unknown>;
    g.IS_REACT_ACT_ENVIRONMENT = true;
    g.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    syncPagePlugins([...CORE_UI_PLUGINS, outlineUiPlugin, collectionsUiPlugin]);
  });
  afterAll(async () => {
    await act(async () => syncUiPlugins([]));
    dom.restore();
  });
  beforeEach(async () => {
    resetOutlineStore();
    useUiStore.setState({ purgeAsked: null, toasts: [] });
    const keeps: PropValue = { t: "bool", v: true };
    const nodes = bundledSeed(AT).map((node) =>
      node.id === extensionNodeId("core")
        ? { ...node, props: { ...node.props, [SYSTEM_IDS.trashEnabledField]: [keeps] } }
        : node,
    );
    useGraphStore
      .getState()
      .hydrateFromWire(
        [
          ...nodes,
          wire("n.garden", "Garden plan", "x1", ["n.beds"]),
          wire("n.beds", "Beds", "a1", ["n.south"]),
          wire("n.south", "By the south wall", "a1"),
          wire("n.memo", "Memo", "x2"),
          wire("n.talk", "Talk to [[n.beds]]", "x3"),
        ],
        1,
        "fixtures",
      );
    await mutations.deleteNode("n.memo");
    await mutations.deleteNode("n.beds");
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  const draw = async (path: string, ready: () => boolean) => {
    act(() => root.render(<PaneFrame path={path} />));
    await until(ready);
  };
  const button = (name: string, within: ParentNode = container) =>
    present(
      [...within.querySelectorAll("button")].find((each) => nameOf(each) === name),
      name,
    );
  const press = (name: string, within?: ParentNode) =>
    act(async () => button(name, within).click());
  const row = (id: string) => container.querySelector(`tr[data-node-id="${id}"]`);
  const drawnRow = (id: string) => present(row(id), id);
  const offers = (name: string) =>
    [...container.querySelectorAll("button")].some((each) => nameOf(each) === name);

  const heads = () => [...container.querySelectorAll("th")].map((each) => each.textContent);
  const COLUMNS = ["Name", "was under", "in Trash since", "referred to by"];
  /** What the open menu lists, by name. */
  const listed = () =>
    [...document.querySelectorAll('[role="option"]')].map((each) => nameOf(each));
  const pick = (name: string) =>
    act(async () =>
      present(
        [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
          (each) => nameOf(each) === name,
        ),
        name,
      ).click(),
    );

  it("is a table of what is in it, by itself, with where it was and who refers to it", async () => {
    await draw(TRASH, () => row("n.beds") !== null);
    expect(heads()).toEqual(COLUMNS);
    expect(row("n.south")).toBeNull();
    const cells = [...drawnRow("n.beds").querySelectorAll("td")].map((each) => each.textContent);
    expect(cells[1]).toContain("Garden plan");
    expect(cells[3]).toContain("Talk to Beds");
    // What is in it was put there.
    expect(container.querySelector("[data-add-row]")).toBeNull();
  });

  it("looks for who refers to the rows it draws, once, and not to one it does not", async () => {
    await mutations.addChildNode("n.garden", "Late", "n.late");
    await mutations.deleteNode("n.late");
    await mutations.setFrameSetting(SYSTEM_IDS.trash, "pagesize", 2);
    const look = vi.spyOn(present(useGraphStore.getState().index, "the index"), "referrersOf");
    await draw(TRASH, () => row("n.late") !== null);
    const drawn = [...container.querySelectorAll("tr[data-node-id]")].map((each) =>
      each.getAttribute("data-node-id"),
    );
    expect(drawn).toEqual(["n.late", "n.beds"]);
    expect(look.mock.calls.map(([ids]) => [...ids])).toEqual([["n.late", "n.beds", "n.south"]]);
  });

  it("offers its own columns where columns are chosen, and gives them back", async () => {
    useUiStore.getState().showViewToolbar(SYSTEM_IDS.trash, true);
    await draw(TRASH, () => row("n.beds") !== null && offers("Fields"));
    await press("Sort");
    expect(listed()).toEqual(expect.arrayContaining(["was under", "in Trash since"]));
    // Who refers to a row is not the row's to be sorted by.
    expect(listed()).not.toContain("referred to by");
    await press("Sort");
    await press("Fields");
    expect(listed().slice(0, 3)).toEqual(COLUMNS.slice(1));
    expect(listed()).not.toContain("Default");
    await pick("was under");
    await until(() => heads().length === 3);
    expect(heads()).toEqual(["Name", "in Trash since", "referred to by"]);
    // Taken away, it is there to be put back, by itself or with all that Trash shows by itself.
    expect(listed().slice(0, 4)).toEqual(["Default", ...COLUMNS.slice(1)]);
    await pick("Default");
    await until(() => heads().length === 4);
    expect(heads()).toEqual(COLUMNS);
    expect(listed()).not.toContain("Default");
  });

  it("is sorted as any table, and keeps its columns", async () => {
    await draw(TRASH, () => row("n.beds") !== null);
    await act(async () => mutations.toggleViewSort(SYSTEM_IDS.trash, SYSTEM_IDS.trashFromField));
    const own = useGraphStore.getState().wireNodes.find(({ id }) => id === SYSTEM_IDS.trash);
    expect(own?.props[SYSTEM_IDS.viewsField]).toHaveLength(1);
    expect(heads()).toEqual(["Name", "was under▲", "in Trash since", "referred to by"]);
  });

  it("is a list with its table's family off, or with a view of its own that is gone", async () => {
    await act(async () => {
      useGraphStore.getState().hydrateFromWire(
        useGraphStore
          .getState()
          .wireNodes.map((node) =>
            node.id === SYSTEM_IDS.trash
              ? { ...node, props: { [SYSTEM_IDS.viewsField]: [{ t: "ref", v: "v.gone" }] } }
              : node,
          ),
        2,
        "fixtures",
      );
    });
    await draw(TRASH, () => row("n.beds") !== null);
    expect(heads()).toEqual(COLUMNS);
    await act(async () => syncPagePlugins([...CORE_UI_PLUGINS, outlineUiPlugin]));
    try {
      await until(() => container.querySelector("table") === null);
      const rows = [...container.querySelectorAll('[data-node-row="true"]')];
      expect(rows.map((each) => each.getAttribute("data-node-id"))).toEqual(["n.beds", "n.memo"]);
      expect(offers("Empty Trash")).toBe(true);
    } finally {
      await act(async () =>
        syncPagePlugins([...CORE_UI_PLUGINS, outlineUiPlugin, collectionsUiPlugin]),
      );
    }
  });

  it("restores a row, and goes on from it to the one beside it", async () => {
    await draw(TRASH, () => row("n.beds") !== null && offers("Restore"));
    expect(inTrash()).toEqual(["n.beds", "n.memo"]);
    await press("Restore", drawnRow("n.beds"));
    await until(() => row("n.beds") === null);
    expect(inTrash()).toEqual(["n.memo"]);
    expect(useOutlineStore.getState().selectedNodeId).toBe("n.memo");
    expect(useUiStore.getState().toasts).toMatchObject([{ text: "Restored to Garden plan" }]);
  });

  it("offers neither for a row a lock keeps, on the row, in its menu or over its page", async () => {
    const { wireNodes, refreshFromWire } = useGraphStore.getState();
    const [holder, lock] = [extensionNodeId("kitty"), lockNodeId("kitty", "kept")];
    const kept: WireNode = {
      ...wire(lock, "kept", "x"),
      props: {
        [SYSTEM_IDS.typeField]: ref(SYSTEM_IDS.lockTag),
        [SYSTEM_IDS.lockHolderField]: ref(holder),
        [SYSTEM_IDS.lockKeepsField]: ref(LOCK_KEEPS_OPTION_IDS.node),
      },
    };
    const locked = wireNodes.map((node) =>
      node.id === "n.memo"
        ? { ...node, props: { ...node.props, [SYSTEM_IDS.locksField]: ref(lock) } }
        : node,
    );
    refreshFromWire([...locked, wire(holder, "Kitty", "x"), kept], 2);
    const both = ["Restore", "Delete for good"];
    expect([offered("n.beds"), offered("n.memo")]).toEqual([both, []]);
    await draw(TRASH, () => offers("Restore"));
    const named = (id: string) =>
      [...drawnRow(id).querySelectorAll("button")]
        .map(nameOf)
        .filter((name) => both.includes(name));
    expect([named("n.beds"), named("n.memo")]).toEqual([both, []]);
    await draw(nodePath("n.memo"), () => container.textContent.includes("In Trash"));
    expect(both.some(offers)).toBe(false);
  });

  it("asks before a row is deleted for good, and before all of it is", async () => {
    await draw(TRASH, () => offers("Restore") && offers("Empty Trash"));
    await press("Delete for good", drawnRow("n.memo"));
    expect(asked()).toEqual(["n.memo"]);
    await press("Empty Trash");
    expect(asked()).toEqual(["n.beds", "n.memo"]);
    expect(inTrash()).toEqual(["n.beds", "n.memo"]);
  });

  it("has nothing to empty once nothing is in it", async () => {
    await act(async () => {
      await mutations.undo();
      await mutations.undo();
    });
    await draw(TRASH, () => container.querySelector("table") !== null);
    expect(offers("Empty Trash")).toBe(false);
  });

  it("says over a node's own page that it is there, until it is restored", async () => {
    await draw(nodePath("n.beds"), () => offers("Restore"));
    const bar = present(button("Restore").parentElement?.parentElement, "the bar");
    expect(bar.textContent).toBe("In TrashRestoreDelete for good");
    await press("Delete for good");
    expect(asked()).toEqual(["n.beds"]);
    await press("Restore");
    await until(() => !offers("Restore"));
    expect(inTrash()).toEqual(["n.memo"]);
    expect(container.textContent).toContain("By the south wall");
  });

  it("names what a node went to Trash with, which is what a restore takes out", async () => {
    await draw(nodePath("n.south"), () => offers("Restore Beds"));
    const bar = present(button("Restore Beds").parentElement?.parentElement, "the bar");
    expect(bar.textContent).toBe("In TrashwithBedsRestore Beds");
    expect(button("Restore Beds").title).toBe("Restore Beds");
    await press("Restore Beds");
    expect(inTrash()).toEqual(["n.memo"]);
  });

  it("draws neither anywhere else", async () => {
    await draw(nodePath("n.garden"), () => container.textContent.includes("Garden plan"));
    expect(offers("Restore") || offers("Empty Trash") || offers("Delete for good")).toBe(false);
  });
});
