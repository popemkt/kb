/** What being in Trash means, and what a root there says of where it was (DESIGN.md → Removal). */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  IndexedNodes,
  inTrashOf,
  isWeakField,
  outOfTrash,
  wayOutOfTrash,
  planNodeMove,
  planReturn,
  rankTx,
  resolveFieldIn,
  resolveTagIn,
  siblingSlots,
  SYSTEM_IDS,
  trashProvenanceOf,
  trashRootOf,
  trashedIn,
  type KbNode,
} from "@kb/model";
import { applyTx } from "../src/tx.ts";
import { StoreState } from "../src/store-state.ts";
import { withSaid } from "./trash-clone.ts";

const node = (id: string, children: string[] = [], props: KbNode["props"] = {}): KbNode => ({
  id,
  text: id,
  props,
  children,
  createdAt: "",
  updatedAt: "",
});
const { trash, trashAtField, trashFromField, trashRankField, weakField } = SYSTEM_IDS;

describe("in Trash", () => {
  const state = StoreState.of([
    node(trash, ["a", "b"]),
    node("a", ["a1"]),
    node("a1", ["a2"]),
    node("a2"),
    node("b"),
    node("live", ["live1"]),
    node("live1"),
  ]);

  test("is having Trash above it, by the child of Trash a node is or is under", () => {
    expect(trashRootOf(state, "a")).toBe("a");
    expect(trashRootOf(state, "a2")).toBe("a");
    expect(trashRootOf(state, "b")).toBe("b");
    expect(Object.fromEntries(trashedIn(state))).toEqual({ a: "a", a1: "a", a2: "a", b: "b" });
  });

  test("is nothing a live node, a node that is gone or Trash itself is", () => {
    for (const id of ["live", "live1", "gone", trash])
      expect(trashRootOf(state, id)).toBeUndefined();
  });

  test("is nothing in a store that has no Trash", () => {
    const older = StoreState.of([node("a", ["a1"]), node("a1")]);
    expect(trashRootOf(older, "a1")).toBeUndefined();
    expect(trashedIn(older).size).toBe(0);
  });

  test("is asked of a set a hand edit left with a cycle or a child that is gone", () => {
    const edited = StoreState.of([
      node(trash, ["a", "gone"]),
      node("a", [trash]),
      node("x", ["y"]),
      node("y", ["x"]),
    ]);
    expect(trashRootOf(edited, "a")).toBe("a");
    expect(trashRootOf(edited, trash)).toBeUndefined();
    expect(trashRootOf(edited, "x")).toBeUndefined();
    expect(Object.fromEntries(trashedIn(edited))).toEqual({ a: "a" });
  });
});

describe("a name two nodes have", () => {
  const typed = (id: string, text: string, type: string): KbNode => ({
    ...node(id, [], { [SYSTEM_IDS.typeField]: [{ t: "ref", v: type }] }),
    text,
  });
  const nodes = [
    node(trash, ["f.old", "box"]),
    node("box", ["t.old", "f.gone"]),
    typed("f.old", "status", SYSTEM_IDS.field),
    typed("f.new", "status", SYSTEM_IDS.field),
    typed("t.old", "task", SYSTEM_IDS.tag),
    typed("t.new", "task", SYSTEM_IDS.tag),
    typed("f.gone", "priority", SYSTEM_IDS.field),
    typed("f.a", "size", SYSTEM_IDS.field),
    typed("f.b", "size", SYSTEM_IDS.field),
  ];

  for (const [graph, over] of [
    ["a store's state", StoreState.of(nodes)],
    ["a plan graph", IndexedNodes.of(nodes)],
  ] as const) {
    test(`means the one that is not in Trash, in ${graph}`, () => {
      expect(resolveFieldIn(over, "status")).toBe("f.new");
      expect(resolveTagIn(over, "task")).toBe("t.new");
    });

    test(`means the one in Trash when nothing else has it, and its id always does, in ${graph}`, () => {
      expect(resolveFieldIn(over, "priority")).toBe("f.gone");
      expect(resolveFieldIn(over, "f.old")).toBe("f.old");
    });

    test(`is ambiguous when two that are not in Trash have it, in ${graph}`, () => {
      expect(() => resolveFieldIn(over, "size")).toThrow("ambiguous");
    });
  }
});

