/**
 * The page title is edited as a row is: through the page editor, under its
 * own instance (`pageTitleInstanceKey`), so while the owner types in it the
 * page reports editing (`BrowserHost.editing()`, `PageActivity.editing`) and
 * the writes its keystrokes make are typing — never structural writes, which
 * a theme's art and a backdrop answer with a gesture. Enter ends it and
 * opens a first row, as Tana's title does, on every page that takes rows:
 * a day's as any node's. Tab out of the title's empty description goes on
 * to what follows the title: with no fields, the page's first row, and with
 * no rows either, back to the title, never to nothing.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  browserHost,
  MAIN_OUTLINE_HOST,
  pageTitleInstanceKey,
  syncUiPlugins,
  usePageActivity,
  type PageActivity,
} from "@kb/ui-sdk";
import { OutlineEditor, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { setPostAction } from "@/api/action";
import { fixtureGraph } from "@/api/fixture-graph";
import { mutations } from "@/actions/mutations";
import { resetPushLaneForTests } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";

const PAGE = "n.root-a";
/** A node with no rows yet, as a new day is. */
const EMPTY = "n.empty-page";
/** A page with no fields, whatever rows it holds. */
const BARE = "n.bare-page";

/** Every activity the page reported, in order, as a backdrop is handed it. */
const seen: PageActivity[] = [];
function Probe() {
  const activity = usePageActivity();
  seen.push(activity);
  return null;
}

async function arrowDown(editor: HTMLElement): Promise<void> {
  await act(async () => {
    editor.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
  });
}

