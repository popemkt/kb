import { describe, expect, it, vi } from "vitest";
import type { WireNode } from "@kb/contracts";
import { partOfGraph, wireToOutlineMap } from "./graph-projection";
import { isRowOpen } from "./graph-view";
import { placeOfInstance } from "./instance-key";
import { liveRows, rowsOfKind, schemaOf, schemaOfGraph, trashedOf } from "./schema";
import { WORKSPACE_ROOT_ID } from "./types";
import { applyTx, type KbNode, SYSTEM_IDS } from "@kb/model";

const ISO = "2026-10-16T00:00:00.000Z";

function wire(id: string, children: string[] = [], props: WireNode["props"] = {}): WireNode {
  return { id, text: id, props, children, createdAt: ISO, updatedAt: ISO };
}

/**
 * Every reason a row defaults to collapsed, and a row of each kind that does
 * not: children, a visible field value, a query definition; a leaf, a row
 * whose only value is in a hidden field, and the field nodes themselves.
 */
const snapshot = (): WireNode[] => [
  wire("f.status", [], { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] }),
  wire("f.secret", [], {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
    [SYSTEM_IDS.showField]: [{ t: "ref", v: SYSTEM_IDS.showNever }],
  }),
  wire("n.a", ["n.a1", "n.a2"]),
  wire("n.a1"),
  wire("n.a2", ["n.a21"]),
  wire("n.a21"),
  wire("n.fields", [], { "f.status": [{ t: "str", v: "doing" }] }),
  wire("n.hidden", [], { "f.secret": [{ t: "str", v: "shh" }] }),
  wire("n.query", [], { [SYSTEM_IDS.queryField]: [{ t: "str", v: "[:find ?id]" }] }),
  wire("n.b"),
];

describe("isRowOpen", () => {
  const schema = schemaOf({ wireNodes: snapshot() });
  const node = (id: string) => {
    const found = schema.get(id);
    if (found === undefined) throw new Error(id);
    return found;
  };
  const open = (id: string, opened: readonly string[] = []) =>
    isRowOpen(node(id), `tree/${id}`, new Set(opened.map(placeOfInstance)));

  it("defaults: children, visible fields and a query collapse; a hidden value does not", () => {
    expect(["n.a", "n.fields", "n.query", "n.hidden", "n.b"].map((id) => open(id))).toEqual([
      false,
      false,
      false,
      true,
      true,
    ]);
  });

  it("is open where the reader opened it, and nowhere else", () => {
    expect(open("n.a", ["tree/n.a"])).toBe(true);
    expect(open("n.a", ["ref:row:n.query/n.a"])).toBe(false);
  });

  it("builds nothing: the schema's rows are the projection at default collapse", () => {
    expect([...schema.entries()]).toEqual([...wireToOutlineMap(snapshot()).entries()]);
  });
});

describe("schemaOf", () => {
  it("a lookup changes nothing: a node's object does not depend on which snapshot was asked last", () => {
    const a = snapshot();
    const b = a.map((n) => (n.id === "n.b" ? { ...n, text: "b2" } : n));
    const c = b.map((n) => (n.id === "n.a1" ? { ...n, text: "a1-2" } : n));
    const sa = schemaOf({ wireNodes: a });
    const sb = schemaOf({ wireNodes: b });
    // Ask for the older snapshot again: a lookup, not a build.
    expect(schemaOf({ wireNodes: a })).toBe(sa);
    const sc = schemaOf({ wireNodes: c });
    expect(sc.get("n.a21")).toBe(sa.get("n.a21"));
    expect(sc.get("n.a21")).toBe(sb.get("n.a21"));
    expect(sc.get("n.b")).toBe(sb.get("n.b"));
    expect(sc.get("n.a1")).not.toBe(sb.get("n.a1"));
  });
});

