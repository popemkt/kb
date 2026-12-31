import { Predicate } from "effect";
import { describe, expect, it } from "vitest";
import type { WireNode } from "@kb/contracts";
import { SYSTEM_IDS, present, siblingSlots, viewOptionId, type PropValue } from "@kb/model";
import { wireToOutlineMap } from "@kb/ui-sdk";
import { fixtureGraph } from "@/api/fixture-graph";
import {
  frameViewIs,
  planDelete,
  planEditFrameView,
  planIndent,
  planInitializeProp,
  planInsertSibling,
  planMergeInto,
  planMove,
  planOutdent,
  planMoveToGroup,
  planReplaceField,
  planSetProp,
  planSplit,
  wayFrom,
  type BlockStays,
  type PlannedMutation,
} from "./plan.ts";

/** A plan that moves its block, not why the block stays. */
function planned(plan: PlannedMutation | BlockStays): PlannedMutation {
  if ("stays" in plan) throw new Error(`the block stays: ${plan.stays}`);
  return plan;
}

/** A split nothing refuses. */
const split = (...args: Parameters<typeof planSplit>): PlannedMutation =>
  present(planSplit(...args), "the split");

describe("outline action input builders", () => {
  it("split keeps the expanded-first-child decision in the UI", () => {
    expect(
      split(fixtureGraph.nodes, "n.root-a", 4, "new", {
        open: true,
      }).actions,
    ).toEqual([
      { id: "node.update", input: { id: "n.root-a", text: "Ship" } },
      {
        id: "node.add",
        input: { id: "new", text: " kb ui shell", parent: "n.root-a", position: 0 },
      },
    ]);
  });

  it("a split at the end of a row writes only the new row", () => {
    const text = fixtureGraph.nodes.find((node) => node.id === "n.root-b")?.text ?? "";
    expect(
      split(fixtureGraph.nodes, "n.root-b", text.length, "new", {
        open: false,
      }).actions.map((action) => action.id),
    ).toEqual(["node.add"]);
  });

  it("a split puts the new row right below its row, at the top level as under a parent", () => {
    const placed = (id: string) => split(fixtureGraph.nodes, id, "end", "new", { open: false });
    const roots = siblingSlots(fixtureGraph.nodes, null).map((n) => n.id);
    expect(roots.at(-1)).not.toBe("n.root-a");
    expect(placed("n.root-a").actions).toMatchObject([
      { id: "node.add", input: { parent: null, position: roots.indexOf("n.root-a") + 1 } },
    ]);
    expect(placed("n.child-a1").actions).toMatchObject([
      { id: "node.add", input: { parent: "n.root-a", position: 1 } },
    ]);
  });

  it("delete delegates cascade semantics to node.update", () => {
    expect(planDelete("n.root-a").actions).toEqual([
      { id: "node.delete", input: { id: "n.root-a" } },
    ]);
  });

  it("indent and parented move emit positions, not rewritten parents", () => {
    expect(planned(planIndent(fixtureGraph.nodes, ["n.child-a2"])).actions).toEqual([
      { id: "node.update", input: { id: "n.child-a2", parent: "n.child-a1", position: 0 } },
    ]);
    expect(present(planMove(fixtureGraph.nodes, ["n.child-a2"], "up"), "move").actions).toEqual([
      { id: "node.update", input: { id: "n.child-a2", position: 0 } },
    ]);
  });

  it("a block of siblings is planned as one write, each row placed after the one before it", () => {
    const roots = siblingSlots(fixtureGraph.nodes, null).map((n) => n.id);
    const block = ["n.root-b", "n.root-c"];
    // Under the sibling before it, after that sibling's children, in order.
    expect(planned(planIndent(fixtureGraph.nodes, block)).actions).toEqual([
      { id: "node.update", input: { id: "n.root-b", parent: "n.root-a", position: 2 } },
      { id: "node.update", input: { id: "n.root-c", parent: "n.root-a", position: 3 } },
    ]);
    // Up: each row takes the place of the sibling above, in order.
    const at = roots.filter((id) => id !== "n.root-b").indexOf("n.root-a");
    expect(present(planMove(fixtureGraph.nodes, block, "up"), "up").actions).toEqual([
      { id: "node.update", input: { id: "n.root-b", position: at } },
      { id: "node.update", input: { id: "n.root-c", position: at + 1 } },
    ]);
    // Out: after the parent, in order.
    const children = ["n.child-a1", "n.child-a2"];
    const after = roots.indexOf("n.root-a") + 1;
    expect(planned(planOutdent(fixtureGraph.nodes, children)).actions).toEqual([
      { id: "node.update", input: { id: "n.child-a1", parent: null, position: after } },
      { id: "node.update", input: { id: "n.child-a2", parent: null, position: after + 1 } },
    ]);
  });

  it("plans nothing for rows that are not one run of siblings", () => {
    expect(planIndent(fixtureGraph.nodes, ["n.child-a2", "n.root-b"])).toEqual({
      stays: "not-a-run",
    });
    expect(planMove(fixtureGraph.nodes, ["n.root-a", "n.root-c"], "down")).toBeNull();
  });

  it("says why a run of siblings stays: no row above it, or no parent", () => {
    expect(planIndent(fixtureGraph.nodes, ["n.child-a1", "n.child-a2"])).toEqual({
      stays: "no-row-above",
    });
    expect(planOutdent(fixtureGraph.nodes, ["n.root-b"])).toEqual({ stays: "no-parent" });
  });

  it("root inserts and moves send a position in the root group, never a rank", () => {
    const roots = siblingSlots(fixtureGraph.nodes, null).map((n) => n.id);
    const moved = present(planMove(fixtureGraph.nodes, ["n.root-b"], "up"), "root move").actions;
    // Before the visible root above it, counted over the whole root group.
    expect(moved).toEqual([
      {
        id: "node.update",
        input: {
          id: "n.root-b",
          position: roots.filter((id) => id !== "n.root-b").indexOf("n.root-a"),
        },
      },
    ]);
    const inserted = planInsertSibling(fixtureGraph.nodes, "n.root-a", "after", "new").actions;
    expect(inserted).toEqual([
      {
        id: "node.add",
        input: { id: "new", text: "", parent: null, position: roots.indexOf("n.root-a") + 1 },
      },
    ]);
  });

  it("merge is one action, so the commit takes or refuses it whole, and keeps UI focus metadata", () => {
    const merged = present(planMergeInto(fixtureGraph.nodes, "n.child-a2", "n.child-a1"), "merge");
    expect(merged.focusId).toBe("n.child-a1");
    expect(merged.actions).toEqual([
      { id: "node.merge", input: { id: "n.child-a2", into: "n.child-a1" } },
    ]);
  });

  it("replaces a property in one node.update: unset and set in the same transaction", () => {
    expect(
      planSetProp(
        fixtureGraph.nodes,
        "n.root-a",
        "field",
        { t: "str", v: "new" },
        { t: "str", v: "old" },
      ).actions,
    ).toEqual([
      {
        id: "node.update",
        input: {
          id: "n.root-a",
          unsetProps: [{ field: "field", value: { t: "str", v: "old" } }],
          setProps: [{ field: "field", value: { t: "str", v: "new" } }],
        },
      },
    ]);
  });
});

