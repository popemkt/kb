/**
 * The page's keyboard while no row has it (DESIGN-UI.md → The outline holds
 * the keyboard): the column takes the focus nothing else has, finds a row by
 * the arrows, and writes one from what is typed. Driven through the keys.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WireNode } from "@kb/contracts";
import { present, SYSTEM_IDS } from "@kb/model";
import {
  asInstance,
  getCaretSerializedOffset,
  outlineHostOfPane,
  outlineInstanceKey,
  PaneContext,
  projectedRowKey,
  syncUiPlugins,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { installDomGlobals } from "@kb/ui-test-kit";
import {
  OutlineColumn,
  outlineNodes,
  releaseOutlineKeyboard,
  useOutlineStore,
} from "@kb/outline-ui";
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

/** What the toasts say, and the words each holds. */
const said = () => useUiStore.getState().toasts.map(({ text, action }) => [text, action?.holds]);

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
    expect(store().activeNodeId).toBe(rowsOf(PAGE).at(-1));
    await press("Escape");
    expect(rowsOf(PAGE)).toEqual(before);
    await press("Escape");
    expect(document.activeElement).toBe(column());
  });

  it("goes on below the row it was last on, by Enter and by typing", async () => {
    await open();
    const [first] = rowsOf(PAGE);
    const letGoOf = async (id: string) => {
      await act(async () => store().selectNode(id));
      await press("Escape");
      expect(store().selectedNodeId).toBeNull();
    };
    await letGoOf(present(first, "a first row"));
    await press("Enter");
    const made = present(store().activeNodeId, "the new row");
    expect(rowsOf(PAGE).slice(0, 2)).toEqual([first, made]);
    await press("Escape");
    await letGoOf(present(first, "a first row"));
    await press("a");
    expect(rowsOf(PAGE).slice(0, 2)).toEqual([first, store().activeNodeId]);
    expect(document.activeElement?.textContent).toBe("a");
  });

  describe("last on a query's result, whose node is on another page", () => {
    const query = "n.found";
    const found = `[:find ?id :where [?n :node/id ?id] [?n :node/id "n.root-b"]]`;
    const pasted = async (text: string): Promise<void> => {
      const event = new dom.Event("paste", { bubbles: true, cancelable: true });
      const getData = (format: string) => (format === "text/plain" ? text : "");
      Object.defineProperty(event, "clipboardData", {
        value: { files: [], types: ["text/plain"], getData },
      });
      await act(async () => void column().dispatchEvent(event as unknown as Event));
      await settle();
    };

    it.each<[string, () => Promise<void>, string]>([
      ["typing", () => press("a"), "a"],
      ["Enter", () => press("Enter"), ""],
      ["a paste", () => pasted("said"), "said"],
    ])("%s goes on at the end of the page the person is on", async (_how, write, text) => {
      const props = { [SYSTEM_IDS.queryField]: [{ t: "str" as const, v: found }] };
      const wires = fixtureGraph.nodes.map((node) =>
        node.id === PAGE ? { ...node, children: [...node.children, query] } : node,
      );
      const like = present(fixtureGraph.nodes[0], "a node");
      const added = { ...like, id: query, text: "Found", props, children: [] };
      useGraphStore.getState().hydrateFromWire([...wires, added], 1, "fixtures");
      useGraphStore.getState().zoomTo(PAGE);
      await open();
      await act(async () => store().toggleCollapse(keyOf(query)));
      const key = projectedRowKey(query, "n.root-b");
      await vi.waitFor(() => expect(store().getVisibleInstances().at(-1)?.instanceKey).toBe(key));
      const others = rowsOf(WORKSPACE_ROOT_ID);
      const rows = rowsOf(PAGE);
      await act(async () => store().selectNode("n.root-b", key));
      await press("Escape");
      expect(document.activeElement).toBe(column());
      await write();
      // The node that was found is on another page, which stays as it was.
      expect(rowsOf(WORKSPACE_ROOT_ID)).toEqual(others);
      expect(rowsOf(PAGE)).toEqual([...rows, store().activeNodeId]);
      expect(document.activeElement?.textContent).toBe(text);
    });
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

  it("takes the caret from the first row up through the page's values into its title", async () => {
    await open();
    const first = present(rowsOf(PAGE)[0], "the first row");
    await act(async () => store().activateNode(first, 0, keyOf(first)));
    await settle();
    await press("ArrowUp");
    const editor = document.activeElement;
    expect(editor?.getAttribute("contenteditable")).toBe("true");
    expect(editor?.closest("[data-fields-for]")?.getAttribute("data-fields-for")).toBe(PAGE);
    await press("ArrowUp");
    expect(store().activeNodeId).toBe(PAGE);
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

  it("goes back to the row, its caret where it was, after a press on nothing beside the page", async () => {
    await open();
    const first = present(rowsOf(PAGE)[0], "the first row");
    const beside = document.createElement("p");
    beside.textContent = "beside the page";
    document.body.append(beside);
    /** Press `beside`, which takes no focus, so the browser takes the focus and the caret away. */
    const pressBeside = async () => {
      beside.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      const from = asInstance(document.activeElement, HTMLElement);
      // happy-dom's blur() tells nobody of a contenteditable's.
      if (from?.isContentEditable === true)
        from.dispatchEvent(new MouseEvent("focusout", { bubbles: true }));
      from?.blur();
      document.getSelection()?.collapse(beside.firstChild, 2);
      expect(document.activeElement).toBe(document.body);
      beside.dispatchEvent(new MouseEvent("pointerup", { bubbles: true }));
      await settle();
    };
    await act(async () => store().selectNode(first, keyOf(first)));
    await settle();
    await pressBeside();
    expect(document.activeElement?.getAttribute("data-instance-key")).toBe(keyOf(first));
    await act(async () => store().activateNode(first, 3, keyOf(first)));
    await settle();
    const text = present(asInstance(document.activeElement, HTMLElement), "the text");
    expect(getCaretSerializedOffset(text)).toBe(3);
    await pressBeside();
    expect(document.activeElement).toBe(text);
    expect(getCaretSerializedOffset(text)).toBe(3);
    beside.remove();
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

  it("is left with a row still empty when its pane shows another page", async () => {
    root = createRoot(container);
    for (const onItsValue of [false, true]) {
      await act(async () => root.render(<OutlineColumn root={PAGE} />));
      await settle();
      await press("Enter");
      const made = present(store().activeNodeId, "the empty row");
      expect(rowsOf(PAGE)).toContain(made);
      if (onItsValue) act(() => releaseOutlineKeyboard(made));
      await act(async () => root.render(<OutlineColumn root="n.root-b" />));
      await settle();
      expect(rowsOf(PAGE)).not.toContain(made);
    }
  });

  it("goes to the page of another pane, and leaves it the empty row pressed there", async () => {
    root = createRoot(container);
    const panes = (
      <>
        <OutlineColumn root={PAGE} />
        <PaneContext.Provider value="p2">
          <OutlineColumn root={PAGE} />
        </PaneContext.Provider>
      </>
    );
    await act(async () => root.render(panes));
    await settle();
    const [, beside] = container.querySelectorAll<HTMLElement>("[data-page-keyboard]");
    await press("Enter");
    const made = present(rowsOf(PAGE).at(-1), "the empty row");
    expect(store().activeNodeId).toBe(made);
    // A press on the row in the other pane enters the pane before it lands on the row.
    await act(async () => present(beside, "the other pane's page").focus());
    await settle();
    expect(store().selectedNodeId).toBeNull();
    expect(rowsOf(PAGE)).toContain(made);
    const key = outlineInstanceKey(made, outlineNodes(), outlineHostOfPane("p2"));
    await act(async () => store().activateNode(made, 0, key));
    await settle();
    expect(store()).toMatchObject({ activeNodeId: made, activeInstanceKey: key });
    // Left there for another row, it goes.
    const [first = ""] = rowsOf(PAGE);
    await act(async () => store().selectNode(first));
    await settle();
    expect(rowsOf(PAGE)).not.toContain(made);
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

  describe("once another writer deletes a row", () => {
    const [id = "", beside] = fixtureGraph.nodes.find((node) => node.id === PAGE)?.children ?? [];
    /** `trash`: a delta that puts it in Trash, as a store that keeps what is deleted sends. */
    const deletedElsewhere = async (change: "tx" | "resync" | "trash"): Promise<void> => {
      const left = fixtureGraph.nodes
        .filter((node) => node.id !== id)
        .map((node) => ({ ...node, children: node.children.filter((child) => child !== id) }));
      await act(async () => {
        const graph = useGraphStore.getState();
        if (change === "trash") {
          const trash: WireNode = {
            ...present(
              graph.wireNodes.find((node) => node.id === PAGE),
              "the page",
            ),
            id: SYSTEM_IDS.trash,
            props: {},
            children: [id],
          };
          graph.applyTx([...left.filter((node) => node.id === PAGE), trash], [], { rev: 2 });
        } else if (change === "tx") {
          const parent = left.filter((node) => node.id === PAGE);
          graph.applyTx(parent, [id], { rev: 2 });
        } else graph.refreshFromWire(left, 2);
      });
      await settle();
    };
    it.each(["tx", "resync", "trash"] as const)(
      "is the page's when that row was being written in, whose words stay in reach (%s)",
      async (change) => {
        await open();
        await act(async () => store().activateNode(id, "end"));
        await settle();
        const text = present(document.activeElement, "the row edited").textContent;
        await deletedElsewhere(change);
        expect([store().activeNodeId, store().selectedNodeId]).toEqual([null, null]);
        expect(document.activeElement).toBe(column());
        const went = change === "trash" ? "moved to Trash" : "deleted";
        const why = `The row you were writing in was ${went}.`;
        expect(said()).toEqual([[why, { of: id, what: "Text", text }]]);
      },
    );

    it.each(["tx", "trash"] as const)(
      "stays with the row beside it when it was only selected, without a word (%s)",
      async (change) => {
        await open();
        await press("ArrowDown");
        expect(store().selectedNodeId).toBe(id);
        await deletedElsewhere(change);
        expect([store().selectedNodeId, said()]).toEqual([beside, []]);
      },
    );
  });
});
