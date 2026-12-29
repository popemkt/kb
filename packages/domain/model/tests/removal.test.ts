/**
 * What a removal plans over a graph (`planRemoval`): who is asked what refers
 * to a node, and what a list a hand edit left wrong costs. What a delete
 * keeps is proven over every store backend (`trash-delete-contract.ts`).
 */
import { describe, expect, test } from "bun:test";
import {
  extensionNodeId,
  IndexedNodes,
  pinnedRefIds,
  pinnedRefIdsFor,
  planRemoval,
  SYSTEM_IDS,
  type KbNode,
  type NodeId,
} from "@kb/model";

const AT = "2026-03-04T12:00:00.000Z";
const node = (id: NodeId, over: Partial<KbNode> = {}): KbNode => ({
  id,
  text: "",
  props: {},
  children: [],
  createdAt: AT,
  updatedAt: AT,
  ...over,
});

/** A store with a Trash, switched on or off, and `nodes` beside it. */
const store = (on: boolean, ...nodes: KbNode[]) =>
  IndexedNodes.of([
    node(SYSTEM_IDS.trash),
    node(extensionNodeId("core"), {
      props: { [SYSTEM_IDS.trashEnabledField]: [{ t: "bool", v: on }] },
    }),
    ...nodes,
  ]);

/** Remove `id`, and whose referrers were asked for. */
function removed(nodes: IndexedNodes, id: NodeId, by: readonly NodeId[] = []) {
  const asked: NodeId[] = [];
  const referrersOf = (of: NodeId) => {
    asked.push(of);
    return by;
  };
  return {
    ...planRemoval(nodes, id, { going: new Map([[id, undefined]]), referrersOf }, AT),
    asked,
  };
}

describe("a removal", () => {
  test("asks who refers to a node only where that alone would keep it", () => {
    const nodes = [node("n-empty"), node("n-text", { text: "words" }), node("sys.seat")];
    expect(removed(store(true, ...nodes), "n-empty").asked).toEqual(["n-empty"]);
    expect(removed(store(true, ...nodes), "n-text").asked).toEqual([]);
    expect(removed(store(true, ...nodes), "sys.seat").asked).toEqual([]);
    expect(removed(store(false, ...nodes), "n-empty").asked).toEqual([]);
  });

  test("is not held back by a node's word about itself", () => {
    expect(removed(store(true, node("n-empty")), "n-empty", ["n-empty"]).outcome).toBe("deleted");
    expect(removed(store(true, node("n-empty")), "n-empty", ["n-by"]).outcome).toBe("trashed");
  });

  test("takes a node that is gone off the list that still names it", () => {
    for (const on of [true, false]) {
      const nodes = store(on, node("n-list", { text: "a list", children: ["n-gone", "n-kid"] }));
      expect(removed(nodes, "n-gone")).toMatchObject({
        outcome: "absent",
        written: ["n-list"],
        deletes: [],
      });
      expect(nodes.get("n-list")?.children).toEqual(["n-kid"]);
      expect(removed(nodes, "n-gone").written).toEqual([]);
    }
  });

  test("of Trash, or of what holds it, is planned as a delete, which the commit refuses", () => {
    const holder = node("n-holder", { text: "holds Trash", children: [SYSTEM_IDS.trash] });
    for (const id of [SYSTEM_IDS.trash, holder.id])
      expect(removed(store(true, holder), id)).toMatchObject({
        outcome: "deleted",
        deletes: expect.arrayContaining([SYSTEM_IDS.trash]),
      });
  });

  test("takes a pin with its node, also out of a list in Trash, which pins nothing", () => {
    const pin = node("pin", {
      props: { [SYSTEM_IDS.refTargetField]: [{ t: "ref", v: "n-pinned" }] },
    });
    const list = node(SYSTEM_IDS.pinnedRoot, { text: "Pinned", children: ["pin"] });
    const listed = store(false, node("n-pinned", { text: "words" }), pin, list);
    expect(pinnedRefIds(listed)).toEqual(["pin"]);
    expect(pinnedRefIdsFor(listed, "n-pinned")).toEqual(["pin"]);

    const trashed = IndexedNodes.of([
      node(SYSTEM_IDS.trash, { children: [SYSTEM_IDS.pinnedRoot] }),
      node("n-pinned", { text: "words" }),
      pin,
      list,
    ]);
    expect(pinnedRefIds(trashed)).toEqual([]);
    expect(pinnedRefIdsFor(trashed, "n-pinned")).toEqual([]);
    expect(removed(trashed, "n-pinned").deletes).toEqual(["n-pinned", "pin"]);
  });
});
