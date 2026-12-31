/**
 * r1 D19 — action-level undo/redo across destructive outline operations.
 */
import { beforeAll, afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { failed } from "@kb/contracts";
import { present } from "@kb/model";
import { mutations } from "@/actions/mutations";
import { fixtureGraph } from "@/api/fixture-graph";
import { setToastSink, syncUiPlugins, WORKSPACE_ROOT_ID } from "@kb/ui-sdk";
import { setPostAction } from "@/api/action";
import { invokeLocal, waitForBrowserPushes } from "@/session/runtime";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore, rowKey } from "@/test-support/outline-store";

// The outline runs as the app boots it: its frame views provided, and the
// store's row walk wired to them.
beforeAll(() => syncPagePlugins([outlineUiPlugin]));
afterAll(() => syncUiPlugins([]));

function seed() {
  resetOutlineStore();
  useGraphStore
    .getState()
    .hydrateFromWire(structuredClone(fixtureGraph.nodes), fixtureGraph.rev, "fixtures");
}

const text = (id: string) => outlineNodes().get(id)?.text;
/** Type `text` into row `id` a character at a time, as the editor writes it. */
const type = async (id: string, typed: string, from = "") => {
  for (let end = from.length + 1; end <= typed.length; end += 1) {
    await mutations.updateNodeContent(id, typed.slice(0, end));
  }
};
const edit = (id: string) => act(() => useOutlineStore.getState().activateNode(id));
const leave = () => act(() => useOutlineStore.getState().deactivateNode());
const undoSteps = () => mutations.history().undo.length;
/** The tags of the row the tests tag. */
const tagged = () => outlineNodes().get("n.root-a")?.props["sys.f.type"];

