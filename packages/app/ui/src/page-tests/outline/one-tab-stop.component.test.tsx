/**
 * A page's rows are one Tab stop (DESIGN-UI.md → Outline editor, "One Tab
 * stop"): the row the keyboard was last on, else the first, then what that
 * row draws, then the rest of the page. And what the rows say they are.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { present } from "@kb/model";
import { outlineInstanceKey, syncUiPlugins } from "@kb/ui-sdk";
import { installDomGlobals } from "@kb/ui-test-kit";
import { OutlineColumn, outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { fixtureGraph } from "@/api/fixture-graph";
import { useGraphStore } from "@/stores/graph.store";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";

beforeAll(() => syncPagePlugins([outlineUiPlugin]));
afterAll(() => syncUiPlugins([]));

const store = () => useOutlineStore.getState();
const keyOf = (id: string) => outlineInstanceKey(id, outlineNodes());
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));

/** Whether Tab stops at `el`: what the browser makes focusable, less what is taken out of the order. */
function isStop(el: Element): boolean {
  const tab = el.getAttribute("tabindex");
  if (tab !== null) return Number(tab) >= 0;
  return el.matches("button, input, select, textarea, a[href], [contenteditable='true']");
}

describe("the Tab order of a page's rows", () => {
  let dom: Window;
  let restore: (() => void) | undefined;
  let container: HTMLElement;
  let root: Root;
  const tree = () => present(container.querySelector<HTMLElement>('[role="tree"]'), "the tree");
  /** What Tab reaches first, before the rows: it hands the focus to one of them. */
  const stop = () => present(container.querySelector<HTMLElement>("[data-row-stop]"), "the stop");
  const rowOf = (id: string) =>
    present(
      container.querySelector<HTMLElement>(
        `[data-node-row][data-instance-key="${CSS.escape(keyOf(id))}"]`,
      ),
      id,
    );
  /** The node whose row draws each of the tree's stops, once each, in order. */
  const stoppedRows = () => {
    const stops = [...tree().querySelectorAll("*")].filter(isStop);
    return new Set(
      stops.map((el) => el.closest("[data-node-block]")?.getAttribute("data-node-id")),
    );
  };

  beforeAll(() => {
    const fresh = installDomGlobals();
    dom = fresh.window;
    restore = fresh.restore;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterAll(() => restore?.());

  beforeEach(async () => {
    resetOutlineStore();
    useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, 1, "fixtures");
    await store().expandAllInScope();
    store().selectNode(null);
    container = dom.document.createElement("div") as unknown as HTMLElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
    await act(async () => root.render(<OutlineColumn />));
    await settle();
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("is one stop before the rows, which lands on the first row", async () => {
    // The rows draw controls: chips, fields, their buttons.
    expect(tree().querySelectorAll("button").length).toBeGreaterThan(5);
    expect(isStop(stop())).toBe(true);
    expect(stoppedRows().size).toBe(0);
    await act(async () => stop().focus());
    const first = present(store().getVisibleInstances()[0], "the first row").nodeId;
    expect(document.activeElement).toBe(rowOf(first));
    // Handed on: Shift+Tab from the row goes back past it.
    expect(isStop(stop())).toBe(false);
    expect([...stoppedRows()]).toEqual([first]);
  });

  it("is not the space between the rows: a press there moves the keyboard to no row", () => {
    // What a press focuses is the nearest thing around it that takes the focus.
    expect(tree().closest("[tabindex]")).toBe(container.querySelector("[data-page-keyboard]"));
  });

  it("is the row last selected, with what it draws", async () => {
    await act(async () => store().selectNode("n.root-b", keyOf("n.root-b")));
    expect([...stoppedRows()]).toEqual(["n.root-b"]);
    await act(async () => store().selectNode(null));
    expect([...stoppedRows()]).toEqual(["n.root-b"]);
    await act(async () => stop().focus());
    expect(document.activeElement).toBe(rowOf("n.root-b"));
  });

  it("leaves out what another row's text links to", async () => {
    const wire = present(
      useGraphStore.getState().wireNodes.find((node) => node.id === "n.root-c"),
      "n.root-c",
    );
    const text = "see [[n.root-a|the plan]] and [the web](https://example.com)";
    await act(async () => useGraphStore.getState().applyTx([{ ...wire, text }], [], { rev: 2 }));
    expect(rowOf("n.root-c").querySelectorAll("a[href]")).toHaveLength(2);
    await act(async () => store().selectNode("n.root-b", keyOf("n.root-b")));
    expect([...stoppedRows()]).toEqual(["n.root-b"]);
    await act(async () => store().selectNode("n.root-c", keyOf("n.root-c")));
    expect([...stoppedRows()]).toEqual(["n.root-c"]);
  });

  it("is the row whose control was pressed", async () => {
    const block = present(rowOf("n.root-a").closest("[data-node-block]"), "the row's block");
    const button = present(block.querySelector("button"), "a control of the row");
    await act(async () => button.focus());
    expect([...stoppedRows()]).toEqual(["n.root-a"]);
  });

  it("takes the first key on a row Tab arrived at as a selected row's", async () => {
    await act(async () => stop().focus());
    // Tab goes on past it: no row is selected, for Tab to indent.
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    await act(async () => void document.activeElement?.dispatchEvent(tab));
    expect(tab.defaultPrevented).toBe(false);
    expect(store().selectedNodeId).toBeNull();
    const [first, second] = store().getVisibleInstances();
    const down = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    await act(async () => void document.activeElement?.dispatchEvent(down));
    expect(first?.nodeId).not.toBe(second?.nodeId);
    expect(store().selectedInstanceKey).toBe(second?.instanceKey);
  });

  it("names the tree after its page, and each row by its level and whether it is open", async () => {
    expect(tree().getAttribute("aria-label")).toBe("Home");
    const parent = rowOf("n.root-a");
    expect(parent.getAttribute("aria-level")).toBe("1");
    expect(parent.getAttribute("aria-expanded")).toBe("true");
    expect(rowOf("n.child-a1").getAttribute("aria-level")).toBe("2");
    await act(async () => store().toggleCollapse(keyOf("n.root-a")));
    expect(rowOf("n.root-a").getAttribute("aria-expanded")).toBe("false");
    await act(async () => useGraphStore.getState().zoomTo("n.root-a"));
    await settle();
    expect(tree().getAttribute("aria-label")).toBe(outlineNodes().get("n.root-a")?.text);
  });
});