describe("where a root came from", () => {
  const at = [{ t: "str" as const, v: "2026-12-27" }];
  const from = [{ t: "ref" as const, v: "home" }];
  const rank = [{ t: "str" as const, v: "a0" }];

  test("is the day, the parent it left and its rank there", () => {
    const root = node("n", [], {
      [trashAtField]: at,
      [trashFromField]: from,
      [trashRankField]: rank,
    });
    expect(trashProvenanceOf(root)).toEqual({ at: "2026-12-27", from: "home", rank: "a0" });
  });

  test("with no parent is the top level", () => {
    expect(trashProvenanceOf(node("n", [], { [trashAtField]: at }))).toEqual({
      at: "2026-12-27",
      from: null,
      rank: null,
    });
  });

  test("is said of a node in Trash by its root, whether it is the root or under it", () => {
    const said = { [trashAtField]: at, [trashFromField]: from };
    const noDay = { [trashFromField]: from };
    const state = StoreState.of([
      node(trash, ["root", "none"]),
      node("root", ["under"], said),
      // What it said as a root of its own is not where it is now.
      node("under", [], { [trashAtField]: [{ t: "str", v: "2001-02-03" }] }),
      node("none", [], noDay),
      node("live"),
    ]);
    const root = { root: "root", at: "2026-12-27", from: "home" };
    expect(inTrashOf(state, "root")).toEqual(root);
    expect(inTrashOf(state, "under")).toEqual(root);
    expect(inTrashOf(state, "none")).toEqual({ root: "none", at: null, from: null });
    for (const id of ["live", "gone", trash]) expect(inTrashOf(state, id)).toBeUndefined();
  });

  test("is not known without a day, or with one that is no date", () => {
    expect(trashProvenanceOf(undefined)).toBeUndefined();
    expect(trashProvenanceOf(node("n"))).toBeUndefined();
    expect(trashProvenanceOf(node("n", [], { [trashFromField]: from }))).toBeUndefined();
    const never = [{ t: "str" as const, v: "2026-02-30" }];
    expect(trashProvenanceOf(node("n", [], { [trashAtField]: never }))).toBeUndefined();
  });
});

/** What is under `id` in a graph it was written to, in order. */
const under = (nodes: IndexedNodes, id: string) => nodes.get(id)?.children;

describe("the way out of Trash", () => {
  const AT = "2026-12-28T00:00:00.000Z";
  /** What a root says that was under `from`, or at the top level for null, at `rank`. */
  const said = (from: string | null, rank?: string): KbNode["props"] => ({
    [trashAtField]: [{ t: "str", v: "2026-12-27" }],
    ...(from === null ? {} : { [trashFromField]: [{ t: "ref", v: from }] }),
    ...(rank === undefined ? {} : { [trashRankField]: [{ t: "str", v: rank }] }),
  });
  const ranked = (id: string, order: string): KbNode => ({ ...node(id), order });
  test("is back among its siblings at the rank it had, whatever came and went there since", () => {
    const at = (rank: string) => {
      const nodes = IndexedNodes.of([
        node(trash, ["n"]),
        node("n", [], said("home", rank)),
        node("home", ["b", "d", "f"]),
        ...["b", "d", "f"].map((id) => ranked(id, id)),
      ]);
      const written = planReturn(nodes, "n", AT);
      expect(written).toEqual([trash, "home", "n"]);
      return under(nodes, "home");
    };
    expect(at("a")).toEqual(["n", "b", "d", "f"]);
    expect(at("c")).toEqual(["b", "n", "d", "f"]);
    // A sibling took the rank: the two stand as any two of one rank do, by id.
    expect(at("d")).toEqual(["b", "d", "n", "f"]);
    expect(at("z")).toEqual(["b", "d", "f", "n"]);
  });

  test("is none for a root that names no place, or one that is gone or in Trash", () => {
    const nodes = IndexedNodes.of([
      node(trash, ["unsaid", "gone", "inside", "itself"]),
      node("unsaid"),
      node("gone", [], said("never")),
      node("inside", [], said("unsaid")),
      node("itself", ["part"], said("part")),
      node("part"),
    ]);
    for (const id of ["unsaid", "gone", "inside", "itself"])
      expect([id, planReturn(nodes, id, AT)]).toEqual([id, null]);
    expect(under(nodes, trash)).toHaveLength(4);
    // A place kb chose comes out all the same, to the top level; what it was under comes first.
    expect(wayOutOfTrash(nodes, "part")).toEqual([{ id: "itself", to: null }]);
    expect(wayOutOfTrash(nodes, "inside")).toEqual([{ id: "unsaid", to: null }, { id: "inside" }]);
    for (const id of ["unsaid", "gone", "inside", "part"]) outOfTrash(nodes, id, AT);
    expect(under(nodes, trash)).toEqual([]);
  });

  test("brings what a place is under out before the place itself", () => {
    const nodes = IndexedNodes.of([
      node(trash, ["day", "week", "other"]),
      node("day", ["note"], said("week")),
      node("note"),
      node("week", [], said("journal")),
      node("other"),
      node("journal"),
    ]);
    expect(wayOutOfTrash(nodes, "note")).toEqual([{ id: "week" }, { id: "day" }]);
    const { restored, written } = outOfTrash(nodes, "note", AT);
    expect(restored).toEqual(["week", "day"]);
    expect(new Set(written)).toEqual(new Set([trash, "journal", "week", "day"]));
    expect(under(nodes, "journal")).toEqual(["week"]);
    expect(under(nodes, "week")).toEqual(["day"]);
    expect(under(nodes, trash)).toEqual(["other"]);
    expect(outOfTrash(nodes, "note", AT)).toEqual({ restored: [], written: [] });
  });

  test("ends at the top level for two roots that were each put under the other", () => {
    const nodes = IndexedNodes.of([
      node(trash, ["a", "b"]),
      node("a", [], said("b")),
      node("b", [], said("a")),
    ]);
    expect(wayOutOfTrash(nodes, "a")).toEqual([{ id: "b", to: null }, { id: "a" }]);
    expect(outOfTrash(nodes, "a", AT).restored).toEqual(["b", "a"]);
    expect(under(nodes, "b")).toEqual(["a"]);
    expect(nodes.parentOf("b")).toBeUndefined();
    expect(under(nodes, trash)).toEqual([]);
  });
});

