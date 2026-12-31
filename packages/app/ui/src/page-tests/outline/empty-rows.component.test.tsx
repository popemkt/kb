/**
 * The empty rows a session makes (DESIGN-UI.md → Outline editor, "A row left
 * empty goes"): however one was made and however it was left, none stays in
 * the graph, and the history steps over it without an error. And where the
 * selection goes when a write takes its rows away. Driven through the keys.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { Window } from "happy-dom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { WireNode } from "@kb/contracts";
import { present, SYSTEM_IDS } from "@kb/model";
import { outlineInstanceKey, syncUiPlugins, WORKSPACE_ROOT_ID } from "@kb/ui-sdk";
import { installDomGlobals } from "@kb/ui-test-kit";
import {
  createTransientNode,
  outlineNodes,
  outlineProjection,
  releaseOutlineKeyboard,
  useOutlineStore,
} from "@kb/outline-ui";
import { mutations } from "@/actions/mutations";
import { useGraphStore } from "@/stores/graph.store";
import { useUiStore } from "@/stores/ui.store";
import { ForestOutline } from "@/test-support/forest-outline";
import { outlineUiPlugin } from "@/test-support/outline-plugin";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { rankedFixture } from "@/test-support/ranked-fixture";
import { inTrash, withTrash } from "@/test-support/trash-graph";

beforeAll(() => syncPagePlugins([outlineUiPlugin]));
afterAll(() => syncUiPlugins([]));

const ROW = "n.root-b";
const store = () => useOutlineStore.getState();
const keyOf = (id: string) => outlineInstanceKey(id, outlineNodes());
const rows = () => outlineNodes().get(WORKSPACE_ROOT_ID)?.children;
const textOf = (id: string) => outlineNodes().get(id)?.text;
const ids = () =>
  useGraphStore
    .getState()
    .wireNodes.map(({ id }) => id)
    .toSorted();
const edited = () => present(document.activeElement, "the row edited");
/** Let the writes a gesture made land, and the rows draw. */
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 30)));

async function press(key: string, mods: KeyboardEventInit = {}): Promise<void> {
  await act(async () => {
    edited().dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...mods }),
    );
  });
  await settle();
}
const edit = async (id: string, at: number) => {
  await act(async () => store().activateNode(id, at, keyOf(id)));
  await settle();
};
const select = (id: string) => act(async () => store().selectNode(id, keyOf(id)));

const [CLIENT, FOR] = ["f.client", "f.for"];
const ref = (v: string) => [{ t: "ref" as const, v }];
const wire = (id: string, props: WireNode["props"], children: string[] = []): WireNode => ({
  id,
  text: id,
  props,
  children,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});
const { typeField, tag, field, fieldsField } = SYSTEM_IDS;
const fillFromField = "sys.f.fillFrom";
const tagChildTagField = "sys.f.tag.childTag";
/** A project whose rows are jobs, each for the project's client. */
const project = [
  wire(CLIENT, { [typeField]: ref(field) }),
  wire(FOR, { [typeField]: ref(field), [fillFromField]: ref(CLIENT) }),
  wire("t.job", { [typeField]: ref(tag), [fieldsField]: ref(FOR) }),
  wire("t.project", { [typeField]: ref(tag), [tagChildTagField]: ref("t.job") }),
  wire("n.project", { [typeField]: ref("t.project"), [CLIENT]: [{ t: "str", v: "ACME" }] }, [
    "n.job",
  ]),
  wire("n.job", { [typeField]: ref("t.job"), [FOR]: [{ t: "str", v: "ACME" }] }),
];

/** Each way an empty row is made, beside `row` or under `parent`. */
const MADE: Record<string, (row?: string, parent?: string) => Promise<void>> = {
  "New node": async (_row, parent = "n.root-a") => {
    await act(async () => void (await createTransientNode(parent, null)));
    await settle();
  },
  "Enter at the end": async (row = ROW) => {
    await edit(row, textOf(row)?.length ?? 0);
    await press("Enter");
  },
  "Enter at the start": async (row = ROW) => {
    await edit(row, 0);
    await press("Enter");
  },
  o: async (row = ROW) => {
    await select(row);
    await press("o");
  },
  "Shift+O": async (row = ROW) => {
    await select(row);
    await press("O", { shiftKey: true });
  },
};
const LEFT: Record<string, () => Promise<void>> = {
  "another row": () => edit("n.root-c", 0),
  "one Escape": () => press("Escape"),
  "another page": () => act(async () => outlineProjection.leave()),
};

