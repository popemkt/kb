/**
 * Undo's inverse (DESIGN-UI.md → "Undo/redo is action-level"):
 * `restoreInvocations` answers the actions that take the graph from one
 * state back to another, for each kind of edit an undo reverses.
 */
import type { WireNode } from "@kb/contracts";
import { present, SYSTEM_IDS } from "@kb/model";
import { LOCK_IDS } from "@kb/locks";
import { describe, expect, it } from "vitest";
import { restoreInvocations } from "@/actions/restore";
import { requestsOf, uncounted } from "@/lib/history-action";

const AT = "2026-01-01T00:00:00.000Z";

const wire = (id: string, children: string[] = [], order?: string): WireNode => ({
  id,
  text: id,
  props: {},
  children,
  ...(order === undefined ? {} : { order }),
  createdAt: AT,
  updatedAt: AT,
});

/** Node `id`, whose text and whose value in `f` both name `named`. */
const naming = (id: string, named: string): WireNode => ({
  ...wire(id),
  text: `see [[${named}]]`,
  props: { f: [{ t: "ref", v: named }] },
});

/** The delete that takes back `node`, saying what it was made with. */
const takenBack = ({ id, text, props }: WireNode) => ({
  id: "node.delete",
  input: {
    id,
    made: {
      text,
      props: Object.entries(props).flatMap(([field, values]) =>
        values.map((value) => ({ field, value })),
      ),
    },
  },
});

/** `node` with its id read through a getter that counts each read. */
function counted(node: WireNode, reads: { n: number }): WireNode {
  const { id, ...rest } = node;
  const out = { ...rest } as WireNode;
  Object.defineProperty(out, "id", {
    enumerable: true,
    get: () => {
      reads.n++;
      return id;
    },
  });
  return out;
}

/** What takes the graph from `from` back to `to`, as it is written. */
const undoing = (from: WireNode[], to: WireNode[]) =>
  requestsOf(restoreInvocations(from, to, "undo"));

