/**
 * ⌘Z while a row is edited (DESIGN-UI.md → Undo/redo is action-level): each
 * gesture then one ⌘Z gives the graph as it was, with the caret where the
 * gesture was made and the row still edited, and ⌘⇧Z makes it again with the
 * caret where it went. Driven through the rows' own keys.
 */
import { act } from "react";
import fc from "fast-check";
import { createRoot, type Root } from "react-dom/client";
import type { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { present } from "@kb/model";
import {
  getCaretSerializedOffset,
  isSpent,
  outlineInstanceKey,
  setCaretSerializedOffset,
  syncUiPlugins,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { installDomGlobals } from "@kb/ui-test-kit";
import { outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { mutations } from "@/actions/mutations";
import { useGraphStore } from "@/stores/graph.store";
import { ForestOutline } from "@/test-support/forest-outline";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { rankedFixture } from "@/test-support/ranked-fixture";

beforeAll(() => syncPagePlugins([outlineUiPlugin]));
afterAll(() => syncUiPlugins([]));

const ROOTS = ["n.root-a", "n.root-b", "n.root-c"];

/** The graph as a person reads it: its nodes and their order, their ranks and stamps left out. */
const graph = () => ({
  top: outlineNodes().get(WORKSPACE_ROOT_ID)?.children,
  nodes: useGraphStore
    .getState()
    .wireNodes.map(({ order: _order, updatedAt: _updatedAt, createdAt: _at, ...node }) => node)
    .toSorted((a, b) => (a.id < b.id ? -1 : 1)),
});

const textOf = (id: string) => outlineNodes().get(id)?.text ?? "";
/** The outline as a person reads it, whichever node holds the words: a join undone may leave another. */
type Read = readonly [text: string, rows: readonly Read[]];
const read = (id: string = WORKSPACE_ROOT_ID): Read => [
  textOf(id),
  (outlineNodes().get(id)?.children ?? []).map((child) => read(child)),
];
/** Every word of it, in no order. */
const allWords = ([text, rows]: Read): string[] =>
  [text, ...rows.flatMap(allWords)].filter((held) => held !== "").toSorted();
/** The row edited, and where the caret is in its text. */
const caret = () => {
  const el = document.activeElement;
  return {
    row: useOutlineStore.getState().activeNodeId,
    at: el instanceof HTMLElement && el.isContentEditable ? getCaretSerializedOffset(el) : null,
  };
};

interface Press {
  readonly key: string;
  readonly mods?: { shiftKey?: boolean; metaKey?: boolean };
}
interface Case {
  readonly name: string;
  /** The row the gesture is made in, and where the caret is in it. */
  readonly row: string;
  readonly at: number | "end";
  /** The key it is, or the text it pastes. */
  readonly press?: Press;
  readonly paste?: string;
  /** What is so once it is made. */
  readonly made: () => boolean;
}

const EMPTY = "n.empty";
const gone = (id: string) => () => !outlineNodes().has(id);
const pasted = () => useGraphStore.getState().wireNodes.some((node) => node.text === "two");

const CASES: readonly Case[] = [
  {
    name: "Enter inside the text",
    row: "n.root-b",
    at: 6,
    press: { key: "Enter" },
    made: () => textOf("n.root-b") === "Search",
  },
  {
    name: "Enter at the end",
    row: "n.root-b",
    at: "end",
    press: { key: "Enter" },
    made: () => useOutlineStore.getState().activeNodeId !== "n.root-b",
  },
  {
    name: "Backspace at the start",
    row: "n.root-c",
    at: 0,
    press: { key: "Backspace" },
    made: gone("n.root-c"),
  },
  {
    name: "Backspace in an empty row",
    row: EMPTY,
    at: 0,
    press: { key: "Backspace" },
    made: gone(EMPTY),
  },
  {
    name: "Delete at the end",
    row: "n.root-b",
    at: "end",
    press: { key: "Delete" },
    made: gone("n.root-c"),
  },
  {
    name: "⌘Delete",
    row: "n.root-b",
    at: 3,
    press: { key: "Delete", mods: { metaKey: true } },
    made: gone("n.root-b"),
  },
  {
    name: "⌘⇧↑",
    row: "n.root-c",
    at: 4,
    press: { key: "ArrowUp", mods: { metaKey: true, shiftKey: true } },
    made: () => {
      const top = outlineNodes().get(WORKSPACE_ROOT_ID)?.children ?? [];
      return top.indexOf("n.root-c") < top.indexOf("n.root-b");
    },
  },
  {
    name: "a list pasted in an empty row",
    row: EMPTY,
    at: 0,
    paste: "- one\n  - two",
    made: pasted,
  },
  {
    name: "a list pasted after a row",
    row: "n.root-b",
    at: 3,
    paste: "- one\n- two",
    made: pasted,
  },
];

/** What a person does in the row they are in, which keeps the caret in it or hands it to the next one. */
const KEYS: Readonly<Record<string, Press>> = {
  Enter: { key: "Enter" },
  Tab: { key: "Tab" },
  "⇧Tab": { key: "Tab", mods: { shiftKey: true } },
  "⌘⇧↑": { key: "ArrowUp", mods: { metaKey: true, shiftKey: true } },
  "⌘⇧↓": { key: "ArrowDown", mods: { metaKey: true, shiftKey: true } },
  Backspace: { key: "Backspace" },
  Delete: { key: "Delete" },
  "⇧Enter": { key: "Enter", mods: { shiftKey: true } },
};
const TYPED = "typed";
/** The caret at the start of the text, where Enter and Backspace act on the rows beside it. */
const HOME = "home";

/** The write a key makes, and the row drawn where it puts it. */
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 25)));

