import { ontologyScope } from "@/lib/ontology-scope";
/**
 * What a move projects of the graph, a reader's read of the rows included.
 * Each snapshot is carried to the schema once, and what is projected is the
 * rows the move reached: every other row is the object it was. Unscoped, the
 * outline's rows are the schema itself; whether a row is open is its place's
 * (`isRowOpen`), so expanding or collapsing projects nothing. A scope
 * projects its own rows.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WireNode } from "@kb/contracts";
import {
  changedRows,
  type NodeMap,
  outlineInstanceKey,
  schemaOf,
  type SchemaIndex,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { mutations } from "@/actions/mutations";
import { useGraphStore } from "@/stores/graph.store";
import { resetOutlineStore } from "@/test-support/outline-store";
import { node, ontologyWire } from "@/test-support/ontology-wire";
import { outlineNodes, useOutlineStore } from "@kb/outline-ui";

/** The projection as this test counts it: the graph carried, and a part of it projected. */
interface Projection {
  readonly GraphProjection: new () => {
    carry: (wire: readonly WireNode[], earlier?: readonly NodeMap[]) => NodeMap;
  };
  readonly partOfGraph: (
    shown: readonly WireNode[],
    schema: SchemaIndex,
    earlier?: readonly NodeMap[],
  ) => NodeMap;
}

const projected = vi.hoisted(() => ({ graphs: 0, parts: 0 }));

// The projection runs inside the kit, so the mock names its module, not the barrel.
vi.mock("../../../../../kit/ui-sdk/src/lib/graph-projection", async (importOriginal) => {
  const actual = await importOriginal<Projection>();
  class GraphProjection extends actual.GraphProjection {
    override carry = (wire: readonly WireNode[], earlier?: readonly NodeMap[]): NodeMap => {
      projected.graphs += 1;
      return super.carry(wire, earlier);
    };
  }
  const partOfGraph: Projection["partOfGraph"] = (...args) => {
    projected.parts += 1;
    return actual.partOfGraph(...args);
  };
  return { ...actual, GraphProjection, partOfGraph };
});

const graph = () => useGraphStore.getState();

let shown: NodeMap = new Map();

/** What was projected since the last call, once a reader has read the rows: how often, and the new rows. */
function moved(): { readonly graphs: number; readonly parts: number; readonly rows: string[] } {
  const rows = outlineNodes();
  const was = shown;
  shown = rows;
  const counts = { ...projected };
  projected.graphs = 0;
  projected.parts = 0;
  return {
    ...counts,
    rows: [...rows].filter(([id, row]) => was.get(id) !== row).map(([id]) => id),
  };
}

function hydrate(nodes: WireNode[] = ontologyWire()): void {
  graph().hydrateFromWire(nodes, 7, "fixtures");
  moved();
}

beforeEach(() => {
  resetOutlineStore();
  moved();
});

describe("what a move projects", () => {
  it("a load projects the graph once, every row of it", () => {
    graph().hydrateFromWire(ontologyWire(), 7, "fixtures");
    const { rows, ...counts } = moved();
    expect(counts).toEqual({ graphs: 1, parts: 0 });
    expect(rows).toEqual([WORKSPACE_ROOT_ID, ...ontologyWire().map((each) => each.id)]);
  });

  it("an unscoped transaction carries the graph once, and projects what it wrote", () => {
    hydrate();
    graph().applyTx([node("n.new", "x")], [], { rev: 8 });
    expect(moved()).toEqual({ graphs: 1, parts: 0, rows: [WORKSPACE_ROOT_ID, "n.new"] });
    graph().applyTx([node("n.new", "y")], [], { rev: 9 });
    expect(moved()).toEqual({ graphs: 1, parts: 0, rows: ["n.new"] });
  });

  it("an edit made here projects the row it edits", async () => {
    hydrate();
    await mutations.updateNodeContent("n.other", "typed");
    expect(moved()).toEqual({ graphs: 1, parts: 0, rows: ["n.other"] });
  });

  it("the first edit of a page is carried, whatever the server serves of its own", async () => {
    graph().hydrateFromWire([node("z.served", "served"), ...ontologyWire()], 7, "fixtures", [
      "z.served",
    ]);
    const loaded = outlineNodes();
    expect(loaded.get("z.served")?.text).toBe("served");
    await mutations.updateNodeContent("n.other", "typed");
    expect(changedRows(loaded, outlineNodes())?.map((row) => row.id)).toEqual(["n.other"]);
  });

  it("an unscoped resync carries the graph once, and projects what it brought", () => {
    hydrate();
    graph().refreshFromWire([...graph().wireNodes, node("n.new", "x")], 9);
    expect(moved()).toEqual({ graphs: 1, parts: 0, rows: [WORKSPACE_ROOT_ID, "n.new"] });
  });

  it("a toggle projects nothing: the rows are the schema, opened by place", () => {
    hydrate();
    expect(outlineNodes()).toBe(schemaOf(graph()));
    const parent = graph().wireNodes.find((n) => n.children.length > 0);
    expect(parent).toBeDefined();
    const key = outlineInstanceKey(parent?.id ?? "", outlineNodes());
    useOutlineStore.getState().toggleCollapse(key);
    expect(moved()).toEqual({ graphs: 0, parts: 0, rows: [] });
    expect(outlineNodes()).toBe(schemaOf(graph()));
    expect(useOutlineStore.getState().isOpen(key)).toBe(true);
  });

  it("entering a scope projects the scope alone; leaving it projects nothing", () => {
    hydrate();
    graph().setScope(ontologyScope("o.1"));
    expect(moved()).toMatchObject({ graphs: 0, parts: 1 });
    graph().setScope(null);
    expect(moved()).toMatchObject({ graphs: 0, parts: 0 });
    expect(outlineNodes()).toBe(schemaOf(graph()));
  });
});
