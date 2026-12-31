/**
 * Field values are in the outline's keyboard path: a row's values sit
 * between its text and the next row, and the arrows pass through them in the
 * order they are drawn, a caret as a caret and a selection as a selection, whether the row is an outline row, a table row or a
 * card. Driven through a real `NodeBlock` and the store.
 */
import { framedAs, type FrameViewName, viewOptionNodes } from "@/fixtures/view-fields";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { present, SYSTEM_IDS } from "@kb/model";
import type { WireNode } from "@kb/contracts";
import { installDomGlobals, type InstalledDom } from "@kb/ui-test-kit";
import { resetOutlineStore, rowKey } from "@/test-support/outline-store";
import { outlineInstanceKey, setCaretSerializedOffset, syncUiPlugins } from "@kb/ui-sdk";
import { useGraphStore } from "@/stores/graph.store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { NodeBlock, outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { collectionsUiPlugin } from "@kb/collections-ui";

// The outline runs as the app boots it: its frame views provided, and the
// store's row walk wired to them.
beforeAll(() => syncPagePlugins([outlineUiPlugin, collectionsUiPlugin]));
afterAll(() => syncUiPlugins([]));

const ISO = "2026-09-28T00:00:00.000Z";
const wire = (partial: Pick<WireNode, "id" | "text"> & Partial<WireNode>): WireNode => ({
  props: {},
  children: [],
  createdAt: ISO,
  updatedAt: ISO,
  ...partial,
});

const GRAPH: WireNode[] = [
  ...viewOptionNodes,
  wire({ id: "n.p", text: "Parent", children: ["n.a", "n.b"] }),
  wire({
    id: "n.a",
    text: "Alpha",
    props: {
      "f.note": [
        { t: "str", v: "one" },
        { t: "str", v: "two" },
      ],
    },
  }),
  wire({ id: "n.b", text: "Beta" }),
  wire({
    id: "f.note",
    text: "note",
    props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] },
  }),
];

const keyOf = (id: string) => outlineInstanceKey(id, outlineNodes());

async function settle(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/** `GRAPH` with the parent's rows laid out as `view`, the note field shown on each. */
function framed(view: FrameViewName): WireNode[] {
  const parent = present(
    GRAPH.find((n) => n.id === "n.p"),
    "n.p",
  );
  const display = { [SYSTEM_IDS.viewDisplayField]: [{ t: "ref" as const, v: "f.note" }] };
  return [...GRAPH.filter((n) => n !== parent), ...framedAs(parent, view, display)];
}

describe.each([
  ["the outline", GRAPH],
  ["a table", framed("table")],
  ["cards", framed("cards")],
] as const)("field values in the keyboard path of %s", (_, graph) => {
  let dom: InstalledDom;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    dom = installDomGlobals();
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    dom.restore();
  });

  beforeEach(async () => {
    resetOutlineStore();
    useGraphStore.getState().hydrateFromWire(graph, 1, "fixtures");
    useOutlineStore.getState().toggleCollapse(rowKey("n.a"));
    container = dom.window.document.createElement("div") as unknown as HTMLDivElement;
    dom.window.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
    await act(async () => {
      root.render(<NodeBlock nodeId="n.p" depth={0} />);
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const focused = () => dom.window.document.activeElement as unknown as HTMLElement | null;
  /** The rows' values, in drawn order (not the parent's own, which a framed parent shows). */
  const slots = () => [
    ...container.querySelectorAll<HTMLElement>(
      ["n.a", "n.b"].map((id) => `[data-fields-for="${id}"] [data-value-slot="text"]`).join(", "),
    ),
  ];

  async function press(target: Element, key: string, init: { shiftKey?: boolean } = {}) {
    await act(async () => {
      target.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
          ...init,
        }) as unknown as Event,
      );
    });
    await settle();
  }

  async function editRow(id: string, at: number) {
    await act(async () => {
      useOutlineStore.getState().activateNode(id, at, keyOf(id));
    });
    await settle();
    const editor = present(
      container.querySelector<HTMLElement>(
        `[data-instance-key="${keyOf(id)}"] .node-row [contenteditable="true"]`,
      ),
      `${id}'s editor`,
    );
    setCaretSerializedOffset(editor, at);
    return editor;
  }

  const isEditing = (slot: HTMLElement | undefined) =>
    slot?.contains(focused()) === true && focused()?.getAttribute("contenteditable") === "true";
  const caretIn = () => slots().findIndex(isEditing);
  /** The row selected, its values reached as the selection reaches them. */
  async function selectRow(id: string) {
    await act(async () => useOutlineStore.getState().selectNode(id, keyOf(id)));
    await settle();
  }
  /** The keyboard on a value of Alpha, at rest. */
  async function enter(value: 0 | 1) {
    // Its parent opens for the edit, so its values are drawn.
    await editRow("n.a", 5);
    await act(async () => present(slots()[value], "a value").focus());
  }

  it("↓ takes a caret from a row's text through its values to the next row, and ↑ back", async () => {
    await press(await editRow("n.a", 5), "ArrowDown");
    expect(caretIn()).toBe(0);
    await press(present(focused(), "first value"), "ArrowDown");
    expect(caretIn()).toBe(1);
    await press(present(focused(), "second value"), "ArrowDown");
    expect(useOutlineStore.getState().activeNodeId).toBe("n.b");
    await press(present(focused(), "Beta"), "ArrowUp");
    expect(caretIn()).toBe(1);
    await press(present(focused(), "second value"), "ArrowUp");
    await press(present(focused(), "first value"), "ArrowUp");
    expect(useOutlineStore.getState().activeNodeId).toBe("n.a");
  });

  it("the arrows from a value at rest go on through the values and select the row after or its own", async () => {
    await selectRow("n.a");
    await enter(0);
    expect(focused()).toBe(slots()[0]);
    await press(present(focused(), "first value"), "ArrowDown");
    expect(focused()).toBe(slots()[1]);
    await press(present(focused(), "second value"), "ArrowDown");
    expect(useOutlineStore.getState()).toMatchObject({ selectedNodeId: "n.b", activeNodeId: null });
    await enter(1);
    await press(present(focused(), "second value"), "Tab", { shiftKey: true });
    expect(focused()).toBe(slots()[0]);
    await press(present(focused(), "first value"), "ArrowUp");
    expect(useOutlineStore.getState()).toMatchObject({ selectedNodeId: "n.a", activeNodeId: null });
  });

  it("Escape on a value hands the keyboard back to its row, selected", async () => {
    await enter(0);
    await press(present(focused(), "value"), "Escape");
    const s = useOutlineStore.getState();
    expect(s.selectedNodeId).toBe("n.a");
    expect(s.activeNodeId).toBeNull();
  });

  it("Backspace on a value at rest takes it out and lands on its neighbour", async () => {
    await enter(0);
    await press(present(focused(), "first value"), "Backspace");
    expect(outlineNodes().get("n.a")?.props["f.note"]).toEqual([{ t: "str", v: "two" }]);
    expect(focused()?.textContent).toBe("two");
  });

  it("a key typed on a value at rest opens it, replacing the value", async () => {
    await enter(0);
    await press(present(focused(), "first value"), "z");
    const editor = present(
      container.querySelector<HTMLElement>('[data-value-slot="text"] [contenteditable="true"]'),
      "open editor",
    );
    expect(editor.textContent).toBe("z");
  });
});