describe("restoreInvocations", () => {
  it("restores a tag through ordinary updates with no replay option in the input", () => {
    const bare = wire("a");
    const tag = { t: "ref" as const, v: "t" };
    const tagged = { ...bare, props: { [SYSTEM_IDS.typeField]: [tag] } };
    const values = [{ field: SYSTEM_IDS.typeField, value: tag }];
    expect(undoing([bare], [tagged])).toEqual([
      { id: "node.update", input: { id: "a", setProps: values } },
    ]);
    expect(undoing([tagged], [bare])).toEqual([
      { id: "node.update", input: { id: "a", unsetProps: values } },
    ]);
  });
  it("undoes and redoes only the extra part of a person's lock", () => {
    const locked = (parts: string[], fields?: string[]): WireNode => ({
      ...wire("n"),
      props: {
        [LOCK_IDS.lockField]: [
          { t: "str", v: JSON.stringify({ holder: "people", parts, fields }) },
        ],
      },
    });
    const before = [locked(["node"])];
    const after = [locked(["node", "children"])];
    expect(undoing(after, before)).toEqual([
      { id: "node.unlock", input: { id: "n", parts: ["children"] } },
    ]);
    expect(undoing(before, after)).toEqual([
      { id: "node.lock", input: { id: "n", parts: ["children"] } },
    ]);
    expect(undoing([locked(["values"], ["a", "b"])], [locked(["values"], ["a"])])).toEqual([
      { id: "node.unlock", input: { id: "n", parts: ["values"], fields: ["b"] } },
    ]);
  });
  it("takes an added node back out", () => {
    const before = [wire("root", ["a"]), wire("a")];
    const after = [wire("root", ["a", "b"]), wire("a"), wire("b")];
    expect(undoing(after, before)).toEqual([takenBack(wire("b"))]);
  });

  it("puts a deleted subtree back as it was, in one write at its place", () => {
    const b = { ...wire("b", ["c", "d"]), later: { by: "a newer kb" } };
    const before = [wire("root", ["a", "b"]), wire("a"), b, wire("c", ["e"]), wire("d"), wire("e")];
    const after = [wire("root", ["a"]), wire("a")];
    expect(undoing(after, before)).toEqual([
      {
        id: "node.putBack",
        input: { nodes: [b, wire("c", ["e"]), wire("d"), wire("e")], parent: "root", position: 1 },
      },
    ]);
  });

  it("puts a row back before the values that name it, and moves back into it what stays", () => {
    const held = { f: [{ t: "ref" as const, v: "p" }] };
    const before = [wire("p", ["x", "y"]), wire("x"), wire("y"), { ...wire("z"), props: held }];
    const after = [wire("x"), wire("z")];
    expect(undoing(after, before)).toEqual([
      {
        id: "node.putBack",
        input: { nodes: [wire("p", ["x", "y"]), wire("y")], parent: null, position: 0 },
      },
      { id: "node.update", input: { id: "x", parent: "p", position: 0 } },
      { id: "node.update", input: { id: "z", setProps: [{ field: "f", value: held.f[0] }] } },
    ]);
  });

  it("puts deleted siblings back left to right", () => {
    const before = [wire("root", ["a", "b", "c"]), wire("a"), wire("b"), wire("c")];
    const after = [wire("root", ["a"]), wire("a")];
    expect(undoing(after, before)).toEqual([
      { id: "node.putBack", input: { nodes: [wire("b")], parent: "root", position: 1 } },
      { id: "node.putBack", input: { nodes: [wire("c")], parent: "root", position: 2 } },
    ]);
  });

  it("moves a moved node back, and leaves the siblings it passed", () => {
    const before = [wire("p", ["a", "x", "b"]), wire("q", []), wire("a"), wire("x"), wire("b")];
    const after = [wire("p", ["a", "b"]), wire("q", ["x"]), wire("a"), wire("x"), wire("b")];
    expect(undoing(after, before)).toEqual([
      { id: "node.update", input: { id: "x", parent: "p", position: 1 } },
    ]);
  });

  it("says which rows a place is counted over, as one left empty may go by itself", () => {
    const before = [wire("p", ["e", "x", "b"]), wire("e"), wire("x"), wire("b")];
    const after = [wire("p", ["e", "b", "x"]), wire("e"), wire("x"), wire("b")];
    const [moved] = restoreInvocations(after, before, "undo");
    expect(moved).toEqual({
      id: "node.update",
      input: { id: "x", parent: "p", position: 1 },
      among: ["e", "x", "b"],
    });
    const place = (id: string) => uncounted(present(moved, "a move"), id).input;
    expect(place("e")).toMatchObject({ position: 0 });
    // One after it is not counted, and one the group does not hold is not either.
    expect([place("b"), place("other")]).toEqual([moved?.input, moved?.input]);
  });

  it("moves back only the row that was moved among its siblings, not those it passed", () => {
    const [a, b, c] = [wire("a", [], "a0"), wire("b", [], "a1"), wire("c", [], "a2")];
    const moved = wire("c", [], "Zz");
    expect(undoing([moved, a, b], [a, b, c])).toEqual([
      { id: "node.update", input: { id: "c", parent: null, position: 2 } },
    ]);
  });

  it("has nothing to restore when only a rank changed", () => {
    const before = [wire("root", ["a", "b"]), wire("a", [], "a0"), wire("b", [], "a1")];
    const after = [wire("root", ["a", "b"]), wire("a", [], "a0"), wire("b", [], "a5")];
    expect(undoing(after, before)).toEqual([]);
  });

  it("places a root by the outline's order, not the array's", () => {
    const before = [wire("r3", [], "a2"), wire("r1", [], "a0"), wire("r2", [], "a1")];
    const after = [wire("r3", [], "a2"), wire("r1", [], "a0")];
    expect(undoing(after, before)).toEqual([
      { id: "node.putBack", input: { nodes: [before[2]], parent: null, position: 1 } },
    ]);
  });

  it("counts a child id that names no node in the other state as a sibling there", () => {
    const before = [wire("p", ["x", "y"]), wire("x"), wire("y")];
    const after = [wire("p", ["x", "y"]), wire("y")];
    expect(undoing(before, after)).toEqual([
      takenBack(wire("x")),
      { id: "node.update", input: { id: "y", parent: "p", position: 0 } },
    ]);
  });

  it("places a child listed twice by its first entry", () => {
    const before = [wire("p", ["a", "a", "b"]), wire("a"), wire("b")];
    const after = [wire("p", ["a", "b"]), wire("a"), wire("b")];
    expect(undoing(before, after)).toEqual([
      { id: "node.update", input: { id: "b", parent: "p", position: 1 } },
    ]);
  });

  it("keeps a row that stays when what it is under goes", () => {
    const before = [wire("p", ["x"]), wire("x")];
    const after = [wire("p", ["q"]), wire("q", ["x"]), wire("x")];
    expect(undoing(after, before)).toEqual([
      { id: "node.update", input: { id: "x", parent: null } },
      takenBack(wire("q")),
      { id: "node.update", input: { id: "x", parent: "p", position: 0 } },
    ]);
  });

  it("lets go of what goes before it goes, and takes hold of what is back once it is", () => {
    const before = [naming("a", "old"), wire("old")];
    const after = [naming("a", "new"), wire("new")];
    expect(undoing(after, before)).toEqual([
      {
        id: "node.update",
        input: {
          id: "a",
          text: "see [[old]]",
          expectedText: "see [[new]]",
          unsetProps: [{ field: "f", value: { t: "ref", v: "new" } }],
        },
      },
      takenBack(wire("new")),
      { id: "node.putBack", input: { nodes: [wire("old")], parent: null, position: 1 } },
      {
        id: "node.update",
        input: { id: "a", setProps: [{ field: "f", value: { t: "ref", v: "old" } }] },
      },
    ]);
  });

  it("deletes what is under a row, and what names it, before the row", () => {
    const names = (id: string, ...named: string[]) => ({
      ...wire(id),
      text: named.map((one) => `[[${one}]]`).join(" "),
    });
    const after = [
      wire("p", ["c", "d"]),
      names("c", "f"),
      wire("d", ["e"]),
      wire("e"),
      { ...wire("f"), props: { p: [{ t: "bool" as const, v: true }] } },
      // Two that name each other have no order, and go all the same.
      names("x", "y"),
      names("y", "x"),
    ];
    expect(undoing(after, [])).toEqual(
      ["c", "e", "d", "f", "p", "y", "x"].map((id) =>
        takenBack(
          present(
            after.find((node) => node.id === id),
            id,
          ),
        ),
      ),
    );
  });

  it("gives back only what the write changed, and a text only over the one it left", () => {
    const before = [{ ...wire("a"), text: "was", props: { f: [{ t: "str" as const, v: "x" }] } }];
    const after = [{ ...wire("a"), text: "is", props: { f: [{ t: "str" as const, v: "x" }] } }];
    expect(undoing(after, before)).toEqual([
      { id: "node.update", input: { id: "a", text: "was", expectedText: "is" } },
    ]);
  });

  it("gives a field back value by value, and whole only where their order needs it", () => {
    const x = { t: "str" as const, v: "x" };
    const y = { ...x, v: "y" };
    const z = { ...x, v: "z" };
    const holding = (values: WireNode["props"][string]) => [{ ...wire("a"), props: { f: values } }];
    const back = (from: WireNode["props"][string], to: WireNode["props"][string]) =>
      undoing(holding(from), holding(to)).map((action) => action.input);
    const [oneX, oneY, oneZ] = [x, y, z].map((value) => ({ field: "f", value }));
    expect(back([x, y], [x])).toEqual([{ id: "a", unsetProps: [oneY] }]);
    expect(back([x], [x, y])).toEqual([{ id: "a", setProps: [oneY] }]);
    expect(back([y], [x])).toEqual([{ id: "a", unsetProps: [oneY], setProps: [oneX] }]);
    expect(back([x, z], [x, y, z])).toEqual([
      { id: "a", unsetProps: [{ field: "f" }], setProps: [oneX, oneY, oneZ] },
    ]);
  });

  it("leaves out where a node was, which the commit says as it goes into Trash and clears as it leaves", () => {
    const { trash, trashAtField, trashFromField, trashRankField } = SYSTEM_IDS;
    const was = (day: string, from: string): WireNode["props"] => ({
      [trashAtField]: [{ t: "str", v: day }],
      [trashFromField]: [{ t: "ref", v: from }],
      [trashRankField]: [{ t: "str", v: "a1" }],
    });
    const mark = { mark: [{ t: "str" as const, v: "x" }] };
    const live = [
      wire(trash, []),
      wire("p", ["a", "x"]),
      wire("a"),
      { ...wire("x", ["y"]), props: mark },
      wire("y"),
    ];
    const trashed = [
      wire(trash, ["x"]),
      wire("p", ["a"]),
      wire("a"),
      { ...wire("x", ["y"]), props: was("2026-01-01", "p") },
      // It was a root in Trash itself, before it went under another.
      { ...wire("y"), props: was("2025-01-01", "a") },
    ];
    const markEdit = { field: "mark", value: mark.mark[0] };
    expect(undoing(trashed, live)).toEqual([
      { id: "node.update", input: { id: "x", setProps: [markEdit], parent: "p", position: 1 } },
    ]);
    expect(undoing(live, trashed)).toEqual([
      { id: "node.update", input: { id: "x", unsetProps: [markEdit], parent: trash, position: 0 } },
    ]);
    // What a person writes there by hand is theirs to take back.
    const edited = trashed.map((node) =>
      node.id === "x" ? { ...node, props: was("2026-01-01", "a") } : node,
    );
    const ref = { t: "ref" as const, v: "a" };
    expect(undoing(edited, trashed)).toEqual([
      {
        id: "node.update",
        input: {
          id: "x",
          unsetProps: [{ field: trashFromField, value: ref }],
          setProps: [{ field: trashFromField, value: { ...ref, v: "p" } }],
        },
      },
    ]);
  });

  it("leaves out commit-written creation fields so undo skips a needless write to a node or its parent", () => {
    const { createdByField, changedByOthersField } = SYSTEM_IDS;
    const before = [
      {
        ...wire("p", []),
        props: { [createdByField]: [{ t: "ref" as const, v: "sys.extension.alpha" }] },
      },
      wire("child"),
    ];
    const after = [
      {
        ...wire("p", ["child"]),
        props: {
          [createdByField]: [{ t: "ref" as const, v: "sys.extension.alpha" }],
          [changedByOthersField]: [{ t: "bool" as const, v: true }],
        },
      },
      wire("child"),
    ];
    expect(undoing(after, before)).toEqual([
      { id: "node.update", input: { id: "child", parent: null, position: 0 } },
    ]);
  });

  it("reads each node a bounded number of times, however large the graph", () => {
    // A scan of the graph per node it places reads every node once per node:
    // the cost of one new row would grow with the square of the graph.
    const size = 2_000;
    const ids = Array.from({ length: size }, (_, i) => `n${String(i).padStart(5, "0")}`);
    const reads = { n: 0 };
    const before = [wire("root", ids), ...ids.map((id) => wire(id))].map((n) => counted(n, reads));
    const after = [wire("root", [...ids, "new"]), ...ids.map((id) => wire(id)), wire("new")].map(
      (n) => counted(n, reads),
    );
    expect(undoing(after, before)).toEqual([takenBack(wire("new"))]);
    expect(reads.n / (before.length + after.length)).toBeLessThan(64);
  });
});