const ref = (v: string): PropValue => ({ t: "ref", v });
const wire = (id: string, props: WireNode["props"], children: string[] = []): WireNode => ({
  id,
  text: "",
  props,
  children,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

/** The parent a plan puts its row under, null where it names none; undefined for a row that stays. */
function intoOf(made: PlannedMutation | BlockStays | null): unknown {
  if (made === null || "stays" in made) return undefined;
  const input = made.actions[0]?.input;
  return Predicate.hasProperty(input, "parent") ? input.parent : null;
}

describe("the ways a row can go", () => {
  it("answers off the page's rows what each write's plan does", () => {
    const { nodes } = fixtureGraph;
    const rows = wireToOutlineMap(nodes);
    const went = { some: 0, none: 0 };
    for (const { id } of nodes) {
      const plans = {
        in: planIndent(nodes, [id]),
        out: planOutdent(nodes, [id]),
        up: planMove(nodes, [id], "up"),
        down: planMove(nodes, [id], "down"),
      };
      for (const way of ["in", "out", "up", "down"] as const) {
        const into = intoOf(plans[way]);
        expect(wayFrom(rows, id, way), `${id} ${way}`).toBe(into);
        went[into === undefined ? "none" : "some"] += 1;
      }
    }
    expect(went.some).toBeGreaterThan(4);
    expect(went.none).toBeGreaterThan(4);
  });
});

describe("giving a field a value", () => {
  const AT = "2026-11-21T00:00:00.000Z";
  const held = { t: "str", v: "held" } as const;
  const empty = { t: "str", v: "" } as const;
  const nodes: WireNode[] = [
    { id: "n.bare", text: "", props: {}, children: [], createdAt: AT, updatedAt: AT },
    {
      id: "n.held",
      text: "",
      props: { "field.f": [held] },
      children: [],
      createdAt: AT,
      updatedAt: AT,
    },
  ];

  it("sets the starter value while the field holds none, and only then", () => {
    expect(planInitializeProp(nodes, "n.bare", "field.f", empty).actions).toEqual([
      {
        id: "node.update",
        input: {
          id: "n.bare",
          requireUnset: ["field.f"],
          setProps: [{ field: "field.f", value: empty }],
        },
      },
    ]);
  });

  // GAP 01M7XMMCPA7H2R1P065TVCQNYC, closed.
  it("keeps the value a field holds, and has the commit check it still holds one", () => {
    expect(planInitializeProp(nodes, "n.held", "field.f", empty).actions).toEqual([
      { id: "node.update", input: { id: "n.held", requireSet: ["field.f"] } },
    ]);
  });
});

describe("editing a frame's view", () => {
  const snippet = wire("v.snippet", {
    [SYSTEM_IDS.viewField]: [ref(viewOptionId("outline.snippet"))],
  });
  const table = wire("v.table", { [SYSTEM_IDS.viewField]: [ref(viewOptionId("outline.table"))] });
  const graph = (frameViews: string[]) => [
    ...fixtureGraph.nodes.filter((n) => n.id !== SYSTEM_IDS.viewsList),
    wire(SYSTEM_IDS.viewsList, {}, ["v.snippet", "v.table"]),
    snippet,
    table,
    wire("f", { [SYSTEM_IDS.viewsField]: frameViews.map(ref) }),
  ];
  const toBoard = frameViewIs(viewOptionId("outline.board"));

  it("writes the first frame view the frame names, never a view of another kind before it", () => {
    const plan = present(
      planEditFrameView(graph(["v.snippet", "v.table"]), "f", toBoard, null, "v.new"),
      "edit",
    );
    expect(plan.actions.map((a) => [a.id, (a.input as { id: string }).id])).toEqual([
      ["node.update", "v.table"],
    ]);
  });

  it("makes a frame view first when the frame names only views of another kind", () => {
    const plan = present(
      planEditFrameView(graph(["v.snippet"]), "f", toBoard, null, "v.new"),
      "edit",
    );
    expect(plan.actions).toEqual([
      {
        id: "node.add",
        input: {
          id: "v.new",
          text: "",
          parent: SYSTEM_IDS.viewsList,
          props: [{ field: SYSTEM_IDS.viewField, value: ref(viewOptionId("outline.board")) }],
        },
      },
      {
        id: "node.update",
        input: {
          id: "f",
          unsetProps: [{ field: SYSTEM_IDS.viewsField }],
          setProps: [
            { field: SYSTEM_IDS.viewsField, value: ref("v.new") },
            { field: SYSTEM_IDS.viewsField, value: ref("v.snippet") },
          ],
        },
      },
    ]);
  });

  it("names the view the frame is shown in now for an edit that names none, and makes none in none", () => {
    const sort: Parameters<typeof planEditFrameView>[2] = [
      { field: SYSTEM_IDS.viewSortField, values: [ref("field.f")] },
    ];
    const shownIn = viewOptionId("outline.table");
    const plan = present(planEditFrameView(graph([]), "f", sort, shownIn, "v.new"), "edit");
    expect(plan.actions[0]?.input).toMatchObject({
      id: "v.new",
      props: expect.arrayContaining([{ field: SYSTEM_IDS.viewField, value: ref(shownIn) }]),
    });
    expect(planEditFrameView(graph([]), "f", sort, null, "v.new")).toBeNull();
  });

  it("makes the Views list again first when the person deleted it", () => {
    const listless = graph([]).filter((n) => n.id !== SYSTEM_IDS.viewsList);
    const plan = present(planEditFrameView(listless, "f", toBoard, null, "v.new"), "edit");
    const back = { id: SYSTEM_IDS.viewsList, text: "Views", parent: null };
    expect([...(plan.first ?? [])]).toEqual([
      [SYSTEM_IDS.viewsList, { action: { id: "node.add", input: back } }],
    ]);
    expect(plan.actions.map((a) => [a.id, a.input])).toEqual([
      ["node.add", expect.objectContaining({ id: "v.new", parent: SYSTEM_IDS.viewsList })],
      ["node.update", expect.objectContaining({ id: "f" })],
    ]);
  });
});

describe("moving a row to a group", () => {
  const doing = ref("o.doing");
  const done = ref("o.done");
  const card = wire("c", { "f.status": [doing, ref("o.blocked")] });

  it("replaces every value of the field with the group's, or removes them for No <field>", () => {
    expect(planMoveToGroup([card], "c", "f.status", done)).toEqual(
      planReplaceField([card], "c", "f.status", [done]),
    );
    expect(planMoveToGroup([card], "c", "f.status", null)).toEqual(
      planReplaceField([card], "c", "f.status", []),
    );
  });

  it("writes nothing for the group the row is in, by its first value", () => {
    expect(planMoveToGroup([card], "c", "f.status", doing)).toBeNull();
    expect(planMoveToGroup([wire("c", {})], "c", "f.status", null)).toBeNull();
  });

  it("routes a contextual reference's move to its target, never the reference node", () => {
    const refRow = wire("r", { [SYSTEM_IDS.refTargetField]: [ref("c")] });
    expect(planMoveToGroup([card, refRow], "r", "f.status", done)).toEqual(
      planReplaceField([card, refRow], "c", "f.status", [done]),
    );
    expect(planMoveToGroup([card, refRow], "r", "f.status", doing)).toBeNull();
  });

  it("writes nothing for a reference whose target is gone, not even on the reference node", () => {
    const dangling = wire("r", { [SYSTEM_IDS.refTargetField]: [ref("gone")] });
    expect(planMoveToGroup([dangling], "r", "f.status", done)).toBeNull();
    expect(planMoveToGroup([dangling], "r", "f.status", null)).toBeNull();
  });
});

describe("splitting a contextual reference", () => {
  const target = wire("t", {}, ["t.c1"]);
  const refRow = wire("r", { [SYSTEM_IDS.refTargetField]: [ref("t")] });
  const parent = wire("p", {}, ["r"]);
  const graph = [parent, refRow, target, wire("t.c1", {})];

  // Only the new row is written: the reference itself is not touched.
  it("opens the target's first child when the reference is expanded and the target has children", () => {
    expect(split(graph, "r", "end", "new", { open: true }).actions).toEqual([
      { id: "node.add", input: { id: "new", text: "", parent: "t", position: 0 } },
    ]);
  });

  it("opens a sibling after a reference whose target is gone, expanded or not", () => {
    const dangling = wire("r", { [SYSTEM_IDS.refTargetField]: [ref("gone")] });
    expect(split([parent, dangling], "r", "end", "new", { open: true }).actions).toEqual([
      { id: "node.add", input: { id: "new", text: "", parent: "p", position: 1 } },
    ]);
  });

  it("opens a sibling after the reference when the reference is collapsed", () => {
    expect(split(graph, "r", "end", "new", { open: false }).actions).toEqual([
      { id: "node.add", input: { id: "new", text: "", parent: "p", position: 1 } },
    ]);
  });
});
