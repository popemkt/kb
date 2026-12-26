/**
 * `(reach ?from <edge> ?to [max])` as EDN: parse → IR → rows, through the
 * same reading of a query every host calls.
 */
import { describe, expect, test } from "bun:test";
import { DatalogError, type Value } from "@kb/datalog";
import { parse, rowsOf } from "./host.ts";
import { to, type MemoryFacts } from "./memory-facts.ts";
import { node, outline } from "./outline.ts";

/** `p0 -parent-> p1 -parent-> … -parent-> p<n>`: a lineage over a ref field. */
function lineage(n: number): MemoryFacts {
  return outline(
    Array.from({ length: n + 1 }, (_, i) =>
      node(`p${i}`, i < n ? { fields: { parent: [to(`p${i + 1}`)] } } : {}),
    ),
  );
}

function firstColumn(rows: unknown[][]): string[] {
  return rows.map((r) => String(r[0])).toSorted();
}

const ANCESTORS = (root: string, max = "") =>
  `[:find ?id :where [?me :node/id "${root}"] (reach ?me :f/parent ?a${max}) [?a :node/id ?id]]`;

describe("parseEdn reads the reach form", () => {
  test("unbounded", () => {
    const ir = parse(`[:find ?b :where (reach ?a :node/mentions ?b)]`);
    expect(ir).toEqual({
      kind: "query",
      find: [{ kind: "var", name: "b" }],
      where: [{ kind: "reach", from: "a", to: "b", edge: ":node/mentions" }],
    });
  });

  test("bounded", () => {
    const ir = parse(`[:find ?b :where (reach ?a :f/parent ?b 3)]`);
    expect(ir.kind === "query" && ir.where[0]).toEqual({
      kind: "reach",
      from: "a",
      to: "b",
      edge: ":f/parent",
      maxHops: 3,
    });
  });

  test("a rule call named reach without an edge keyword stays a rule call", () => {
    const ir = parse(`[:find ?b :in $ % :where (reach ?a ?b)]`);
    expect(ir.kind === "query" && ir.where[0]?.kind).toBe("rule");
  });

  test.each([
    ["zero bound", "(reach ?a :f/parent ?b 0)", /max must be a positive integer/],
    ["fractional bound", "(reach ?a :f/parent ?b 1.5)", /max must be a positive integer/],
    ["string bound", '(reach ?a :f/parent ?b "3")', /max must be a positive integer/],
    ["constant from", '(reach "p0" :f/parent ?b)', /\?from must be a variable/],
    ["constant to", '(reach ?a :f/parent "p1")', /\?to must be a variable/],
    ["extra argument", "(reach ?a :f/parent ?b 2 3)", /at most 4 arguments/],
  ])("malformed (%s) is a DatalogError naming reach", (_label, clause, message) => {
    const edn = `[:find ?b :where ${clause}]`;
    expect(() => parse(edn)).toThrow(DatalogError);
    expect(() => parse(edn)).toThrow(message);
    expect(() => rowsOf(lineage(1), edn)).toThrow(DatalogError);
    expect(() => rowsOf(lineage(1), edn)).toThrow(/^reach/);
  });

  test.each([
    [
      "beside a not clause",
      '[:find ?b :where (not [?b :node/text "x"]) (reach ?a :f/parent ?b 0)]',
    ],
    ["inside a not clause", "[:find ?b :where [?b :node/id _] (not (reach ?a :f/parent ?b 0))]"],
    [
      "inside an or branch",
      "[:find ?b :where (or-join [?b] (and [?b :node/id _] (reach ?a :f/parent ?b 0)))]",
    ],
  ])("malformed reach %s, now in the subset, is a DatalogError naming reach", (_label, edn) => {
    expect(() => parse(edn)).toThrow(/^reach: max must be a positive integer/);
  });

  test.each([
    ["a _ wildcard", "[:find ?b :where [_ :node/id ?b] (reach ?a :f/parent ?b 0)]"],
    ["a function outside PREDICATES", "[:find ?b :where [(str ?b) ?s] (reach ?a :f/parent ?b 0)]"],
    ["a :with section", "[:find ?b :where (reach ?a :f/parent ?b 0) :with ?a]"],
  ])("a malformed reach beside %s, in a raw query, is refused when it runs", (_label, edn) => {
    expect(parse(edn)).toEqual({ kind: "raw", edn });
    const facts = lineage(1);
    expect(() => rowsOf(facts, edn)).toThrow(DatalogError);
    expect(() => rowsOf(facts, edn)).toThrow(/^reach: max must be a positive integer/);
  });
});