describe("schemaOf identity follows content", () => {
  it("a, then b, then a again: back at a's content, every node is a's object again", () => {
    const a = snapshot();
    const sa = schemaOf({ wireNodes: a });
    const b = a.map((n) => (n.id === "n.b" ? { ...n, text: "b2" } : n));
    const sb = schemaOf({ wireNodes: b });
    expect(sb.get("n.b")).not.toBe(sa.get("n.b"));
    // A new snapshot with a's content: built, not looked up.
    const again = schemaOf({ wireNodes: a.map((n) => ({ ...n })) });
    expect(again).not.toBe(sa);
    for (const [id, node] of sa) expect(again.get(id)).toBe(node);
  });
});

describe("schemaOfGraph", () => {
  it("takes a projection of the whole graph", () => {
    expect(schemaOfGraph(wireToOutlineMap(snapshot())).get("n.a21")).toBeDefined();
  });

  it("refuses a projection of part of the graph", () => {
    const wireNodes = snapshot();
    const scoped = partOfGraph(
      wireNodes.filter((n) => n.id !== "n.b"),
      schemaOf({ wireNodes }),
    );
    expect(() => schemaOfGraph(scoped)).toThrow(/scoped projection/);
  });
});

describe("what a list the page draws leaves out", () => {
  const tag = { [SYSTEM_IDS.typeField]: [{ t: "ref" as const, v: SYSTEM_IDS.tag }] };
  const schema = schemaOf({
    wireNodes: [
      wire(SYSTEM_IDS.trash, ["t.gone", "n.gone"]),
      wire("t.gone", [], tag),
      wire("t.live", [], tag),
      wire("n.gone", ["n.under"]),
      wire("n.under"),
      wire("n.live"),
      wire("n.of-tag", [], { [SYSTEM_IDS.typeField]: [{ t: "ref", v: "t.gone" }] }),
    ],
  });

  it("is what is in Trash, read once a version, and each still a row by its id", () => {
    expect([...trashedOf(schema)]).toEqual([
      ["t.gone", "t.gone"],
      ["n.gone", "n.gone"],
      ["n.under", "n.gone"],
    ]);
    expect(trashedOf(schema)).toBe(trashedOf(schema));
    expect(schema.get("n.under")?.text).toBe("n.under");
  });

  it("is one reading until something can have gone in or come out", () => {
    let wireNodes: KbNode[] = [wire(SYSTEM_IDS.trash, ["n.gone"]), wire("n.gone"), wire("n.live")];
    /** What is in Trash after `written`, and whether it was read again. */
    const after = (...written: WireNode[]) => {
      wireNodes = [...applyTx(wireNodes, { upserts: written, deletes: [] }).values()];
      const rows = schemaOf({ wireNodes });
      const get = vi.spyOn(rows, "get");
      const trashed = trashedOf(rows);
      return { trashed, read: get.mock.calls.length > 0 };
    };
    const { trashed } = after();
    const typed = after({ ...wire("n.live"), text: "typed" });
    expect(typed.read).toBe(false);
    expect(typed.trashed).toBe(trashed);
    // A parent there may list a row before it is made, so a row made is read, and mostly says the same.
    expect(after(wire("n.new")).trashed).toBe(trashed);
    expect(after(wire("n.gone", ["n.late"])).trashed).toBe(trashed);
    expect([...after(wire("n.late")).trashed.keys()]).toEqual(["n.gone", "n.late"]);
    expect([...after(wire(SYSTEM_IDS.trash)).trashed.keys()]).toEqual([]);
  });

  it("is no row a walk lists, and no tag or field a picker offers", () => {
    const listed = liveRows(schema).map(({ id }) => id);
    expect(listed).toEqual([WORKSPACE_ROOT_ID, SYSTEM_IDS.trash, "t.live", "n.live", "n.of-tag"]);
    expect(rowsOfKind(schema, SYSTEM_IDS.tag).map(({ id }) => id)).toEqual(["t.live"]);
  });
});
