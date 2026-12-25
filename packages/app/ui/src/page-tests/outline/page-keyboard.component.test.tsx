/**
 * The page's keyboard while no row has it (DESIGN-UI.md → The outline holds
 * the keyboard): the column takes the focus nothing else has, finds a row by
 * the arrows, and writes one from what is typed. Driven through the keys.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { present } from "@kb/model";
import { outlineInstanceKey, syncUiPlugins } from "@kb/ui-sdk";
import { installDomGlobals } from "@kb/ui-test-kit";
import { OutlineColumn, outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { mutations } from "@/actions/mutations";
import { fixtureGraph } from "@/api/fixture-graph";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";

beforeAll(() => syncPagePlugins([outlineUiPlugin]));
afterAll(() => syncUiPlugins([]));

const PAGE = "n.root-a";
const store = () => useOutlineStore.getState();
const keyOf = (id: string) => outlineInstanceKey(id, outlineNodes());
const rowsOf = (id: string) => outlineNodes().get(id)?.children ?? [];
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));

async function press(key: string, mods: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    present(document.activeElement, "the focus").dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods }),
    );
  });
  await settle();
}

describe("the page's keyboard", () => {
  let dom: Window;
  let restore: (() => void) | undefined;
  let container: HTMLElement;
  let root: Root;
  const column = () =>
    present(container.querySelector<HTMLElement>("[data-page-keyboard]"), "the column");
  const title = () => present(container.querySelector("[data-zoom-title]"), "the title");

  beforeAll(() => {
    const fresh = installDomGlobals();
    dom = fresh.window;
    restore = fresh.restore;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterAll(() => restore?.());

  const open = async (): Promise<void> => {
    root = createRoot(container);
    await act(async () => root.render(<OutlineColumn />));
    await settle();
  };
  beforeEach(() => {
    resetOutlineStore();
    useUiStore.setState({ toasts: [] });
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, 1, "fixtures");
    useGraphStore.getState().zoomTo(PAGE);
    container = dom.document.createElement("div") as unknown as HTMLElement;
    dom.document.body.appendChild(container as unknown as never);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is taken by a page just opened, and by no Tab", async () => {
    await open();
    expect(document.activeElement).toBe(column());
    expect(column().tabIndex).toBe(-1);
  });

  it("is never taken from something a person is using", async () => {
    const search = document.createElement("input");
    document.body.append(search);
    search.focus();
    await open();
    expect(document.activeElement).toBe(search);
    search.remove();
  });

  it("writes a new last row from what is typed, and Enter goes on from it", async () => {
    await open();
    const before = rowsOf(PAGE);
    // Typed faster than the row is made: nothing is lost.
    await act(async () => {
      for (const key of "ab") {
        column().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      }
    });
    await settle();
    expect(rowsOf(PAGE)).toHaveLength(before.length + 1);
    const made = rowsOf(PAGE).at(-1);
    expect(store().activeNodeId).toBe(made);
    expect(document.activeElement?.textContent).toBe("ab");
    await press("Enter");
    expect(rowsOf(PAGE)).toHaveLength(before.length + 2);
    expect(store().activeNodeId).toBe(rowsOf(PAGE).at(-1));
  });

  it("makes an empty row on Enter, which goes when it is left empty", async () => {
    await open();
    const before = rowsOf(PAGE);
    await press("Enter");
    expect(rowsOf(PAGE)).toHaveLength(before.length + 1);
    await press("Escape");
    await press("Escape");
    await settle();
    expect(rowsOf(PAGE)).toEqual(before);
    expect(document.activeElement).toBe(column());
  });

  it("comes back after Escape, and the arrows find the row that was left, else the ends", async () => {
    await open();
    await press("ArrowDown");
    const drawn = store()
      .getVisibleInstances()
      .map((row) => row.nodeId);
    expect(store().selectedNodeId).toBe(drawn[0]);
    await press("ArrowDown");
    expect(store().selectedNodeId).toBe(drawn[1]);
    await press("Escape");
    expect(store().selectedNodeId).toBeNull();
    expect(document.activeElement).toBe(column());
    await press("ArrowDown");
    expect(store().selectedNodeId).toBe(drawn[1]);
    await press("Escape");
    await press("ArrowUp");
    expect(store().selectedNodeId).toBe(drawn.at(-1));
  });

  it("goes between the title and the first row by the arrows", async () => {
    await open();
    await press("ArrowDown");
    const first = store().selectedNodeId;
    await press("ArrowUp");
    expect(store().selectedNodeId).toBe(PAGE);
    expect(document.activeElement).toBe(title());
    await press("ArrowDown");
    expect(store().selectedNodeId).toBe(first);
  });

  it("is the title's own while it is edited, and Escape gives it back to the title", async () => {
    await open();
    await press("ArrowDown");
    await press("ArrowUp");
    await press("Enter");
    expect(store().activeNodeId).toBe(PAGE);
    await press("Escape");
    expect(store().activeNodeId).toBeNull();
    expect(document.activeElement).toBe(title());
  });

  it("is the page's when Escape leaves the title", async () => {
    await open();
    await press("ArrowDown");
    await press("ArrowUp");
    expect(document.activeElement).toBe(title());
    await press("Escape");
    expect(store().selectedNodeId).toBeNull();
    expect(document.activeElement).toBe(column());
  });

  it("follows a crumb to the page it opens, and its key to the page above", async () => {
    await open();
    useGraphStore.getState().zoomTo("n.child-a1");
    await settle();
    const crumb = present(
      [...container.querySelectorAll<HTMLElement>(".breadcrumbs button")].find(
        (button) => button.textContent === outlineNodes().get(PAGE)?.text,
      ),
      "the crumb of the page above",
    );
    crumb.focus();
    await act(async () => crumb.click());
    await settle();
    expect(useGraphStore.getState().rootNodeId).toBe(PAGE);
    expect(document.activeElement).toBe(column());
    await press(",", { ctrlKey: true });
    expect(useGraphStore.getState().rootNodeId).not.toBe(PAGE);
    expect(document.activeElement).toBe(column());
  });

  it("goes to the title from the first row being edited, at its start", async () => {
    await open();
    const first = present(rowsOf(PAGE)[0], "the first row");
    await act(async () => store().activateNode(first, 0, keyOf(first)));
    await settle();
    await press("ArrowUp");
    expect(store()).toMatchObject({ activeNodeId: null, selectedNodeId: PAGE });
    expect(document.activeElement).toBe(title());
  });

  it("goes back to the row, or to the text edited in it, when what was pressed goes away", async () => {
    await open();
    const first = present(rowsOf(PAGE)[0], "the first row");
    /** A control of another row, pressed, that the press takes away. */
    const pressAway = async () => {
      const control = document.createElement("button");
      present(container.querySelector("[data-node-row]:last-child"), "a row").append(control);
      control.focus();
      control.remove();
      await settle();
    };
    await act(async () => store().selectNode(first, keyOf(first)));
    await pressAway();
    expect(document.activeElement?.getAttribute("data-instance-key")).toBe(keyOf(first));
    await act(async () => store().activateNode(first, 3, keyOf(first)));
    await settle();
    const text = document.activeElement;
    expect(text?.getAttribute("contenteditable")).toBe("true");
    await pressAway();
    expect(document.activeElement).toBe(text);
    expect(store().activeNodeId).toBe(first);
    await act(async () => store().selectNode(null));
    await pressAway();
    expect(document.activeElement).toBe(column());
  });

  it("stays with the text edited when a bullet is pressed", async () => {
    await open();
    const [first, second] = rowsOf(PAGE).map((id) => present(id, "a row"));
    await act(async () => store().activateNode(present(first, "first"), 0));
    await settle();
    const text = document.activeElement;
    const bullet = present(
      container.querySelector<HTMLElement>(`[data-node-id="${second}"] .bullet-container`),
      "the second row's bullet",
    );
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    await act(async () => void bullet.dispatchEvent(down));
    // The browser gives the bullet the focus unless the press is taken.
    expect(down.defaultPrevented).toBe(true);
    await act(async () => bullet.click());
    await settle();
    expect(document.activeElement).toBe(text);
    expect(store().activeNodeId).toBe(first);
  });

  it("is the page's again when a row moves off it", async () => {
    await open();
    const [first, second] = rowsOf(PAGE);
    await press("ArrowDown");
    expect(store().selectedNodeId).toBe(first);
    await act(async () => mutations.outdentNodes([present(first, "the first row")]));
    await settle();
    expect(rowsOf(PAGE)[0]).toBe(second);
    expect(store().selectedNodeId).toBeNull();
    expect(document.activeElement).toBe(column());
    await press("ArrowDown");
    expect(store().selectedNodeId).toBe(second);
  });

  it("is the page's again when the last row is deleted", async () => {
    await open();
    await press("ArrowDown");
    for (const id of rowsOf(PAGE)) await act(async () => void (await mutations.deleteNode(id)));
    await settle();
    expect(rowsOf(PAGE)).toEqual([]);
    expect(document.activeElement).toBe(column());
    await press("x");
    expect(document.activeElement?.textContent).toBe("x");
  });
});
