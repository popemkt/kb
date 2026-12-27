import { beforeAll, afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { present } from "@kb/model";
import { fixtureGraph } from "@/api/fixture-graph";
import { outlineInstanceKey, syncUiPlugins, WORKSPACE_ROOT_ID } from "@kb/ui-sdk";
import { resetOutlineStore, rowClosed, rowKey } from "@/test-support/outline-store";
import { useUiStore } from "@/stores/ui.store";
import { useGraphStore } from "@/stores/graph.store";
import { pageGraph } from "@/stores/graph-read";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { outlineNodes, setOutlineHost, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";

// The outline runs as the app boots it: its frame views provided, and the
// store's row walk wired to them.
beforeAll(() => syncPagePlugins([outlineUiPlugin]));
afterAll(() => syncUiPlugins([]));

function seed() {
  useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, fixtureGraph.rev, "fixtures");
}

const wire = (id: string, text: string) => ({
  id,
  text,
  props: {},
  children: [],
  createdAt: "2026-08-08T00:00:00.000Z",
  updatedAt: "2026-08-08T00:00:00.000Z",
});

/** The main pane's outline on screen, until the answer is called. */
function mountMainOutline(): () => void {
  setOutlineHost("tree", { root: null, chain: [], open: null });
  return () => setOutlineHost("tree", null);
}

/** A row under a field definition: in the graph, and in no row of home. */
function underField(): void {
  const field = present(
    useGraphStore.getState().wireNodes.find((n) => n.id === "field.status"),
    "field.status",
  );
  useGraphStore
    .getState()
    .applyTx([{ ...field, children: ["n.under-field"] }, wire("n.under-field", "hidden")], [], {
      rev: 2,
    });
}

/** Every notification any reader of the outline can get, as what it then sees. */
function watch(look: () => void): () => void {
  const offs = [
    useGraphStore.subscribe(look),
    useOutlineStore.subscribe(look),
    pageGraph.subscribe(look),
  ];
  return () => {
    for (const off of offs) off();
  };
}

describe("outline store (WireNode adaptation)", () => {
  beforeEach(() => {
    resetOutlineStore();
    useUiStore.setState({ toasts: [] });
  });

  it("hydrates forest roots under virtual workspace root (id-sorted)", () => {
    seed();
    const root = present(outlineNodes().get(WORKSPACE_ROOT_ID), "workspace root");
    expect(root.children).toEqual([
      "lens.all-mentions",
      "n.root-a",
      "n.root-b",
      "n.root-c",
      "tag.todo",
    ]);
    expect(root.children).not.toContain("sys.tag");
    // A field is scaffolding; a tag is a root like any node.
    expect(root.children).not.toContain("field.status");
  });

  it("preserves ordered children arrays (no fractional order)", () => {
    seed();
    const a = present(outlineNodes().get("n.root-a"), "n.root-a");
    expect(a.children).toEqual(["n.child-a1", "n.child-a2"]);
    expect(a).not.toHaveProperty("order");
  });

  it("resolves tags from sys.f.type refs", () => {
    seed();
    const a = present(outlineNodes().get("n.root-a"), "n.root-a");
    expect(a.tags).toEqual([
      { id: "tag.todo", name: "todo", state: "live", color: expect.any(String) },
    ]);
  });

  it("keeps the object of every node a transaction did not change", () => {
    seed();
    const before = outlineNodes();
    const target = present(
      fixtureGraph.nodes.find((n) => n.id === "n.child-a1"),
      "n.child-a1",
    );
    useGraphStore.getState().applyTx([{ ...target, text: "renamed" }], [], { rev: 2 });
    const after = outlineNodes();
    expect(after).not.toBe(before);
    expect(after.get("n.child-a1")).not.toBe(before.get("n.child-a1"));
    expect(after.get("n.child-a1")?.text).toBe("renamed");
    const changed = [...after.keys()].filter((id) => after.get(id) !== before.get(id));
    expect(changed).toEqual(["n.child-a1"]);

    // Expansion replaces no node: open or closed is the row's place's.
    useOutlineStore.getState().toggleCollapse(outlineInstanceKey("n.root-a", after));
    expect(outlineNodes()).toBe(after);
    expect(rowClosed("n.root-a")).toBe(false);
  });

  it("activate / select / deactivate", () => {
    seed();
    useOutlineStore.getState().activateNode("n.root-a", 3);
    expect(useOutlineStore.getState().activeNodeId).toBe("n.root-a");
    expect(useOutlineStore.getState().pendingCaret).toMatchObject({ at: 3 });
    useOutlineStore.getState().selectNode("n.root-b");
    expect(useOutlineStore.getState().selectedNodeId).toBe("n.root-b");
    expect(useOutlineStore.getState().activeNodeId).toBeNull();
    useOutlineStore.getState().deactivateNode();
    expect(useOutlineStore.getState().activeNodeId).toBeNull();
  });

  it("FocusRegistry reveals ancestors before activating a hidden child", () => {
    seed();
    useOutlineStore.getState().activateNode("n.grandchild", 0);
    const state = useOutlineStore.getState();
    expect(state.getVisibleNodes()).toContain("n.grandchild");
    expect(state.activeNodeId).toBe("n.grandchild");
    expect(state.pendingCaret).toMatchObject({ at: 0 });
  });

  it("FocusRegistry refuses a target outside the current visible root", () => {
    seed();
    useGraphStore.getState().zoomTo("n.root-b");
    useOutlineStore.getState().activateNode("n.child-a1", 0);
    expect(useOutlineStore.getState().activeNodeId).toBeNull();
    expect(useOutlineStore.getState().pendingCaret).toBeNull();
  });

  it("defaults expandable nodes collapsed; visible list shows roots only", () => {
    seed();
    expect(rowClosed("n.root-a")).toBe(true);
    expect(useOutlineStore.getState().getVisibleNodes()).toEqual([
      "lens.all-mentions",
      "n.root-a",
      "n.root-b",
      "n.root-c",
      "tag.todo",
    ]);
  });

  it("toggleCollapse expands to show direct children (nested stay collapsed)", () => {
    seed();
    useOutlineStore.getState().toggleCollapse(rowKey("n.root-a"));
    expect(useOutlineStore.getState().getVisibleNodes()).toEqual([
      "lens.all-mentions",
      "n.root-a",
      "n.child-a1",
      "n.child-a2",
      "n.root-b",
      "n.root-c",
      "tag.todo",
    ]);
    useOutlineStore.getState().toggleCollapse(rowKey("n.root-a"));
    expect(useOutlineStore.getState().getVisibleNodes()).toEqual([
      "lens.all-mentions",
      "n.root-a",
      "n.root-b",
      "n.root-c",
      "tag.todo",
    ]);
  });

  it("defaults field-only expandable nodes collapsed", () => {
    seed();
    expect(rowClosed("n.root-b")).toBe(true);
  });

  it("toggleCollapse expands field-only nodes", () => {
    seed();
    useOutlineStore.getState().toggleCollapse(rowKey("n.root-b"));
    expect(rowClosed("n.root-b")).toBe(false);
  });

  it("does nothing when toggling a leaf without fields or children", () => {
    seed();
    useOutlineStore.getState().toggleCollapse(rowKey("n.root-c"));
    expect(rowClosed("n.root-c")).toBe(false);
  });

  it("expandAllInScope expands every expandable node in the forest", async () => {
    seed();
    await useOutlineStore.getState().expandAllInScope();
    expect(rowClosed("n.root-a")).toBe(false);
    expect(rowClosed("n.root-b")).toBe(false);
    expect(rowClosed("n.child-a2")).toBe(false);
  });

  it("collapseAllInScope collapses expandable nodes in the current scope", async () => {
    seed();
    await useOutlineStore.getState().expandAllInScope();
    await useOutlineStore.getState().collapseAllInScope();
    expect(rowClosed("n.root-a")).toBe(true);
    expect(rowClosed("n.root-b")).toBe(true);
  });

  it("expand/collapse all respects zoomed subtree scope", async () => {
    seed();
    useGraphStore.getState().zoomTo("n.root-a");
    await useOutlineStore.getState().expandAllInScope();
    expect(rowClosed("n.root-a")).toBe(true);
    expect(rowClosed("n.child-a1")).toBe(false);
    expect(rowClosed("n.root-b")).toBe(true);
  });

  it("a page opens with nothing selected, and the arrows go on from the row left", () => {
    seed();
    useOutlineStore.getState().selectNode("n.root-b");
    useGraphStore.getState().zoomTo("n.root-a");
    expect(useOutlineStore.getState().selectedNodeId).toBeNull();
    useGraphStore.getState().zoomHome();
    expect(useOutlineStore.getState().selectedNodeId).toBeNull();
    expect(useOutlineStore.getState().restingKey).toBe(rowKey("n.root-b"));
  });

  it("zoomTo shows the root's breadcrumbs, and home none", () => {
    seed();
    useGraphStore.getState().zoomTo("n.root-a");
    expect(useOutlineStore.getState().getBreadcrumbs()).toEqual([
      { id: "n.root-a", text: "Ship kb ui shell" },
    ]);
    useGraphStore.getState().zoomHome();
    expect(useOutlineStore.getState().getBreadcrumbs()).toEqual([]);
  });

  it("getPrevious / getNext respect collapsed subtrees", () => {
    seed();
    useOutlineStore.getState().toggleCollapse(rowKey("n.root-a"));
    const s = useOutlineStore.getState();
    const aKey = outlineInstanceKey("n.root-a", outlineNodes());
    const bKey = outlineInstanceKey("n.root-b", outlineNodes());
    expect(present(s.getNextVisibleInstance(aKey), "next of n.root-a").nodeId).toBe("n.child-a1");
    expect(present(s.getPreviousVisibleInstance(bKey), "prev of n.root-b").nodeId).toBe(
      "n.child-a2",
    );
  });

  describe("applyTx (WS delta seam)", () => {
    it("projects an upserted node under the workspace root", () => {
      seed();
      useGraphStore.getState().applyTx([wire("n.new", "fresh node")], [], { rev: 2 });
      expect(outlineNodes().get("n.new")?.text).toBe("fresh node");
      const root = present(outlineNodes().get(WORKSPACE_ROOT_ID), "workspace root");
      expect(root.children).toContain("n.new");
    });

    it("updates existing node text in place", () => {
      seed();
      const cur = present(
        useGraphStore.getState().wireNodes.find((n) => n.id === "n.root-b"),
        "n.root-b wire",
      );
      useGraphStore.getState().applyTx([{ ...cur, text: "renamed" }], [], { rev: 2 });
      expect(outlineNodes().get("n.root-b")?.text).toBe("renamed");
    });

    it("deletes nodes", () => {
      seed();
      useGraphStore.getState().applyTx([], ["n.root-c"], { rev: 2 });
      expect(outlineNodes().has("n.root-c")).toBe(false);
      const root = present(outlineNodes().get(WORKSPACE_ROOT_ID), "workspace root");
      expect(root.children).not.toContain("n.root-c");
    });

    it("preserves collapse state across deltas", () => {
      seed();
      useOutlineStore.getState().toggleCollapse(rowKey("n.root-a"));
      expect(rowClosed("n.root-a")).toBe(false);
      useGraphStore.getState().applyTx([wire("n.new", "x")], [], { rev: 2 });
      expect(rowClosed("n.root-a")).toBe(false);
    });

    it("preserves zoom + selection when targets survive", () => {
      seed();
      useGraphStore.getState().zoomTo("n.root-a");
      useOutlineStore.getState().selectNode("n.child-a1");
      useGraphStore.getState().applyTx([wire("n.new", "x")], [], { rev: 2 });
      const s = useOutlineStore.getState();
      const graph = useGraphStore.getState();
      expect(graph.rootNodeId).toBe("n.root-a");
      expect(s.selectedNodeId).toBe("n.child-a1");
    });

    it("drops the selection when the zoomed node is deleted", () => {
      seed();
      useGraphStore.getState().zoomTo("n.root-a");
      useOutlineStore.getState().selectNode("n.child-a1");
      useGraphStore.getState().applyTx([], ["n.root-a", "n.child-a1", "n.child-a2"], { rev: 2 });
      expect(useOutlineStore.getState().selectedNodeId).toBeNull();
    });
  });

  describe("what a reader can see during a move", () => {
    it("never the graph beside rows of another snapshot: the rows are read from it", () => {
      seed();
      const seen: boolean[] = [];
      const stop = watch(() => {
        const inGraph = useGraphStore.getState().wireNodes.some((n) => n.id === "n.new");
        seen.push(inGraph === outlineNodes().has("n.new"));
      });
      useGraphStore.getState().applyTx([wire("n.new", "x")], [], { rev: 2 });
      useGraphStore.getState().applyTx([], ["n.new"], { rev: 3 });
      stop();
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every(Boolean)).toBe(true);
    });

    it("never a focus on a row the graph it is seen with does not show", () => {
      seed();
      useOutlineStore.getState().selectNode("n.root-c");
      const seen: boolean[] = [];
      const stop = watch(() => {
        const { selectedNodeId } = useOutlineStore.getState();
        seen.push(selectedNodeId === null || outlineNodes().has(selectedNodeId));
      });
      useGraphStore.getState().applyTx([], ["n.root-c"], { rev: 2 });
      stop();
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every(Boolean)).toBe(true);
      expect(useOutlineStore.getState().selectedNodeId).toBe("n.root-b");
    });

    it("a zoom lets go of the selection before the root moves: never the new root with the old one", () => {
      seed();
      useOutlineStore.getState().selectNode("n.root-c");
      const seen: Array<[string, string | null]> = [];
      const stop = watch(() =>
        seen.push([useGraphStore.getState().rootNodeId, useOutlineStore.getState().selectedNodeId]),
      );
      useGraphStore.getState().zoomTo("n.root-a");
      stop();
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every(([, selected]) => selected === null)).toBe(true);
      expect(seen.at(-1)).toEqual(["n.root-a", null]);
    });

    it("a jump out of the zoom edits the row only once the page is home and the row shows", () => {
      // The jump scrolls its row into view after paint; there is no paint here.
      vi.stubGlobal("requestAnimationFrame", () => 0);
      seed();
      const unmount = mountMainOutline();
      useGraphStore.getState().zoomTo("n.root-b");
      const seen: Array<[string, string | null, boolean]> = [];
      const stop = watch(() => {
        const outline = useOutlineStore.getState();
        seen.push([
          useGraphStore.getState().rootNodeId,
          outline.activeNodeId,
          !rowClosed("n.child-a2"),
        ]);
      });
      useOutlineStore.getState().jumpToNode("n.grandchild");
      stop();
      unmount();
      vi.unstubAllGlobals();
      expect(seen.length).toBeGreaterThan(0);
      for (const [root, active, open] of seen) {
        if (active !== null)
          expect([root, active, open]).toEqual([WORKSPACE_ROOT_ID, "n.grandchild", true]);
      }
      expect(seen.at(-1)).toEqual([WORKSPACE_ROOT_ID, "n.grandchild", true]);
    });

    it("a jump to a row neither the page nor home shows edits it in its parent's page", () => {
      vi.stubGlobal("requestAnimationFrame", () => 0);
      seed();
      const unmount = mountMainOutline();
      underField();
      useGraphStore.getState().zoomTo("n.root-b");
      useOutlineStore.getState().jumpToNode("n.under-field");
      unmount();
      vi.unstubAllGlobals();
      expect(useGraphStore.getState().rootNodeId).toBe("field.status");
      expect(useOutlineStore.getState().activeNodeId).toBe("n.under-field");
      expect(useUiStore.getState().toasts).toEqual([]);
    });

    it("a jump from a page with no outline waits for the one it opens to edit the row", () => {
      vi.stubGlobal("requestAnimationFrame", () => 0);
      seed();
      underField();
      useOutlineStore.getState().jumpToNode("n.under-field");
      expect(useGraphStore.getState().rootNodeId).toBe("field.status");
      expect(useOutlineStore.getState().activeNodeId).toBeNull();
      mountMainOutline()();
      vi.unstubAllGlobals();
      expect(useOutlineStore.getState().activeNodeId).toBe("n.under-field");
    });

    it("a jump to the row being edited, in another outline, leaves the page and the row as they are", () => {
      vi.stubGlobal("requestAnimationFrame", () => 0);
      seed();
      useGraphStore.getState().zoomTo("n.root-b");
      // An outline open in another pane, rooted at `n.root-a`, edits a row the
      // reader just minted there, still empty.
      setOutlineHost("pane:p2", { root: "n.root-a", chain: [], open: null });
      const rootA = present(
        useGraphStore.getState().wireNodes.find((n) => n.id === "n.root-a"),
        "n.root-a",
      );
      useGraphStore
        .getState()
        .applyTx(
          [{ ...rootA, children: [...rootA.children, "n.fresh"] }, wire("n.fresh", "")],
          [],
          { rev: 2 },
        );
      useOutlineStore.getState().markTransient("n.fresh");
      const key = outlineInstanceKey("n.fresh", outlineNodes(), "pane:p2");
      useOutlineStore.getState().activateNode("n.fresh", 0, key);
      expect(useOutlineStore.getState().activeInstanceKey).toBe(key);

      useOutlineStore.getState().jumpToNode("n.fresh");
      setOutlineHost("pane:p2", null);
      vi.unstubAllGlobals();
      expect(useGraphStore.getState().rootNodeId).toBe("n.root-b");
      expect(useGraphStore.getState().wireNodes.some((n) => n.id === "n.fresh")).toBe(true);
      expect(useOutlineStore.getState().activeInstanceKey).toBe(key);
    });
  });

  it("a deleted row being edited takes its pending caret with it", () => {
    seed();
    useOutlineStore.getState().activateNode("n.root-c");
    expect(useOutlineStore.getState().pendingCaret).not.toBeNull();
    useGraphStore.getState().applyTx([], ["n.root-c"], { rev: 2 });
    expect(useOutlineStore.getState().activeNodeId).toBeNull();
    expect(useOutlineStore.getState().pendingCaret).toBeNull();
  });
});