describe("the outline's rows", () => {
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

  beforeEach(async () => {
    resetOutlineStore();
    useUiStore.setState({ toasts: [] });
    useGraphStore.getState().hydrateFromWire(rankedFixture(), 1, "fixtures");
    await store().expandAllInScope();
    container = dom.document.createElement("div") as unknown as HTMLElement;
    dom.document.body.appendChild(container as unknown as never);
    root = createRoot(container);
    await act(async () => root.render(<ForestOutline />));
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  describe.each(Object.entries(MADE))("made by %s", (_made, make) => {
    it.each(Object.entries(LEFT))("goes with %s", async (_left, leave) => {
      const before = ids();
      await make();
      expect(ids()).toHaveLength(before.length + 1);
      await leave();
      await vi.waitFor(() => expect(ids()).toEqual(before));
    });
  });

  describe.each(Object.entries(MADE))("made by %s where kb fills a field of it", (_made, make) => {
    it.each([["Backspace", () => press("Backspace")] as const, ...Object.entries(LEFT)])(
      "leaves nothing in Trash with %s",
      async (left, leave) => {
        const nodes = withTrash([...rankedFixture(), ...project], true);
        await act(async () => useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures"));
        await store().expandAllInScope();
        const before = ids();
        await make("n.job", "n.project");
        const made = present(
          ids().find((id) => !before.includes(id)),
          "the new row",
        );
        expect(outlineNodes().get(made)?.props[FOR]).toEqual([{ t: "str", v: "ACME" }]);
        // Enter at the start leaves the caret in the row it was pressed in.
        if (left === "Backspace") await edit(made, 0);
        await leave();
        await vi.waitFor(() =>
          expect(outlineNodes().get("n.project")?.children).toEqual(["n.job"]),
        );
        expect(inTrash()).toEqual([]);
        expect(ids()).toEqual(before);
      },
    );
  });

  it("leaves the row it was opened from selected, for one Escape", async () => {
    await edit("n.root-c", textOf("n.root-c")?.length ?? 0);
    await press("Enter");
    expect(store().activeNodeId).not.toBe("n.root-c");
    await press("Escape");
    expect(store()).toMatchObject({ activeNodeId: null, selectedNodeId: "n.root-c" });
  });

  it("is no row with words in it, which Escape selects", async () => {
    await edit("n.root-c", 0);
    await press("Escape");
    expect(store()).toMatchObject({ activeNodeId: null, selectedNodeId: "n.root-c" });
    expect(ids()).toContain("n.root-c");
  });

  it("stays while the keyboard is on something drawn for it", async () => {
    await MADE["Enter at the end"]?.();
    const made = present(store().activeNodeId, "the new row");
    await act(async () => releaseOutlineKeyboard(made));
    await settle();
    expect(ids()).toContain(made);
    // Then left for another row, it goes.
    await edit("n.root-c", 0);
    await vi.waitFor(() => expect(ids()).not.toContain(made));
  });

  it("is a step an undo and a redo go on past, without a word", async () => {
    const before = ids();
    await edit(ROW, textOf(ROW)?.length ?? 0);
    await act(async () => void (await mutations.setNodeText("n.root-a", "earlier")));
    await press("Enter");
    await edit("n.root-c", 0);
    await vi.waitFor(() => expect(ids()).toEqual(before));
    await act(async () => void (await mutations.undo()));
    await settle();
    expect(textOf("n.root-a")).not.toBe("earlier");
    await act(async () => void (await mutations.redo()));
    await settle();
    expect(textOf("n.root-a")).toBe("earlier");
    expect(ids()).toEqual(before);
    expect(useUiStore.getState().toasts).toEqual([]);
  });

  it("restores the words in the blank before putting back the row deleted below it", async () => {
    const before = rows();
    await MADE["Enter at the start"]?.();
    const made = present(store().getPreviousVisibleInstance(keyOf(ROW))?.nodeId, "the new row");
    await edit(made, 0);
    await act(async () => void (await mutations.setNodeText(made, "words")));
    await act(async () => void (await mutations.deleteNode(ROW)));
    await act(async () => void (await mutations.setNodeText(made, "")));
    await edit("n.root-c", 0);
    await vi.waitFor(() => expect(rows()).toEqual(before?.filter((id) => id !== ROW)));
    await act(async () => void (await mutations.undo()));
    await settle();
    expect(textOf(made)).toBe("words");
    expect(rows()).not.toContain(ROW);
    await act(async () => void (await mutations.undo()));
    expect(store().getPreviousVisibleInstance(keyOf(ROW))?.nodeId).toBe(made);
    await act(async () => void (await mutations.undo()));
    await act(async () => void (await mutations.undo()));
    expect(rows()).toEqual(before);
  });

  it("Enter at the start leaves the row all it is, and the caret in it", async () => {
    const { text, children } = present(outlineNodes().get("n.root-a"), "root a");
    await edit("n.root-a", 0);
    await press("Enter");
    expect(outlineNodes().get("n.root-a")).toMatchObject({ text, children });
    expect(store().activeNodeId).toBe("n.root-a");
    const above = store().getPreviousVisibleInstance(keyOf("n.root-a"));
    expect(textOf(above?.nodeId ?? "")).toBe("");
  });

  it("shows the child moved back under a blank by undo", async () => {
    await edit(ROW, 0);
    await press("Enter");
    const blank = present(store().getPreviousVisibleInstance(keyOf(ROW))?.nodeId, "the new row");
    await press("Tab");
    expect(outlineNodes().get(ROW)?.parentId).toBe(blank);
    await press("Tab", { shiftKey: true });
    await press("Escape");
    expect(outlineNodes().has(blank)).toBe(false);
    await act(async () => void (await mutations.undo()));
    await settle();
    expect(outlineNodes().get(ROW)?.parentId).toBe(blank);
    expect(
      store()
        .getVisibleInstances()
        .map((row) => row.nodeId),
    ).toContain(ROW);
  });

  it.each(["undo", "leave"])(
    "a second Enter replaces the blank in the same step (%s)",
    async (end) => {
      const before = ids();
      await edit(ROW, textOf(ROW)?.length ?? 0);
      await act(async () => void (await mutations.setNodeText("n.root-a", "earlier")));
      await press("Enter");
      await press("Enter");
      const blank = present(store().activeNodeId, "the second blank");
      expect(ids()).toEqual([...before, blank].toSorted());
      if (end === "leave") await press("Escape");
      await act(async () => void (await mutations.undo()));
      await settle();
      expect(ids()).toEqual(before);
      expect(textOf("n.root-a") === "earlier").toBe(end === "undo");
      await act(async () => void (await mutations.redo()));
      await settle();
      expect(ids()).toEqual(end === "undo" ? [...before, blank].toSorted() : before);
      expect(textOf("n.root-a")).toBe("earlier");
      expect(useUiStore.getState().toasts).toEqual([]);
    },
  );

  it("Enter in an empty last row under a row moves it out a level", async () => {
    const parent = present(outlineNodes().get("n.child-a2"), "a row under root a");
    const last = present(parent.children.at(-1), "its last row");
    await edit(last, textOf(last)?.length ?? 0);
    await press("Enter");
    const made = present(store().activeNodeId, "the new row");
    expect(outlineNodes().get(made)?.parentId).toBe(parent.id);
    await press("Enter");
    expect(store().activeNodeId).toBe(made);
    expect(outlineNodes().get(made)?.parentId).toBe("n.root-a");
    expect(outlineNodes().get(parent.id)?.children).toEqual(parent.children);
    // At the page's own level there is nowhere further out: Enter goes on down the page.
    await press("Enter");
    await press("Enter");
    expect(outlineNodes().get(store().activeNodeId ?? "")?.parentId).toBe(
      outlineNodes().get("n.root-a")?.parentId,
    );
  });

  describe.each([
    ["deleted", false],
    ["put in Trash", true],
  ])("the selection, once its rows are %s", (_, kept) => {
    beforeEach(async () => {
      const nodes = withTrash(rankedFixture(), kept);
      await act(async () => useGraphStore.getState().hydrateFromWire(nodes, 1, "fixtures"));
      await store().expandAllInScope();
    });
    const beside = (id: string) => ({
      before: store().getPreviousVisibleInstance(keyOf(id))?.nodeId,
      after: store().getNextVisibleInstance(keyOf(id))?.nodeId,
    });

    it("goes to the row before, whoever deleted them", async () => {
      const { before } = beside("n.root-b");
      await select("n.root-b");
      await press("Delete");
      expect(store().selectedNodeId).toBe(before);
      expect(useGraphStore.getState().wireNodes.some(({ id }) => id === "n.root-b")).toBe(kept);
      const next = beside(before ?? "").before;
      // The node menu, the slash menu and an agent write through no step of the selection's.
      await act(async () => void (await mutations.deleteNode(before ?? "")));
      expect(store().selectedNodeId).toBe(next);
    });

    it("goes to the row after them when nothing is before", async () => {
      const first = present(store().getVisibleInstances()[0], "the first row");
      await select(first.nodeId);
      const next = store()
        .getVisibleInstances()
        .find((row) => !row.instanceKey.startsWith(first.instanceKey));
      await act(async () => void (await mutations.deleteNode(first.nodeId)));
      expect(store().selectedNodeId).toBe(next?.nodeId);
    });
  });
});
