import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { fixtureGraph } from "@/api/fixture-graph";
import {
  canvasInstanceKey,
  childInstanceKey,
  instanceAncestorIds,
  isOpenReference,
  isProjectedInstance,
  isProjectedRow,
  mayBeInHost,
  outlineHostOfPane,
  outlineInstanceKey,
  MAIN_OUTLINE_HOST,
  openReferenceKey,
  pageTitleInstanceKey,
  parentInstanceKey,
  placeOfInstance,
  projectedRowKey,
  projectedRowOf,
  syncUiPlugins,
} from "@kb/ui-sdk";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { syncPagePlugins } from "@/test-support/page-plugins";
import { outlineNodes, useOutlineStore } from "@kb/outline-ui";
import { outlineUiPlugin } from "@/test-support/outline-plugin";

// The outline runs as the app boots it: its frame views provided, and the
// store's row walk wired to them.
beforeAll(() => syncPagePlugins([outlineUiPlugin]));
afterAll(() => syncUiPlugins([]));

function seed() {
  resetOutlineStore();
  useGraphStore.getState().hydrateFromWire(fixtureGraph.nodes, fixtureGraph.rev, "fixtures");
}

describe("render-instance identity", () => {
  beforeEach(seed);

  it("builds distinct keys for outline vs query-result instances", () => {
    const nodes = outlineNodes();
    const treeKey = outlineInstanceKey("n.root-a", nodes);
    const refKey = projectedRowKey("n.q1", "n.root-a");
    expect(treeKey).toBe("tree/n.root-a");
    expect(refKey).toBe("ref:row:n.q1/n.root-a");
    expect(treeKey).not.toBe(refKey);
    expect(childInstanceKey(treeKey, "n.child-a1")).toBe("tree/n.root-a/n.child-a1");
  });

  it("reads query-result-ness from the key: the result row, not its descendants", () => {
    const result = projectedRowKey("n.q1", "n.root-a");
    const nested = childInstanceKey(result, "n.child-a1");
    const tree = outlineInstanceKey("n.root-a", outlineNodes());
    expect(isProjectedRow(result)).toBe(true);
    expect(isProjectedRow(nested)).toBe(false);
    expect(isProjectedRow(tree)).toBe(false);
    // …but the whole projected subtree is inside the query's results.
    expect(isProjectedInstance(result)).toBe(true);
    expect(isProjectedInstance(nested)).toBe(true);
    expect(isProjectedInstance(tree)).toBe(false);
  });

  it("a node on a canvas is a projected instance, one per projection, which activation accepts", () => {
    const flat = canvasInstanceKey("2d", "card", "n.root-a");
    const deep = canvasInstanceKey("3d", "card", "n.root-a");
    expect(flat).not.toBe(deep);
    expect(isProjectedInstance(flat)).toBe(true);
    expect(isProjectedRow(flat)).toBe(false);
    useOutlineStore.getState().activateNode("n.root-a", 0, deep);
    expect(useOutlineStore.getState().activeInstanceKey).toBe(deep);
    expect(useOutlineStore.getState().activeNodeId).toBe("n.root-a");
  });

  it("activate binds editing to one instance when the same nodeId appears twice", () => {
    const treeKey = "tree/n.root-a";
    const refKey = projectedRowKey("n.q1", "n.root-a");

    useOutlineStore.getState().activateNode("n.root-a", 2, treeKey);
    let s = useOutlineStore.getState();
    expect(s.activeNodeId).toBe("n.root-a");
    expect(s.activeInstanceKey).toBe(treeKey);

    // Real-instance match
    expect(s.activeNodeId === "n.root-a" && s.activeInstanceKey === treeKey).toBe(true);
    // Referenced-instance must NOT match
    expect(s.activeNodeId === "n.root-a" && s.activeInstanceKey === refKey).toBe(false);

    useOutlineStore.getState().activateNode("n.root-a", 0, refKey);
    s = useOutlineStore.getState();
    expect(s.activeInstanceKey).toBe(refKey);
    expect(s.activeNodeId === "n.root-a" && s.activeInstanceKey === treeKey).toBe(false);
  });
});

describe("parentInstanceKey", () => {
  it("is what a row is drawn under: its parent row, or its host at the top", () => {
    expect(parentInstanceKey("tree/n.root-a/n.child-a1")).toBe("tree/n.root-a");
    expect(parentInstanceKey("tree/n.root-a")).toBe("tree");
    const result = projectedRowKey("n.q", "n.root-b");
    expect(parentInstanceKey(childInstanceKey(result, "n.ref"))).toBe(result);
  });

  it("is null where the row's place is computed, not a child edge", () => {
    expect(parentInstanceKey(projectedRowKey("n.q", "n.root-b"))).toBeNull();
    expect(parentInstanceKey(canvasInstanceKey("2d", "card", "n.root-a"))).toBeNull();
    expect(parentInstanceKey(pageTitleInstanceKey("n.root-a", MAIN_OUTLINE_HOST))).toBeNull();
  });
});

describe("placeOfInstance", () => {
  it("is a tree row's path from the workspace root, whichever pane draws it", () => {
    expect(placeOfInstance("tree/n.root-a/n.child-a1")).toBe("tree/n.root-a/n.child-a1");
    expect(placeOfInstance("pane:p2/n.root-a/n.child-a1")).toBe("tree/n.root-a/n.child-a1");
  });

  it("is another for a reference opened in place than for the same node as a query's result", () => {
    const [reference, result] = [openReferenceKey("n.q", "n.a"), projectedRowKey("n.q", "n.a")];
    expect(placeOfInstance(reference)).toBe(reference);
    expect(reference).not.toBe(result);
    // Both are projected rows of the one source.
    expect(projectedRowOf(reference)).toEqual(projectedRowOf(result));
    const child = childInstanceKey(reference, "n.b");
    expect([reference, child].map(isProjectedRow)).toEqual([true, false]);
    expect([reference, child, result].map(isOpenReference)).toEqual([true, false, false]);
    expect(instanceAncestorIds(child)).toEqual(["n.q", "n.a"]);
  });

  it("is a projected row's own key, and a row's under one", () => {
    const result = projectedRowKey("n.q", "n.root-b");
    expect(placeOfInstance(result)).toBe(result);
    expect(placeOfInstance(childInstanceKey(result, "n.ref"))).toBe(
      childInstanceKey(result, "n.ref"),
    );
  });
});

describe("mayBeInHost", () => {
  const OTHER = outlineHostOfPane("p2");

  it("tells a pane's own row and title from another pane's", () => {
    expect(mayBeInHost(childInstanceKey(MAIN_OUTLINE_HOST, "n.a"), "n.a", MAIN_OUTLINE_HOST)).toBe(
      true,
    );
    expect(mayBeInHost(childInstanceKey(OTHER, "n.a"), "n.a", MAIN_OUTLINE_HOST)).toBe(false);
    expect(
      mayBeInHost(pageTitleInstanceKey("n.a", MAIN_OUTLINE_HOST), "n.a", MAIN_OUTLINE_HOST),
    ).toBe(true);
    expect(mayBeInHost(pageTitleInstanceKey("n.a", OTHER), "n.a", MAIN_OUTLINE_HOST)).toBe(false);
  });

  it("cannot rule out a projected row or a canvas card, whose key names no host", () => {
    expect(mayBeInHost(projectedRowKey("q.source", "n.a"), "n.a", OTHER)).toBe(true);
    expect(mayBeInHost(canvasInstanceKey("2d", "card.1", "n.a"), "n.a", OTHER)).toBe(true);
  });
});