describe("undo / redo (D19)", () => {
  beforeEach(seed);

  it("a gesture already preparing keeps its own undo step while the editor steps its changes", async () => {
    await mutations.deleteNode("n.root-b");
    const pending = mutations.together(async (writes) => writes.setNodeText("n.root-c", "Note"));
    const session = mutations.beginEdit();
    try {
      expect(await pending).toBe(true);
      expect(text("n.root-c")).toBe("Note");
      expect(await mutations.undo()).toBe(false);
      expect(undoSteps()).toBe(0);
      await session.writes.together((writes) => writes.deleteNode("n.root-a"));
      expect(text("n.root-a")).toBeUndefined();
      expect(await mutations.undo()).toBe(true);
      expect(await mutations.undo()).toBe(false);
      expect(await mutations.redo()).toBe(true);
    } finally {
      session.close();
    }
    expect(await mutations.undo()).toBe(true);
    expect(text("n.root-c")).not.toBe("Note");
    expect(await mutations.undo()).toBe(true);
    expect(text("n.root-b")).toBeDefined();
    expect(text("n.root-a")).toBeUndefined();
    await session.writes.deleteNode("n.root-b");
    expect(text("n.root-b")).toBeDefined();
  });

  it("a step taken shows what its editor showed as the write began", async () => {
    let shown = "a";
    const marks: string[] = [];
    const session = mutations.beginEdit({
      mark: () => marks.push(shown) - 1,
      show: (made) => void (shown = present(marks[made], "a mark")),
    });
    try {
      const single = session.writes.setNodeText("n.root-c", "Note");
      shown = "b";
      await single;
      const gesture = session.writes.together((writes) => writes.setNodeText("n.root-b", "Note"));
      shown = "c";
      await gesture;
      await mutations.undo();
      await vi.waitFor(() => expect(shown).toBe("b"));
      await mutations.undo();
      await vi.waitFor(() => expect(shown).toBe("a"));
      await mutations.redo();
      await mutations.redo();
      await vi.waitFor(() => expect(shown).toBe("b"));
    } finally {
      session.close();
    }
  });

  it("restores a deleted subtree with Cmd+Z", async () => {
    const before = useGraphStore.getState().wireNodes.length;
    await mutations.deleteNode("n.root-b");
    expect(useGraphStore.getState().wireNodes.length).toBe(before - 1);
    expect(outlineNodes().has("n.root-b")).toBe(false);

    await mutations.undo();

    const graph = useGraphStore.getState();
    expect(graph.wireNodes.length).toBe(before);
    expect(outlineNodes().get("n.root-b")?.text).toBe("Search jumps to matching nodes");
    // Children of the deleted node come back too.
    expect(present(outlineNodes().get(WORKSPACE_ROOT_ID), WORKSPACE_ROOT_ID).children).toContain(
      "n.root-b",
    );
  });

  it("undoes a split: minted sibling disappears again", async () => {
    await mutations.splitNode("n.root-c", 4); // "Read-only props panel…" → two rows
    const mid = useGraphStore.getState();
    expect(mid.wireNodes.length).toBe(fixtureGraph.nodes.length + 1);

    await mutations.undo();
    expect(useGraphStore.getState().wireNodes.length).toBe(fixtureGraph.nodes.length);
    expect(outlineNodes().get("n.root-c")?.text).toBe("Read-only props panel resolves field names");
    void mid;

    await mutations.redo();
    expect(useGraphStore.getState().wireNodes.length).toBe(fixtureGraph.nodes.length + 1);
    expect(outlineNodes().get("n.root-c")?.text).toBe("Read");
  });

  it("undoes an indent: node returns to its previous parent", async () => {
    act(() => {
      useOutlineStore.getState().toggleCollapse(rowKey("n.root-a"));
    });
    await mutations.indentNodes(["n.root-b"]);
    expect(outlineNodes().get("n.root-b")?.parentId).toBe("n.root-a");

    await mutations.undo();
    expect(outlineNodes().get("n.root-b")?.parentId).toBe(WORKSPACE_ROOT_ID);
    expect(outlineNodes().get("n.root-a")?.children).not.toContain("n.root-b");
    expect(outlineNodes().get("n.root-a")?.children).toEqual(["n.child-a1", "n.child-a2"]);
  });

  it("restores replaced properties through canonical unset then set actions", async () => {
    await mutations.updateProp(
      "n.root-a",
      "field.status",
      { t: "str", v: "done" },
      { t: "str", v: "doing" },
    );
    expect(outlineNodes().get("n.root-a")?.props["field.status"]).toEqual([
      { t: "str", v: "done" },
    ]);

    await mutations.undo();
    expect(outlineNodes().get("n.root-a")?.props["field.status"]).toEqual([
      { t: "str", v: "doing" },
    ]);
  });

  it("undoes a visual merge into an expanded descendant (D09 pairing)", async () => {
    // Expand root-a → child-a2 chain so the visual predecessor of root-b
    // (the next root row) is its deepest last descendant, n.grandchild.
    act(() => {
      useOutlineStore.getState().toggleCollapse(rowKey("n.root-a"));
      useOutlineStore.getState().toggleCollapse(rowKey("n.child-a2"));
    });
    const bKey = "tree/n.root-b";
    const s = useOutlineStore.getState();
    expect(s.getPreviousVisibleInstance(bKey)?.nodeId).toBe("n.grandchild");

    await mergeWithPrevious("n.root-b", bKey);
    expect(outlineNodes().has("n.root-b")).toBe(false);
    expect(outlineNodes().get("n.grandchild")?.text).toContain("Search jumps to matching nodes");

    await mutations.undo();
    expect(outlineNodes().has("n.root-b")).toBe(true);
    expect(outlineNodes().get("n.root-b")?.text).toBe("Search jumps to matching nodes");
    expect(outlineNodes().get("n.grandchild")?.text).toBe("Persist collapsed ids in localStorage");
  });

  it("a new structural mutation clears the redo stack", async () => {
    await mutations.splitNode("n.root-c", 4);
    await mutations.undo();
    expect(useGraphStore.getState().redoStack.length).toBeGreaterThan(0);

    await mutations.indentNodes(["n.root-c"]);
    expect(useGraphStore.getState().redoStack.length).toBe(0);
  });

  it("takes back a row with what was put under it since, and brings both back", async () => {
    const id = present(await mutations.createEmptyNode(WORKSPACE_ROOT_ID, "n.root-a"), "new row");
    // Written by someone else, so no step of this page's.
    const foreign = { id: "node.add", input: { id: "n.theirs", text: "theirs", parent: id } };
    expect((await invokeLocal(foreign)).status).toBe("succeeded");
    await mutations.undo();
    expect(outlineNodes().has(id)).toBe(false);
    expect(outlineNodes().has("n.theirs")).toBe(false);
    await mutations.redo();
    expect(outlineNodes().get(id)?.children).toEqual(["n.theirs"]);
    expect(outlineNodes().get("n.theirs")?.text).toBe("theirs");
  });

  it("leaves what someone else wrote to the row since, another field or another tag", async () => {
    const id = "n.root-a";
    await mutations.addTag(id, "lens.all-mentions");
    await mutations.updateProp(
      id,
      "field.status",
      { t: "str", v: "done" },
      { t: "str", v: "doing" },
    );
    const theirs = {
      id: "node.update",
      input: {
        id,
        unsetProps: [{ field: "field.noisy" }],
        setProps: [
          { field: "field.noisy", value: { t: "str", v: "theirs" } },
          { field: "sys.f.type", value: { t: "ref", v: "field.status" } },
        ],
      },
    };
    expect((await invokeLocal(theirs)).status).toBe("succeeded");
    await mutations.undo();
    await mutations.undo();
    const props = present(outlineNodes().get(id), id).props;
    expect(props["field.status"]).toEqual([{ t: "str", v: "doing" }]);
    expect(props["field.noisy"]).toEqual([{ t: "str", v: "theirs" }]);
    expect(props["sys.f.type"]?.map(({ v }) => v)).toEqual(["tag.todo", "field.status"]);
  });

  it("takes steps asked for at once one after another, a write's undo then its redo", async () => {
    await mutations.setNodeText("n.root-a", "one");
    await mutations.splitNode("n.root-c", 4);
    const went = await Promise.all([
      mutations.undo(),
      mutations.redo(),
      mutations.undo(),
      mutations.undo(),
      mutations.redo(),
    ]);
    expect(went).toEqual([true, true, true, true, true]);
    expect(text("n.root-a")).toBe("one");
    expect(text("n.root-c")).toBe("Read-only props panel resolves field names");
  });

  describe("a row's typing", () => {
    it("is one step once the row is left: ⌘Z empties it, then removes it, and ⌘⇧Z twice brings both back", async () => {
      const id = present(await mutations.createEmptyNode(WORKSPACE_ROOT_ID, "n.root-a"), "new row");
      await type(id, "hello");
      // Edited, its text undo is the row's own.
      expect(undoSteps()).toBe(1);
      leave();

      expect(await mutations.undo()).toBe(true);
      expect(text(id)).toBe("");
      expect(await mutations.undo()).toBe(true);
      expect(outlineNodes().has(id)).toBe(false);
      expect(await mutations.redo()).toBe(true);
      expect(text(id)).toBe("");
      expect(await mutations.redo()).toBe(true);
      expect(text(id)).toBe("hello");
    });

    it("comes back after a delete with its words, and the words are a step of their own", async () => {
      const was = text("n.root-a");
      edit("n.root-a");
      await type("n.root-a", "typed");
      leave();
      await mutations.deleteNode("n.root-a");
      await mutations.undo();
      expect(text("n.root-a")).toBe("typed");
      await mutations.undo();
      expect(text("n.root-a")).toBe(was);
    });

    it("lies on both sides of a write made between, each where it was typed", async () => {
      edit("n.root-a");
      await type("n.root-a", "one two three");
      await mutations.splitNode("n.root-a", 7);
      await type("n.root-a", "one two!", "one two");
      leave();
      expect(undoSteps()).toBe(3);

      await mutations.undo();
      expect(text("n.root-a")).toBe("one two");
      await mutations.undo();
      expect(text("n.root-a")).toBe("one two three");
      await mutations.undo();
      expect(text("n.root-a")).toBe(
        present(
          fixtureGraph.nodes.find((n) => n.id === "n.root-a"),
          "n.root-a",
        ).text,
      );
      for (const after of ["one two three", "one two", "one two!"]) {
        await mutations.redo();
        expect(text("n.root-a")).toBe(after);
      }
    });

    it("goes before the row it is in when the undo is asked from outside the row", async () => {
      const id = present(await mutations.createEmptyNode(WORKSPACE_ROOT_ID, "n.root-a"), "new row");
      edit(id);
      await type(id, "hello");
      await mutations.undo();
      expect(text(id)).toBe("");
      await mutations.undo();
      expect(outlineNodes().has(id)).toBe(false);
      await mutations.redo();
      await mutations.redo();
      expect(text(id)).toBe("hello");
    });

    it("adds nothing when it was taken back", async () => {
      const was = present(text("n.root-a"), "text");
      edit("n.root-a");
      await type("n.root-a", `${was}!`, was);
      await mutations.updateNodeContent("n.root-a", was);
      leave();
      expect(undoSteps()).toBe(0);
    });

    it("another tab has written over is refused, and what it wrote stays", async () => {
      const told: string[] = [];
      setToastSink((message) => told.push(message));
      edit("n.root-a");
      await type("n.root-a", "mine");
      leave();
      const { wireNodes, refreshFromWire } = useGraphStore.getState();
      refreshFromWire(
        wireNodes.map((n) => (n.id === "n.root-a" ? { ...n, text: "theirs" } : n)),
        99,
      );
      expect(await mutations.undo()).toBe(false);
      expect(text("n.root-a")).toBe("theirs");
      expect(told).toEqual(["Could not undo: what it changed has been changed since."]);
    });
  });

  describe("a step that is refused", () => {
    const told: string[] = [];
    beforeEach(() => {
      told.length = 0;
      setToastSink((message) => told.push(message));
    });
    afterEach(() => setPostAction(null));

    it("says it could not be undone, in the person's words, and the step before it still can", async () => {
      await mutations.setNodeText("n.root-a", "first");
      // A step whose text another tab has changed since.
      useGraphStore.getState().recordUndo({
        inverse: [
          { id: "node.update", input: { id: "n.root-b", text: "was", expectedText: "not this" } },
        ],
      });
      expect(await mutations.undo()).toBe(false);
      expect(told).toEqual(["Could not undo: what it changed has been changed since."]);
      // Not undone, so there is nothing to make again.
      expect(useGraphStore.getState().redoStack).toHaveLength(0);
      expect(await mutations.undo()).toBe(true);
      expect(outlineNodes().get("n.root-a")?.text).not.toBe("first");
      expect(told).toHaveLength(1);
    });

    it("stays in the history, and is taken once what refused it is taken back", async () => {
      const had = present(tagged(), "the row's tag");
      await mutations.deleteNode("tag.todo");
      await mutations.removeTag("n.root-a", "tag.todo");
      expect(tagged()).toBeUndefined();
      // The tag it would give back is gone.
      expect(await mutations.undo()).toBe(false);
      expect(await mutations.undo()).toBe(true);
      expect(outlineNodes().has("tag.todo")).toBe(true);
      expect(await mutations.undo()).toBe(true);
      expect(tagged()).toEqual(had);
      expect(told).toHaveLength(1);
      expect(undoSteps()).toBe(0);
      // Both are made again, the last taken back first.
      expect(await mutations.redo()).toBe(true);
      expect(tagged()).toBeUndefined();
      expect(await mutations.redo()).toBe(true);
      expect(outlineNodes().has("tag.todo")).toBe(false);
    });

    it("says the words again when nothing older is left, and a row's own undo never meets it", async () => {
      const step = {
        inverse: [
          { id: "node.update", input: { id: "n.root-b", text: "was", expectedText: "not this" } },
        ],
      };
      useGraphStore.getState().recordUndo(step);
      expect(await mutations.undo()).toBe(false);
      expect(await mutations.undo()).toBe(false);
      expect(told).toEqual([
        "Could not undo: what it changed has been changed since.",
        "Could not undo: what it changed has been changed since.",
      ]);
      expect(useGraphStore.getState().undoStack).toEqual([step]);
      expect(mutations.history()).toEqual({ undo: [], redo: [] });
    });

    it("lets presses made faster than it is refused take the steps before it, in their order", async () => {
      await mutations.setNodeText("n.root-a", "first");
      await mutations.setNodeText("n.root-a", "second");
      const refused = {
        inverse: [
          { id: "node.update", input: { id: "n.root-b", text: "was", expectedText: "not this" } },
        ],
      };
      useGraphStore.getState().recordUndo(refused);
      expect(await Promise.all([mutations.undo(), mutations.undo()])).toEqual([false, true]);
      expect(text("n.root-a")).toBe("first");
      expect(await Promise.all([mutations.undo(), mutations.redo()])).toEqual([true, true]);
      expect(text("n.root-a")).toBe("first");
      expect(useGraphStore.getState().undoStack).toContain(refused);
    });

    it("is settled once, however fast the presses come", async () => {
      const step = {
        inverse: [
          { id: "node.update", input: { id: "n.root-b", text: "was", expectedText: "not this" } },
        ],
      };
      useGraphStore.getState().recordUndo(step);
      // The redo was asked for a step that was not undone, so it has nothing to make again.
      expect(await Promise.all([mutations.undo(), mutations.redo()])).toEqual([false, false]);
      expect(told).toHaveLength(1);
      expect(useGraphStore.getState()).toMatchObject({ undoStack: [step], redoStack: [] });

      // Refused before and taken by the first press now: the second takes the step before it.
      await mutations.setNodeText("n.root-a", "older");
      const was = present(text("n.root-b"), "text");
      const again = {
        inverse: [
          { id: "node.update", input: { id: "n.root-b", text: "back", expectedText: was } },
        ],
        refused: "now" as const,
      };
      useGraphStore.getState().recordUndo(again);
      expect(await Promise.all([mutations.undo(), mutations.undo()])).toEqual([true, true]);
      expect(text("n.root-b")).toBe("back");
      expect(text("n.root-a")).not.toBe("older");
    });

    it("says so when it is the server that refuses it, once", async () => {
      useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
      setPostAction(async ({ id }) => ({ status: "succeeded", id, output: {}, rev: 2 }));
      await mutations.setNodeText("n.root-a", "first");
      await waitForBrowserPushes();
      setPostAction(async ({ id }) =>
        failed(id, "invalid_input", "invalid graph transaction: n.root-a has two parents"),
      );
      await mutations.undo();
      await waitForBrowserPushes();
      await expect
        .poll(() => told)
        .toEqual(["Could not undo: what it changed has been changed since."]);
      expect(useGraphStore.getState().redoStack).toHaveLength(0);
      // Nor undone, so it is still there to take back.
      const { undoStack } = useGraphStore.getState();
      expect(undoStack.map((entry) => entry.inverse)).toMatchObject([
        [{ id: "node.update", input: { id: "n.root-a", expectedText: "first" } }],
      ]);
    });

    it("the server refuses each time keeps none of the steps before it from being taken", async () => {
      useGraphStore.getState().hydrateFromWire(structuredClone(fixtureGraph.nodes), 1, "api");
      let rev = 1;
      // The page's own rules take the step; one only the server knows does not.
      setPostAction(async ({ id, input }) => {
        // As over a network, the answer comes once the press is over.
        await new Promise((resolve) => setTimeout(resolve));
        rev += 1;
        return JSON.stringify(input).includes("guarded")
          ? failed(id, "forbidden", "a guard refused it")
          : { status: "succeeded", id, output: {}, rev };
      });
      const was = text("n.root-a");
      await mutations.setNodeText("n.root-a", "first");
      await mutations.setNodeText("n.root-a", "second");
      const step = {
        inverse: [{ id: "node.update", input: { id: "n.root-b", text: "guarded" } }],
      };
      useGraphStore.getState().recordUndo(step);
      const texts: (string | undefined)[] = [];
      for (let press = 0; press < 4; press += 1) {
        await mutations.undo();
        await expect.poll(() => useGraphStore.getState().undoStack).toContain(step);
        texts.push(text("n.root-a"));
      }
      // Tried, gone past, tried again, gone past.
      expect(texts).toEqual(["second", "first", "first", was]);
      expect(told).toEqual(Array(2).fill("Could not undo: a guard refused it"));
      expect(useGraphStore.getState().undoStack).toEqual([step]);
      expect(useGraphStore.getState().redoStack).toHaveLength(2);
    });
  });

  it("no-ops cleanly on empty stacks", async () => {
    expect(await mutations.undo()).toBe(false);
    expect(await mutations.redo()).toBe(false);
  });
});

// Minimal act shim: zustand setState is synchronous; import kept local so
// the file also runs under plain bun without react-dom/test-utils.
import { act } from "react";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { mergeWithPrevious, outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