const edited = () => present(document.activeElement as HTMLElement | null, "the row edited");
const edit = (id: string, at: number) =>
  act(async () =>
    useOutlineStore.getState().activateNode(id, at, outlineInstanceKey(id, outlineNodes())),
  );

describe("⌘Z while a row is edited", () => {
  let dom: Window;
  let restore: (() => void) | undefined;
  let container: HTMLElement;
  let root: Root;

  beforeAll(() => {
    const fresh = installDomGlobals();
    dom = fresh.window;
    restore = fresh.restore;
  });
  afterAll(() => restore?.());

  async function open(): Promise<void> {
    resetOutlineStore();
    const at = "2026-12-01T00:00:00.000Z";
    const empty = { id: EMPTY, text: "", props: {}, children: [], createdAt: at, updatedAt: at };
    // Without its lens, whose values are in the form an older kb wrote: no write takes them.
    const nodes = rankedFixture()
      .filter((node) => node.id !== "lens.all-mentions")
      .map((node) =>
        node.id === "n.root-a" ? { ...node, children: [...node.children, EMPTY] } : node,
      );
    useGraphStore.getState().hydrateFromWire([...nodes, empty], 1, "fixtures");
    await useOutlineStore.getState().expandAllInScope();
    container = dom.document.createElement("div") as unknown as HTMLElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
    await act(async () => root.render(<ForestOutline />));
  }
  function close(): void {
    act(() => root.unmount());
    container.remove();
  }
  beforeEach(open);
  afterEach(close);

  async function press({ key, mods = {} }: Press): Promise<void> {
    await act(async () => {
      edited().dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods }),
      );
    });
  }
  async function paste(text: string): Promise<void> {
    const event = new dom.Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        files: [],
        types: ["text/plain"],
        getData: (format: string) => (format === "text/plain" ? text : ""),
      },
    });
    await act(async () => void edited().dispatchEvent(event as unknown as Event));
  }
  const undo = () => press({ key: "z", mods: { metaKey: true } });
  const redo = () => press({ key: "z", mods: { metaKey: true, shiftKey: true } });
  async function type(text: string): Promise<void> {
    for (const char of text) {
      await act(async () => {
        const selection = present(document.getSelection(), "selection");
        const range = selection.getRangeAt(0);
        range.insertNode(document.createTextNode(char));
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
        edited().dispatchEvent(new dom.Event("input", { bubbles: true }) as unknown as Event);
      });
    }
  }
  it.each(CASES)(
    "$name, taken back and made again",
    async ({ row, at, press: key, paste: list, made }) => {
      const offset = at === "end" ? textOf(row).length : at;
      await edit(row, offset);
      const before = { graph: graph(), caret: caret() };
      expect(before.caret).toEqual({ row, at: offset });

      await (key === undefined ? paste(list ?? "") : press(key));
      await vi.waitFor(() => expect(made()).toBe(true));
      await vi.waitFor(() => expect(caret().at).not.toBeNull());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      const after = { graph: graph(), caret: caret() };

      await undo();
      await vi.waitFor(() => expect(graph()).toEqual(before.graph));
      await vi.waitFor(() => expect(caret()).toEqual(before.caret));

      await redo();
      await vi.waitFor(() => expect(graph()).toEqual(after.graph));
      await vi.waitFor(() => expect(caret()).toEqual(after.caret));
    },
  );

  it("goes back through every row typed since the first was opened, and forward again", async () => {
    const before = graph();
    await edit("n.root-b", textOf("n.root-b").length);
    await type("!");
    await press({ key: "Enter" });
    await vi.waitFor(() => expect(caret().row).not.toBe("n.root-b"));
    await type("two");
    const after = { graph: graph(), caret: caret() };

    // The words of the row, the row, and the words of the row before it.
    await undo();
    await vi.waitFor(() => expect(textOf(after.caret.row ?? "")).toBe(""));
    await undo();
    await vi.waitFor(() => expect(caret().row).toBe("n.root-b"));
    expect(textOf("n.root-b").endsWith("!")).toBe(true);
    await undo();
    await vi.waitFor(() => expect(graph()).toEqual(before));
    expect(caret().row).toBe("n.root-b");

    // What is typed again leaves the caret after it.
    await redo();
    const end = textOf("n.root-b").length;
    await vi.waitFor(() => expect(caret()).toEqual({ row: "n.root-b", at: end }));
    await redo();
    await vi.waitFor(() => expect(caret().row).toBe(after.caret.row));
    await redo();
    await vi.waitFor(() => expect(graph()).toEqual(after.graph));
    await vi.waitFor(() => expect(caret()).toEqual(after.caret));
  });

  /** Runs each worth its own look: a row moved between its words, and an empty row that goes on the way. */
  const RUNS: [string[]][] = [
    [[TYPED, "Enter", "Tab", TYPED]],
    [["Tab", TYPED]],
    [[HOME, "Enter", "Enter", "Backspace", TYPED]],
    [[HOME, "Enter", "⌘⇧↑", "Delete", "Backspace"]],
  ];
  it("goes back over any run of keys made in the rows, and forward again", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(TYPED, TYPED, HOME, HOME, ...Object.keys(KEYS)), {
          minLength: 2,
          maxLength: 9,
        }),
        async (run) => {
          close();
          await open();
          await edit("n.child-a2", textOf("n.child-a2").length);
          const now = () => ({ rows: read(), edited: textOf(caret().row ?? "") });
          const before = now();
          for (const [i, name] of run.entries()) {
            const key = KEYS[name];
            if (name === HOME) await act(async () => setCaretSerializedOffset(edited(), 0));
            else await (key === undefined ? type(`${i}`) : press(key));
            await settle();
          }
          const after = now();
          /**
           * An empty row made on the way goes once the caret has left it, and its steps with it.
           * GAP [[01MAP90YHHYEYJP51P76BY3HHJ]] a place a step of another row holds may still count it
           */
          const expectNow = (was: typeof before) => {
            const { undoStack, redoStack } = useGraphStore.getState();
            const went = [...undoStack, ...redoStack].some(isSpent);
            const held = ({ rows, edited: text }: typeof before) => [
              went ? allWords(rows) : rows,
              text,
            ];
            expect(held(now())).toEqual(held(was));
          };
          const steps = async (step: () => Promise<void>) => {
            // A key makes at most one step, and one press more says there is none left.
            for (let i = 0; i <= run.length; i += 1) {
              await step();
              await settle();
            }
          };
          await steps(undo);
          expectNow(before);
          await steps(redo);
          expectNow(after);
        },
      ),
      { numRuns: 12, examples: RUNS },
    );
  }, 60_000);

  it("makes no join again by half, its row being gone: the words stay in the row they were in", async () => {
    const words = textOf("n.grandchild");
    await edit("n.child-a2", textOf("n.child-a2").length);
    await press({ key: "Enter" });
    await vi.waitFor(() => expect(caret().at).toBe(0));
    await press({ key: "Delete" });
    await vi.waitFor(() => expect(gone("n.grandchild")()).toBe(true));
    await undo();
    await vi.waitFor(() => expect(textOf("n.grandchild")).toBe(words));

    // The empty row the words had gone into goes as it is left.
    const count = useGraphStore.getState().wireNodes.length;
    await edit("n.child-a1", 0);
    await vi.waitFor(() => expect(useGraphStore.getState().wireNodes).toHaveLength(count - 1));
    await settle();
    expect(await mutations.redo()).toBe(false);
    expect(textOf("n.grandchild")).toBe(words);
  });

  it("goes back to the selected row a new row was made from, still selected", async () => {
    const before = graph();
    await edit("n.root-b", 0);
    await press({ key: "Escape" });
    const { selectedNodeId } = useOutlineStore.getState();
    expect(selectedNodeId).toBe("n.root-b");
    await act(async () => void (await mutations.createEmptyNode(WORKSPACE_ROOT_ID, "n.root-b")));
    await vi.waitFor(() => expect(caret().at).toBe(0));
    expect(caret().row).not.toBe("n.root-b");
    await undo();
    await vi.waitFor(() => expect(graph()).toEqual(before));
    expect(useOutlineStore.getState()).toMatchObject({ activeNodeId: null, selectedNodeId });
    // Clicked into, the row starts afresh.
    await edit("n.root-b", 0);
    await undo();
    expect(graph()).toEqual(before);
  });

  it("takes back no gesture that put the caret in the row before it was left for another", async () => {
    await edit("n.root-c", 0);
    await press({ key: "Backspace" });
    await vi.waitFor(() => expect(caret().row).not.toBe("n.root-c"));
    const [into, merged] = [present(caret().row, "the row merged into"), graph()];
    await edit("n.root-a", 0);
    await edit(into, 0);
    await undo();
    expect(graph()).toEqual(merged);
    expect(caret()).toEqual({ row: into, at: 0 });
  });

  it("takes back nothing done before the row was clicked into", async () => {
    await act(async () => void (await mutations.setNodeText("n.root-a", "earlier")));
    await edit("n.root-c", 0);
    await undo();
    expect(textOf("n.root-a")).toBe("earlier");
    expect(ROOTS.every((id) => outlineNodes().has(id))).toBe(true);
  });
});
