/**
 * A markdown document's page (DESIGN.md → Data model → tag behaviours,
 * document): the document fills the title's place, read whole in blocks,
 * its own first heading the title. A click opens the text as written, and
 * reading it, opening it and leaving it unchanged never rewrite a byte.
 * Enter in its source is a line break, never a new row.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SYSTEM_IDS } from "@kb/model";
import {
  MAIN_OUTLINE_HOST,
  pageTitleInstanceKey,
  serializeEditable,
  syncUiPlugins,
} from "@kb/ui-sdk";
import { OutlineEditor, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { setPostAction } from "@/api/action";
import { fixtureGraph } from "@/api/fixture-graph";
import { resetPushLaneForTests } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";

const DOC = "n.lesson";
const DOC_TAG = "t.lesson";
const AT = "2026-12-12T00:00:00.000Z";

const LESSON = [
  "---",
  "source: ts-features/casting",
  "---",
  "# TypeScript Casting & Type Assertions Deep Dive",
  "",
  "An exhaustive guide: why double casting (`as unknown as T`) is **dangerous**.",
  "",
  "---",
  "",
  "## 1. Casting vs. Type Assertion",
  "- `(int)3.14` in C# truncates the float.",
  "- `dynamic_cast<T*>` in C++ inspects RTTI tables.",
  "",
  "```ts",
  "const user = val as User;",
  "```",
  "",
  "| TypeScript Source Code | Emitted JavaScript Code |",
  "| :--- | :--- |",
  "| `const user = rawData as User;` | `const user = rawData;` |",
  "",
  "```",
  "┌──────────────┐",
  "│  [[ -f x ]]  │",
  "└──────────────┘",
  "```",
  "",
  "> Note: see [narrowing](../narrowing/README.md).",
  "",
].join("\n");

describe("a markdown document's page", () => {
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
    g.Element = dom.Element;
    g.KeyboardEvent = dom.KeyboardEvent;
    g.MouseEvent = dom.MouseEvent;
    g.FocusEvent = dom.FocusEvent;
    g.Event = dom.Event;
    g.Node = dom.Node;
    g.CSS = { escape: (s: string) => s };
    g.IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterAll(() => syncUiPlugins([]));
  /** The store holds `text` as the document's own, written as stored. */
  function seed(text: string): void {
    useGraphStore.getState().hydrateFromWire(
      [
        ...structuredClone(fixtureGraph.nodes),
        {
          id: DOC_TAG,
          text: "lesson",
          props: {
            [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
            [SYSTEM_IDS.tagDocumentField]: [{ t: "bool", v: true }],
          },
          children: [],
          createdAt: AT,
          updatedAt: AT,
        },
        {
          id: DOC,
          text,
          props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: DOC_TAG }] },
          children: [],
          createdAt: AT,
          updatedAt: AT,
        },
      ],
      fixtureGraph.rev,
      "fixtures",
    );
  }

  beforeEach(() => {
    resetOutlineStore();
    seed(LESSON);
    resetPushLaneForTests();
    setPostAction(null);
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

  const storedText = () => useGraphStore.getState().index?.getNode(DOC)?.text;

  async function open(): Promise<HTMLElement> {
    await act(async () => {
      root.render(<OutlineEditor root={DOC} />);
    });
    const page = container.querySelector<HTMLElement>('[data-zoom-document="true"]');
    if (page === null) throw new Error("the document did not fill the title's place");
    return page;
  }

  it("is read whole in blocks, its first heading the title, nothing hidden", async () => {
    const page = await open();
    expect(page.querySelector("h1")?.textContent).toBe(
      "TypeScript Casting & Type Assertions Deep Dive",
    );
    expect(page.querySelector("h2")?.textContent).toBe("1. Casting vs. Type Assertion");
    expect(page.querySelectorAll("ul > li")).toHaveLength(2);
    expect(page.querySelector('pre[data-lang="ts"]')?.textContent).toBe(
      "const user = val as User;",
    );
    expect(page.querySelector("table th")?.textContent).toBe("TypeScript Source Code");
    expect(page.querySelector("blockquote a")?.getAttribute("href")).toBe("../narrowing/README.md");
    // Frontmatter is folded metadata, never dropped; code is code, never a pill.
    expect(page.querySelector("details pre")?.textContent).toBe("source: ts-features/casting");
    expect(page.querySelector("[data-kb-ref-id]")).toBeNull();
    // The page's accessible name is the title, not the whole text.
    expect(page.getAttribute("aria-label")).toBe("TypeScript Casting & Type Assertions Deep Dive");
  });

  it("opens the text on a click on what opens nothing: a deleted reference, words in brackets", async () => {
    seed("# Names\n\nIt asks [[01KX9GH0STN0DE000000000000|Ghost]] of [[Reading list]].\n");
    for (const at of [0, 1]) {
      const page = await open();
      const reference = page.querySelectorAll("p [data-kb-ref]")[at];
      if (reference === undefined) throw new Error("no reference drawn");
      await act(async () => {
        reference.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
      });
      expect(container.querySelector("[contenteditable='true']")).not.toBeNull();
      await act(async () => useOutlineStore.getState().deactivateNode());
    }
  });

  it("opens the text as written on a click, and leaving it unchanged rewrites nothing", async () => {
    const page = await open();
    const paragraph = page.querySelector("p");
    if (paragraph === null) throw new Error("no paragraph drawn");
    await act(async () => {
      paragraph.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(useOutlineStore.getState().activeInstanceKey).toBe(
      pageTitleInstanceKey(DOC, MAIN_OUTLINE_HOST),
    );
    const editor = container.querySelector<HTMLElement>("[contenteditable='true']");
    if (editor === null) throw new Error("the source did not open");
    expect(serializeEditable(editor)).toBe(LESSON);

    await act(async () => {
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    if (editor.isConnected)
      await act(async () => {
        editor.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });
    expect(useOutlineStore.getState().activeInstanceKey).toBeNull();
    expect(storedText()).toBe(LESSON);
    expect(container.querySelector('[data-zoom-document="true"] h1')).not.toBeNull();
  });

  it("takes Enter in its source as a line break, not a new row", async () => {
    const page = await open();
    await act(async () => {
      page.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    const editor = container.querySelector<HTMLElement>("[contenteditable='true']");
    if (editor === null) throw new Error("the source did not open");
    const children = useGraphStore.getState().index?.getNode(DOC)?.children;
    await act(async () => {
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(useOutlineStore.getState().activeInstanceKey).toBe(
      pageTitleInstanceKey(DOC, MAIN_OUTLINE_HOST),
    );
    expect(useGraphStore.getState().index?.getNode(DOC)?.children).toEqual(children);
    expect(serializeEditable(editor)).toBe(`${LESSON}\n`);
  });

  it.each([
    ["CRLF line ends", "# Title\r\n\r\nA line.\r\nAnother.\r\n"],
    ["tabs, trailing spaces and blank runs", "# T\n\n\tindented\ttab  \n\n\n\nend   \n\n"],
    ["text that looks like markup", "# T\n\n&amp; &lt;div&gt; <div>raw</div> <script>x</script>\n"],
    ["no final line end", "# T\n\nlast line"],
  ])("opens and leaves %s byte for byte", async (_, text) => {
    seed(text);
    const page = await open();
    await act(async () => {
      page.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    const editor = container.querySelector<HTMLElement>("[contenteditable='true']");
    if (editor === null) throw new Error("the source did not open");
    expect(serializeEditable(editor)).toBe(text);
    await act(async () => {
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    if (editor.isConnected)
      await act(async () => {
        editor.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      });
    expect(storedText()).toBe(text);
    // Raw HTML in the text is drawn as text, never as elements.
    expect(
      container.querySelector("[data-md-document] script, [data-md-document] div div"),
    ).toBeNull();
  });
});