describe("reach over a ref field", () => {
  test("a 50-hop lineage is traced to the end — no cap", () => {
    const facts = lineage(50);
    const rows = rowsOf(facts, ANCESTORS("p0"));
    expect(rows).toHaveLength(50);
    expect(firstColumn(rows)).toContain("p50");
    expect(firstColumn(rows)).not.toContain("p0");
  });

  test("a bound caps the hop count", () => {
    const facts = lineage(50);
    expect(firstColumn(rowsOf(facts, ANCESTORS("p0", " 3")))).toEqual(["p1", "p2", "p3"]);
    expect(firstColumn(rowsOf(facts, ANCESTORS("p0", " 1")))).toEqual(["p1"]);
  });

  test("the bound end may be the target: descendants walk the edge backwards", () => {
    const facts = lineage(5);
    const rows = rowsOf(
      facts,
      `[:find ?id :where [?anc :node/id "p3"] (reach ?d :f/parent ?anc) [?d :node/id ?id]]`,
    );
    expect(firstColumn(rows)).toEqual(["p0", "p1", "p2"]);
  });

  test("a cycle terminates, unbounded and bounded", () => {
    const facts = outline([
      node("x", { fields: { parent: [to("y")] } }),
      node("y", { fields: { parent: [to("z")] } }),
      node("z", { fields: { parent: [to("x")] } }),
    ]);
    expect(firstColumn(rowsOf(facts, ANCESTORS("x")))).toEqual(["x", "y", "z"]);
    expect(firstColumn(rowsOf(facts, ANCESTORS("x", " 2")))).toEqual(["y", "z"]);
    expect(firstColumn(rowsOf(facts, ANCESTORS("x", " 30")))).toEqual(["x", "y", "z"]);
  });

  test.each([
    ["a bool", false],
    ["a number", 99],
    ["a string", "p1"],
  ] as [string, Value][])("%s on the edge is neither followed nor returned", (_label, value) => {
    const facts = outline([
      node("p0", { fields: { parent: [value, to("p1")] } }),
      node("p1", { fields: { parent: [value] } }),
    ]);
    expect(firstColumn(rowsOf(facts, ANCESTORS("p0")))).toEqual(["p1"]);
    expect(firstColumn(rowsOf(facts, ANCESTORS("p0", " 4")))).toEqual(["p1"]);
    const bare = `[:find ?a :where [?me :node/id "p1"] (reach ?me :f/parent ?a)]`;
    expect(rowsOf(facts, bare)).toEqual([]);
  });

  test("a stored number is not a node", () => {
    const facts = outline([node("p0", { fields: { parent: [2] } }), node("p1")]);
    expect(firstColumn(rowsOf(facts, ANCESTORS("p0")))).toEqual([]);
  });

  test("a number beside a reference in one field is neither followed nor confused with it", () => {
    const holder = node("p0", { fields: { parent: [to("p1"), 1] } });
    const facts = outline([holder, node("p1")]);
    expect(rowsOf(facts, '[:find ?v :where [?h :node/id "p0"] [?h :f/parent ?v]]')).toEqual([
      [1],
      ["p1"],
    ]);
    expect(firstColumn(rowsOf(facts, ANCESTORS("p0")))).toEqual(["p1"]);
    for (const n of [0, 1, 2]) {
      const holding = rowsOf(facts, `[:find ?n :where [?n :f/parent ${n}]]`);
      expect(holding).toEqual(n === 1 ? [["p0"]] : []);
    }
  });

  test("the largest whole number a field holds is found by its literal", () => {
    const value = Number.MAX_SAFE_INTEGER;
    const facts = outline([node("p0", { fields: { parent: [value] } })]);
    expect(rowsOf(facts, `[:find ?id :where [?n :node/id ?id] [?n :f/parent ${value}]]`)).toEqual([
      ["p0"],
    ]);
  });

  test("a dangling ref on the lineage is skipped", () => {
    const facts = outline([
      node("p0", { fields: { parent: [to("p1")] } }),
      node("p1", { fields: { parent: [to("deleted")] } }),
    ]);
    expect(firstColumn(rowsOf(facts, ANCESTORS("p0")))).toEqual(["p1"]);
  });
});