/** `state` after a write, as a store commits it. */
function commit(state: StoreState, upserts: KbNode[]): StoreState {
  const written = Effect.runSync(withSaid({ upserts, deletes: [] }, state));
  return StoreState.of(applyTx([...state.values()], rankTx(state, written)).values());
}

describe("a place in a list no commit has ranked, as a hand edit or an older kb leaves one", () => {
  const AT = "2026-12-28T00:00:00.000Z";
  const names = ["a", "b", "c", "d", "e"];
  const moved = (state: StoreState, plan: (nodes: IndexedNodes) => string[] | null): StoreState => {
    const nodes = IndexedNodes.over(state);
    const written = plan(nodes) ?? [];
    return commit(
      state,
      written.flatMap((id) => nodes.get(id) ?? []),
    );
  };
  const lists: Readonly<Record<string, (rows: KbNode[]) => KbNode[]>> = {
    "under a node": (rows) => [node("list", names), ...rows],
    "at the top level": (rows) => [{ ...node("list"), order: "0b" }, ...rows],
  };
  /** Rows with no rank, or some of them with one no commit could have given. */
  const rowsOf: Readonly<Record<string, (id: string) => KbNode>> = {
    "with no rank": (id) => node(id),
    "with ranks of a hand's": (id) => (id < "d" ? { ...node(id), order: `${id}0` } : node(id)),
  };
  for (const [where, listed] of Object.entries(lists))
    for (const [how, row] of Object.entries(rowsOf))
      test(`${where}, ${how}, is kept: what goes to Trash comes back to it`, () => {
        for (const gone of [["b"], ["a"], ["e"], ["b", "c"], ["d", "c", "b"], ["a", "e", "c"]]) {
          let state = StoreState.of([{ ...node(trash), order: "0a" }, ...listed(names.map(row))]);
          const parent = where === "under a node" ? "list" : null;
          for (const id of gone)
            state = moved(state, (nodes) =>
              planNodeMove(nodes, nodes.get(id) ?? node(id), { parent: trash }, AT),
            );
          for (const id of gone) state = moved(state, (nodes) => planReturn(nodes, id, AT));
          const now = siblingSlots(state.values(), parent).map(({ id }) => id);
          expect([gone, now.filter((id) => names.includes(id))]).toEqual([gone, names]);
        }
      });
});

test("a field keeps what it names unless its node says otherwise", () => {
  expect(isWeakField(undefined)).toBe(false);
  expect(isWeakField(node("f"))).toBe(false);
  expect(isWeakField(node("f", [], { [weakField]: [{ t: "bool", v: false }] }))).toBe(false);
  expect(isWeakField(node("f", [], { [weakField]: [{ t: "bool", v: true }] }))).toBe(true);
});
