/** What being in Trash means, and what a root there says of where it was (DESIGN.md → Removal). */
import { describe, expect, test } from "bun:test";
import {
  IndexedNodes,
  isWeakField,
  resolveFieldIn,
  resolveTagIn,
  SYSTEM_IDS,
  trashProvenanceOf,
  trashRootOf,
  trashedIn,
  type KbNode,
} from "@kb/model";
import { StoreState } from "../src/store-state.ts";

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

  test("is not known without a day, or with one that is no date", () => {
    expect(trashProvenanceOf(undefined)).toBeUndefined();
    expect(trashProvenanceOf(node("n"))).toBeUndefined();
    expect(trashProvenanceOf(node("n", [], { [trashFromField]: from }))).toBeUndefined();
    const never = [{ t: "str" as const, v: "2026-02-30" }];
    expect(trashProvenanceOf(node("n", [], { [trashAtField]: never }))).toBeUndefined();
  });
});

test("a field keeps what it names unless its node says otherwise", () => {
  expect(isWeakField(undefined)).toBe(false);
  expect(isWeakField(node("f"))).toBe(false);
  expect(isWeakField(node("f", [], { [weakField]: [{ t: "bool", v: false }] }))).toBe(false);
  expect(isWeakField(node("f", [], { [weakField]: [{ t: "bool", v: true }] }))).toBe(true);
});