describe("the page title's edit", () => {
  let dom: Window;
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    syncPagePlugins([outlineUiPlugin]);
    dom = new Window();
    const g = globalThis as Record<string, unknown>;
    g.window = dom;
    g.document = dom.document;
    g.HTMLElement = dom.HTMLElement;
    g.KeyboardEvent = dom.KeyboardEvent;
    g.MouseEvent = dom.MouseEvent;
    g.FocusEvent = dom.FocusEvent;
    g.Node = dom.Node;
    g.CSS = { escape: (s: string) => s };
    g.IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterAll(() => syncUiPlugins([]));
  beforeEach(() => {
    resetOutlineStore();
    useGraphStore
      .getState()
      .hydrateFromWire(structuredClone(fixtureGraph.nodes), fixtureGraph.rev, "fixtures");
    resetPushLaneForTests();
    setPostAction(null);
    seen.length = 0;
    container = dom.document.createElement("div") as unknown as HTMLDivElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("is the page's edit while the owner types in it: its keystrokes are typing, not structural writes", async () => {
    await act(async () => {
      root.render(
        <>
          <Probe />
          <OutlineEditor root={PAGE} />
        </>,
      );
    });
    const title = container.querySelector<HTMLElement>('[data-zoom-title="true"]');
    if (title === null) throw new Error("the page head drew no editable title");
    expect(browserHost().editing()).toBe(false);

    await act(async () => {
      title.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(useOutlineStore.getState().activeInstanceKey).toBe(
      pageTitleInstanceKey(PAGE, MAIN_OUTLINE_HOST),
    );
    expect(browserHost().editing()).toBe(true);

    const typedFrom = seen.length;
    for (let key = 1; key <= 30; key++) {
      await act(() => mutations.updateNodeContent(PAGE, `Page ${"x".repeat(key)}`));
    }
    const typed = seen.slice(typedFrom);
    expect(typed.at(-1)?.writes).toBeGreaterThan(seen[typedFrom - 1]?.writes ?? 0);
    // A structural write is one that lands while nobody is editing: none did.
    expect(typed.filter((activity) => !activity.editing)).toEqual([]);
    expect(browserHost().editing()).toBe(true);

    // Enter ends the title's edit and opens a first row above what the page holds.
    const [first] = useGraphStore.getState().index?.getNode(PAGE)?.children ?? [];
    await pressEnterInTitle();
    expect(container.querySelector('[data-zoom-title="true"]')).not.toBeNull();
    const opened = openedRow();
    expect(useGraphStore.getState().index?.getNode(PAGE)?.children.slice(0, 2)).toEqual([
      opened,
      first,
    ]);
  });

  it("opens the first row of an empty page, whose strip says where it goes", async () => {
    const at = "2026-11-11T00:00:00.000Z";
    useGraphStore
      .getState()
      .hydrateFromWire(
        [
          ...structuredClone(fixtureGraph.nodes),
          { id: EMPTY, text: "Thu, Nov 12", props: {}, children: [], createdAt: at, updatedAt: at },
        ],
        fixtureGraph.rev,
        "fixtures",
      );
    await act(async () => {
      root.render(<OutlineEditor root={EMPTY} />);
    });
    const strip = container.querySelector(`[data-create-child-zone="${EMPTY}"]`);
    expect(strip?.getAttribute("data-create-empty")).toBe("true");
    expect(strip?.textContent).toBe("New node");

    const title = container.querySelector<HTMLElement>('[data-zoom-title="true"]');
    await act(async () => {
      title?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await pressEnterInTitle();
    const opened = openedRow();
    expect(useGraphStore.getState().index?.getNode(EMPTY)?.children).toEqual([opened]);
    // The page holds a row now, so its strip is the quiet one again.
    expect(
      container
        .querySelector(`[data-create-child-zone="${EMPTY}"]`)
        ?.hasAttribute("data-create-empty"),
    ).toBe(false);
  });

  it("goes on from an empty description under the title, with no fields, to the page's first row", async () => {
    await drawPage(BARE, ["n.bare-row"]);
    await arrowOutOfEmptyDescription(BARE);
    expect(useOutlineStore.getState().activeNodeId).toBe("n.bare-row");
  });

  it("keeps the caret in the description on a page with no fields or rows", async () => {
    await drawPage(BARE, []);
    const editor = await editNewDescription(BARE);
    await arrowDown(editor);
    expect(document.activeElement).toBe(editor);
  });

  /** Page `id`, with no fields, holding rows `rows`, drawn as the outline's root. */
  async function drawPage(id: string, rows: readonly string[]): Promise<void> {
    const at = "2026-11-11T00:00:00.000Z";
    const plain = (nodeId: string, text: string, children: readonly string[] = []) => ({
      id: nodeId,
      text,
      props: {},
      children: [...children],
      createdAt: at,
      updatedAt: at,
    });
    useGraphStore
      .getState()
      .hydrateFromWire(
        [
          ...structuredClone(fixtureGraph.nodes),
          plain(id, "A bare page", rows),
          ...rows.map((row) => plain(row, `Row ${row}`)),
        ],
        fixtureGraph.rev,
        "fixtures",
      );
    await act(async () => {
      root.render(<OutlineEditor root={id} />);
    });
  }

  /** ⌘K → Add description on page `id`'s title: its editor, open and empty. */
  async function editNewDescription(id: string): Promise<HTMLElement> {
    const addDescription = browserHost()
      .nodeCommands(
        { nodeId: id, frameId: id, nodeIds: [id] },
        { close: () => {}, openStep: () => {} },
      )
      .find((command) => command.label === "Add description");
    if (addDescription === undefined) throw new Error("the title offers no Add description");
    await act(async () => {
      await addDescription.run();
    });
    const editor = container.querySelector<HTMLElement>(
      '[data-description] [data-editable-text="true"]',
    );
    if (editor?.getAttribute("contenteditable") !== "true")
      throw new Error("the description did not open for editing");
    return editor;
  }

  /** Down out of page `id`'s new description, empty: it leaves nothing behind. */
  async function arrowOutOfEmptyDescription(id: string): Promise<void> {
    const editor = await editNewDescription(id);
    await arrowDown(editor);
    // happy-dom does not always dispatch the editor's blur: complete it.
    if (editor.isConnected)
      await act(async () => {
        editor.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });
    expect(container.querySelector("[data-description]")).toBeNull();
  }

  /** Enter in the open title's editor. */
  async function pressEnterInTitle(): Promise<void> {
    const editor = container.querySelector<HTMLElement>("[contenteditable]");
    if (editor === null) throw new Error("the title's editor is not open");
    await act(async () => {
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  }

  /** The row Enter opened: the one being edited now, empty and transient. */
  function openedRow(): string {
    const { activeNodeId, activeInstanceKey, madeRows } = useOutlineStore.getState();
    expect(activeInstanceKey).not.toBe(pageTitleInstanceKey(PAGE, MAIN_OUTLINE_HOST));
    if (activeNodeId === null) throw new Error("Enter opened no row");
    expect(useGraphStore.getState().index?.getNode(activeNodeId)?.text).toBe("");
    expect(madeRows.has(activeNodeId)).toBe(true);
    return activeNodeId;
  }
});
