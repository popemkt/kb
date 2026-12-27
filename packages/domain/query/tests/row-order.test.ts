/**
 * The one order an answer's rows stand in (DESIGN.md → Query layer → One
 * order), by example. That it hangs on nothing but the graph and the query is
 * a property of the engine (`datalog.test.ts`) and of what an index remembers
 * (`read-set.test.ts`).
 */
import { describe, expect, test } from "bun:test";
import type { KbNode, PropValue } from "@kb/model";
import { derivedWith, GraphIndex } from "@kb/query";

const AT = "2026-01-01T00:00:00.000Z";
const ref = (v: string): PropValue => ({ t: "ref", v });
const str = (v: string): PropValue => ({ t: "str", v });
const num = (v: number): PropValue => ({ t: "num", v });
const TAGGED = { "sys.f.type": [ref("t")] };

function node(id: string, extra: Partial<KbNode> = {}): KbNode {
  return { id, text: id, props: {}, children: [], createdAt: AT, updatedAt: AT, ...extra };
}

const indexOf = (...nodes: KbNode[]) => new GraphIndex(nodes, { derived: derivedWith({}) });
const write = (index: GraphIndex, ...upserts: KbNode[]) => index.applyTx({ upserts, deletes: [] });

describe("rows stand", () => {
  const members = `[:find ?id :where [?n :node/id ?id] [?t :node/id "t"] [?n :f/sys.f.type ?t]]`;

  test("by the node's id, whenever it began to match", () => {
    const index = indexOf(
      node("t"),
      node("a", { props: TAGGED }),
      node("b"),
      node("c", { props: TAGGED }),
    );
    expect(index.runDatalog(members)).toEqual([["a"], ["c"]]);
    write(index, node("b", { props: TAGGED }));
    expect(index.runDatalog(members)).toEqual([["a"], ["b"], ["c"]]);
    index.applyTx({ upserts: [], deletes: ["a"] });
    write(index, node("a", { props: TAGGED }));
    expect(index.runDatalog(members)).toEqual([["a"], ["b"], ["c"]]);
  });

  test("by the node's id, however many come to stand between the same two", () => {
    const index = indexOf(node("a"), node("b"));
    const all = "[:find [?id ...] :where [?n :node/id ?id]]";
    const made = Array.from({ length: 200 }, (_, i) => `a${999 - i}`);
    for (const id of made) {
      index.runDatalog(all);
      write(index, node(id));
    }
    expect(index.runDatalog(all).flat()).toEqual(["a", ...made.toReversed(), "b"]);
  });

  test("by the nodes found before anything else, so no edited text moves a row", () => {
    const index = indexOf(node("b", { text: "y" }), node("a", { text: "z" }));
    const byText = `[:find ?text ?id :where [?n :node/id ?id] [?n :node/text ?text]]`;
    expect(index.runDatalog(byText)).toEqual([
      ["z", "a"],
      ["y", "b"],
    ]);
    write(index, node("b", { text: "zz" }));
    expect(index.runDatalog(byText)).toEqual([
      ["z", "a"],
      ["zz", "b"],
    ]);
  });

  test("by the other values, left to right, a kind at a time", () => {
    const values = [ref("b"), str("a"), num(10), str("Z"), num(9), { t: "bool", v: true } as const];
    const index = indexOf(node("a", { props: { f: [...values, ref("gone")] } }), node("b"));
    expect(index.runDatalog("[:find ?v :where [?n :f/f ?v]]")).toEqual([
      [true],
      [9],
      [10],
      ["Z"],
      ["a"],
      ["gone"],
      ["b"],
    ]);
  });

  test("a vector by its length, then item by item, whatever kinds the items are", () => {
    const index = indexOf(node("a", { props: { f: [{ t: "num", v: 1 }] } }), node("b"));
    const pairs = `[:find ?p :where [?n :f/f ?v] [?m :node/id ?id] (or-join [?v ?id ?p] [(tuple ?v ?id) ?p] [(tuple ?id ?v) ?p] [(tuple ?id) ?p])]`;
    expect(index.runDatalog(pairs)).toEqual([
      [["a"]],
      [["b"]],
      [[1, "a"]],
      [[1, "b"]],
      [["a", 1]],
      [["b", 1]],
    ]);
  });

  test("a set or a map by what it holds, whatever it was made from", () => {
    const index = indexOf(node("a", { props: { f: [num(3), num(1), num(2)] } }));
    const made = (call: string) =>
      index.runDatalog(`[:find ?x :where [?n :f/f ?v] [(vector ?v 1) ?l] [(${call}) ?x]]`).flat();
    expect(made("set ?l")).toEqual([[1], [1, 2], [1, 3]]);
    expect(made("hash-map ?v 0 2 ?l").map((map) => JSON.stringify(map))).toEqual([
      '{"2":[2,1]}',
      '{"1":0,"2":[1,1]}',
      '{"2":[3,1],"3":0}',
    ]);
  });

  test("as the parent lists its children, where a children clause asks for them, and again once it is reordered", () => {
    const tree = (...children: string[]) => node("p", { children });
    const index = indexOf(tree("c", "a", "b"), node("a"), node("b"), node("c"));
    const where = `:where [?p :node/id "p"] [?p :node/child ?c] [?p :node/child-order ?o] [?c :node/id ?id]`;
    const asks = [
      `[:find ?id ${where}]`,
      `[:find [?id ...] ${where}]`,
      `[:find (collect ?id) ${where}]`,
    ];
    const listed = () => asks.map((edn) => index.runDatalog(edn).flat(2));
    expect(listed()).toEqual(asks.map(() => ["c", "a", "b"]));
    write(index, tree("b", "c", "a"));
    expect(listed()).toEqual(asks.map(() => ["b", "c", "a"]));
    // Without one, a child is a node like any other.
    expect(
      index.runDatalog(
        `[:find ?id :where [?p :node/id "p"] [?p :node/child ?c] [?c :node/id ?id]]`,
      ),
    ).toEqual([["a"], ["b"], ["c"]]);
  });

  test("once each, where the first of two parents lists it", () => {
    const index = indexOf(
      node("q", { children: ["b", "a"] }),
      node("p", { children: ["c", "a"] }),
      ...["a", "b", "c"].map((id) => node(id)),
    );
    const children = "[?p :node/child ?c] [?p :node/child-order ?o]";
    expect(index.runDatalog(`[:find ?c :where ${children}]`)).toEqual([["c"], ["a"], ["b"]]);
    expect(index.runDatalog(`[:find (count ?c) :where ${children}]`)).toEqual([[3]]);
  });

  test("one row, or one value, is the first", () => {
    const index = indexOf(node("b"), node("a"));
    expect(index.runDatalog("[:find ?id . :where [?n :node/id ?id]]")).toEqual([["a"]]);
    expect(
      index.runDatalog("[:find [?id ?t] :where [?n :node/id ?id] [?n :node/text ?t]]"),
    ).toEqual([["a", "a"]]);
  });

  test("a group by what it agrees on, after the first child it sums up where a children clause asks", () => {
    const of = (v: string): Partial<KbNode> => ({ props: { f: [str(v)] } });
    const index = indexOf(
      node("p", { children: ["c", "b", "a"] }),
      node("a", of("x")),
      node("b", of("y")),
      node("c", of("x")),
    );
    const groups = `[:find ?v (collect ?c) :where [?p :node/id "p"] [?p :node/child ?c] [?c :f/f ?v]`;
    expect(index.runDatalog(`${groups}]`)).toEqual([
      ["x", ["a", "c"]],
      ["y", ["b"]],
    ]);
    write(index, node("a", of("y")), node("b", of("x")), node("c", of("y")));
    expect(index.runDatalog(`${groups} [?p :node/child-order ?o]]`)).toEqual([
      ["y", ["c", "a"]],
      ["x", ["b"]],
    ]);
  });

  test("what an aggregate lists as rows of it would, so two lists agree place for place", () => {
    const index = indexOf(node("b", { text: "x" }), node("a", { text: "y" }));
    const where = ":where [?n :node/id ?id] [?n :node/text ?text]";
    expect(index.runDatalog(`[:find ?text ?id ${where}]`)).toEqual([
      ["y", "a"],
      ["x", "b"],
    ]);
    expect(index.runDatalog(`[:find (collect ?text) (collect ?id) ${where}]`)).toEqual([
      [
        ["y", "x"],
        ["a", "b"],
      ],
    ]);
  });

  test("groups by what they agree on, and a pull reads who holds a node by their ids", () => {
    const index = indexOf(node("t"), node("s"), node("c", { props: TAGGED }));
    write(index, node("a", { props: TAGGED }), node("b", { props: { "sys.f.type": [ref("s")] } }));
    expect(
      index.runDatalog("[:find (count ?n) ?t (collect ?n) :where [?n :f/sys.f.type ?t]]"),
    ).toEqual([
      [1, "s", ["b"]],
      [2, "t", ["a", "c"]],
    ]);
    expect(index.runDatalog(`[:find (pull ?t [:f/_sys.f.type]) :where [?t :node/id "t"]]`)).toEqual(
      [[{ ":f/_sys.f.type": ["a", "c"] }]],
    );
  });
});
