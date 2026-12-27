/**
 * Query IR: what is read into it, the round trip of a query, rule calls, reach.
 */
import { DatalogError, isCanonicalIr as isCanonical, type Ir, type IrQuery } from "@kb/datalog";
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { answered, DIALECT, parse, print, rowsOf } from "./host.ts";
import { to, type MemoryFacts } from "./memory-facts.ts";
import { node, outline, type OutlineNode } from "./outline.ts";

const isCanonicalIr = (ir: IrQuery) => isCanonical(ir, DIALECT);

/** The rows `ir` answers over `facts`. */
const run = (facts: MemoryFacts, ir: Ir, ...inputs: readonly unknown[]) =>
  answered(facts, ir, ...inputs).rows;

function sortedRows(raw: unknown): unknown[][] {
  if (!Array.isArray(raw)) return [];
  const rows = raw.filter((r): r is unknown[] => Array.isArray(r));
  return [...rows].toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

describe("parseEdn subset vs raw", () => {
  test("malformed EDN is raw, not a throw", () => {
    expect(parse("[:find ?x :where").kind).toBe("raw");
  });
});

/** The value of the one pattern in `[:find ?n :where [?n :a <literal>]]`, or the IR kind when it does not parse. */
function literalValue(literal: string): unknown {
  const ir = parse(`[:find ?n :where [?n :a ${literal}]]`);
  if (ir.kind !== "query") return ir.kind;
  const [clause] = ir.where;
  return clause?.kind === "pattern" ? clause.value : clause;
}

describe("the reader reads EDN literals as EDN means them", () => {
  test.each([
    [String.raw`"a\nb"`, "a\nb"],
    [String.raw`"tab\there"`, "tab\there"],
    [String.raw`"cr\r"`, "cr\r"],
    [String.raw`"say \"hi\""`, 'say "hi"'],
    [String.raw`"back\\slash"`, "back\\slash"],
    [String.raw`"été"`, "été"],
    [String.raw`"\b\f"`, "\b\f"],
  ])("the string %s", (literal, value) => {
    expect(literalValue(literal)).toEqual({ t: "str", value });
  });

  test.each([String.raw`"\q"`, String.raw`"\u12"`, String.raw`"\uZZZZ"`])(
    "an escape EDN does not define (%s) is not read: the query is raw",
    (literal) => {
      expect(literalValue(literal)).toBe("raw");
    },
  );

  test("every number String(n) prints reads back as n", () => {
    fc.assert(
      fc.property(
        fc.double({ noNaN: true, noDefaultInfinity: true }).filter((n) => !Object.is(n, -0)),
        (n) => {
          expect(literalValue(String(n))).toEqual({ t: "num", value: n });
        },
      ),
    );
  });

  test.each([
    ["1e-7", 1e-7],
    ["1e+21", 1e21],
    ["-2.5", -2.5],
    ["+3", 3],
    ["1.", 1],
    ["12N", 12],
    ["1.5M", 1.5],
    ["3/2", 1.5],
    ["0x1F", 31],
  ])("the number %s", (literal, value) => {
    expect(literalValue(literal)).toEqual({ t: "num", value });
  });

  test("a sign not followed by a digit starts a symbol", () => {
    const ir = parse("[:find ?a :where (- ?a ?b) [?a :node/id ?b]]");
    expect(ir.kind === "query" && ir.where[0]).toEqual({
      kind: "rule",
      name: "-",
      args: [
        { t: "var", name: "a" },
        { t: "var", name: "b" },
      ],
    });
  });

  test.each(["1e", "010", "1/0", "1e400", "1-2"])(
    "%s is no number: the query is raw",
    (literal) => {
      expect(literalValue(literal)).toBe("raw");
    },
  );

  test("an escaped string matches the text it stands for", () => {
    const facts = outline([
      node("two-lines", { text: "one\ntwo" }),
      node("one-line", { text: "n" }),
    ]);
    const edn = String.raw`[:find ?id :where [?n :node/text "one\ntwo"] [?n :node/id ?id]]`;
    expect(rowsOf(facts, edn)).toEqual([["two-lines"]]);
  });
});

type GenClause = IrQuery["where"][number];

function boundNames(where: readonly GenClause[]): string[] {
  const bound = new Set<string>();
  for (const c of where) {
    if (c.kind === "pattern") {
      bound.add(c.entity);
      if (c.value.t === "var") bound.add(c.value.name);
    } else if (c.kind === "children") {
      bound.add(c.parent);
      bound.add(c.child);
    } else if (c.kind === "reach") {
      bound.add(c.from);
      bound.add(c.to);
    }
  }
  return [...bound];
}

function pattern(
  entity: string,
  attr: string,
  value: { t: "var"; name: string } | { t: "str"; value: string } | { t: "blank" },
): GenClause {
  return { kind: "pattern", entity, attr, value };
}

/** True one time in four: the clause kinds that narrow most, so most generated queries still answer rows. */
const rarely = fc.integer({ min: 0, max: 3 }).map((n) => n === 0);

const shapeArb = fc.record({
  idLiteral: fc.option(fc.constantFrom("n.todo", "p", "a"), { nil: null }),
  text: fc.constantFrom("omit", "var", "a todo", "leaf"),
  typeJoin: fc.boolean(),
  mentionsJoin: fc.boolean(),
  children: fc.boolean(),
  reach: fc.boolean(),
  hasChild: rarely,
  textHas: fc.option(
    fc.record({
      fn: fc.constantFrom(
        "clojure.string/includes?" as const,
        "my/includes-ci?" as const,
        "clojure.string/starts-with?" as const,
        "clojure.string/ends-with?" as const,
        "not=" as const,
        "<" as const,
      ),
      needle: fc.constantFrom("o", "a", "leaf", "[["),
    }),
    { nil: null, freq: 3 },
  ),
  noneOf: rarely,
  anyOf: rarely,
  recent: rarely,
});

type QueryShape = typeof shapeArb extends fc.Arbitrary<infer Shape> ? Shape : never;

function clausesFor(shape: QueryShape): GenClause[] {
  const where: GenClause[] = [
    pattern(
      "n",
      ":node/id",
      shape.idLiteral === null ? { t: "var", name: "id" } : { t: "str", value: shape.idLiteral },
    ),
  ];
  if (shape.text === "var") where.push(pattern("n", ":node/text", { t: "var", name: "text" }));
  else if (shape.text !== "omit")
    where.push(pattern("n", ":node/text", { t: "str", value: shape.text }));
  if (shape.typeJoin) {
    where.push(pattern("n", ":f/sys.f.type", { t: "var", name: "t" }));
    where.push(pattern("t", ":node/id", { t: "var", name: "tid" }));
  }
  if (shape.mentionsJoin) {
    where.push(pattern("n", ":node/mentions", { t: "var", name: "m" }));
    where.push(pattern("m", ":node/id", { t: "var", name: "mid" }));
  }
  if (shape.children) {
    where.push(pattern("p", ":node/id", { t: "str", value: "p" }));
    where.push({ kind: "children", parent: "p", child: "c", order: "o" });
    where.push(pattern("c", ":node/id", { t: "var", name: "cid" }));
  }
  if (shape.reach) {
    where.push(pattern("root", ":node/id", { t: "str", value: "a" }));
    where.push({ kind: "reach", from: "root", to: "reached", edge: ":node/mentions" });
    where.push(pattern("reached", ":node/id", { t: "var", name: "rid" }));
  }
  if (shape.hasChild) where.push(pattern("n", ":node/child", { t: "blank" }));
  if (shape.textHas !== null) {
    where.push(pattern("n", ":node/text", { t: "var", name: "text2" }));
    where.push({
      kind: "predicate",
      fn: shape.textHas.fn,
      args: [
        { t: "var", name: "text2" },
        { t: "str", value: shape.textHas.needle },
      ],
    });
  }
  if (shape.noneOf) {
    // "none of": not (A or B), each branch with its own variables.
    where.push({
      kind: "not",
      join: ["n"],
      clauses: [
        {
          kind: "or",
          join: ["n"],
          branches: [
            [pattern("n", ":node/text", { t: "str", value: "leaf" })],
            [
              pattern("x", ":node/id", { t: "str", value: "a" }),
              { kind: "reach", from: "x", to: "n", edge: ":node/mentions" },
            ],
          ],
        },
      ],
    });
  }
  if (shape.recent) {
    // "created in the last 7 days": a window over two functions of the host that read its clock.
    where.push(pattern("n", ":node/created-at", { t: "var", name: "text_c" }));
    where.push({
      kind: "predicate",
      fn: "my/days-ago",
      args: [{ t: "num", value: 7 }],
      bind: "text_s1",
    });
    where.push({ kind: "predicate", fn: "my/now", args: [], bind: "text_s2" });
    where.push({
      kind: "predicate",
      fn: "<=",
      args: [
        { t: "var", name: "text_s1" },
        { t: "var", name: "text_c" },
      ],
    });
    where.push({
      kind: "predicate",
      fn: "<=",
      args: [
        { t: "var", name: "text_c" },
        { t: "var", name: "text_s2" },
      ],
    });
  }
  if (shape.anyOf) {
    where.push({
      kind: "or",
      join: ["n"],
      branches: [
        [pattern("n", ":f/sys.f.type", { t: "blank" })],
        [
          pattern("q", ":node/id", { t: "str", value: "p" }),
          { kind: "children", parent: "q", child: "n", order: "qo" },
        ],
        [
          {
            kind: "predicate",
            fn: "missing?",
            args: [{ t: "src" }, { t: "var", name: "n" }, { t: "attr", value: ":node/children" }],
          },
        ],
      ],
    });
  }
  return where;
}

function queryFor(where: GenClause[], find: string[]): IrQuery {
  return {
    kind: "query",
    find: find.map((name) => ({ kind: "var", name })),
    where,
  };
}

const irArb = shapeArb.chain((shape) => {
  const where = clausesFor(shape);
  const names = boundNames(where);
  return fc
    .uniqueArray(fc.constantFrom(...names), {
      minLength: 1,
      maxLength: Math.min(2, names.length),
    })
    .map((find) => queryFor(where, find));
});

describe("the canonical domain is what parseEdn produces", () => {
  test("the generator produces only canonical IR", () => {
    fc.assert(fc.property(irArb, (ir) => isCanonicalIr(ir)));
  });

  const base = parse(
    '[:find ?id ?t :where [?p :node/id "p"] [?p :node/child ?c] [?p :node/child-order ?o] [?c :node/id ?id] [?c :node/text ?t]]',
  );

  test("children beside a pattern it would collapse is outside the domain", () => {
    if (base.kind !== "query") throw new Error("expected IR");
    const where = [...base.where, pattern("p", ":node/child", { t: "var", name: "d" })];
    expect(isCanonicalIr({ ...base, where })).toBe(false);
  });

  test("a variable or keyword the reader would not read back is outside the domain", () => {
    if (base.kind !== "query") throw new Error("expected IR");
    expect(
      isCanonicalIr({ ...base, where: [pattern("p q", ":node/id", { t: "var", name: "id" })] }),
    ).toBe(false);
    expect(isCanonicalIr({ ...base, where: [pattern("p", ":", { t: "var", name: "id" })] })).toBe(
      false,
    );
    expect(
      isCanonicalIr({
        ...base,
        where: [
          { kind: "pattern", entity: "p", attr: ":a", value: { t: "num", value: Number.NaN } },
        ],
      }),
    ).toBe(false);
  });
});

const STORE_IDS = ["sys.tag", "n.todo", "p", "c1", "c2", "a", "b", "c"];

/** A small graph over `STORE_IDS`: texts, mentions, children, and tag refs, all drawn. */
const storeArb: fc.Arbitrary<OutlineNode[]> = fc.tuple(
  ...STORE_IDS.map((id) =>
    fc
      .record({
        text: fc.constantFrom(id, "a todo", "leaf"),
        mentions: fc.constantFrom([], [], ["b"], ["c"], ["a", "c2"]),
        children: fc.subarray(
          STORE_IDS.filter((other) => other !== id),
          { maxLength: 3 },
        ),
        tagged: fc.boolean(),
      })
      .map(({ text, mentions, children, tagged }) =>
        node(id, {
          text,
          mentions,
          children,
          fields: tagged ? { "sys.f.type": [to("sys.tag")] } : {},
        }),
      ),
  ),
);

const exampleShape: QueryShape = {
  idLiteral: null,
  text: "omit",
  typeJoin: false,
  mentionsJoin: false,
  children: false,
  reach: false,
  hasChild: false,
  textHas: null,
  noneOf: false,
  anyOf: false,
  recent: false,
};

const examples: { name: string; shape: Partial<QueryShape>; find: string[] }[] = [
  { name: "literal text pattern", shape: { text: "a todo" }, find: ["id"] },
  { name: "type join", shape: { typeJoin: true }, find: ["id", "tid"] },
  { name: "mentions join", shape: { mentionsJoin: true }, find: ["id", "mid"] },
  { name: "ordered children", shape: { idLiteral: "p", children: true }, find: ["cid"] },
  { name: "transitive reach", shape: { idLiteral: "a", reach: true }, find: ["rid"] },
  { name: "child pattern", shape: { hasChild: true }, find: ["id"] },
  {
    name: "text predicate",
    shape: { textHas: { fn: "clojure.string/includes?", needle: "o" } },
    find: ["text2"],
  },
  { name: "not with an or join", shape: { noneOf: true }, find: ["id"] },
  { name: "or join with different clause kinds", shape: { anyOf: true }, find: ["id"] },
  { name: "recent creation window", shape: { recent: true }, find: ["id"] },
];

describe("property 3: printing keeps the answer", () => {
  test.each(examples)("$name yields rows before and after round-trip", ({ shape, find }) => {
    const facts = outline([
      node("sys.tag"),
      node("n.todo", { text: "a todo", fields: { "sys.f.type": [to("sys.tag")] } }),
      node("p", { children: ["c1", "c2"] }),
      node("c1", { text: "leaf" }),
      node("c2", { createdAt: "2025-12-01T00:00:00.000Z" }),
      node("a", { mentions: ["b"] }),
      node("b", { mentions: ["c2"] }),
    ]);
    const ir = queryFor(clausesFor({ ...exampleShape, ...shape }), find);
    const rows = sortedRows(run(facts, ir));
    expect(rows.length).toBeGreaterThan(0);
    expect(sortedRows(run(facts, parse(print(ir))))).toEqual(rows);
  });

  test("rows of parse(print(ir)) equal the rows of ir, over a generated store", () => {
    const outcome = (facts: MemoryFacts, ir: Ir) => {
      try {
        return { rows: sortedRows(run(facts, ir)) };
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    };
    fc.assert(
      fc.property(irArb, storeArb, (ir, store) => {
        const facts = outline(store);
        const expected = outcome(facts, ir);
        expect(outcome(facts, parse(print(ir)))).toEqual(expected);
      }),
      { numRuns: 100 },
    );
  });
});

describe("a number is never a node", () => {
  const facts = outline([
    node("a", { fields: { "fld.status": ["doing"] } }),
    node("b", { fields: { "fld.status": ["doing"] } }),
    node("c", { fields: { "fld.status": ["doing"] } }),
  ]);
  const edn = "[:find ?v (count ?n) :where [?n :f/fld.status ?v]]";

  test("a count is a count, by IR or by EDN", () => {
    const raw = rowsOf(facts, edn);
    const ir = parse(edn);
    expect(ir.kind).toBe("query");
    const typed = run(facts, ir);
    expect(sortedRows(raw)).toEqual([["doing", 3]]);
    expect(sortedRows(typed)).toEqual([["doing", 3]]);
  });

  test("a number field's value stays a number, and a ref field's value is the node it names", () => {
    const held = outline([
      node("a", { fields: { "f.n": [1], "f.r": [to("b")] } }),
      node("b", { fields: { "f.n": [2] } }),
    ]);
    expect(
      sortedRows(rowsOf(held, "[:find ?id ?n :where [?e :node/id ?id] [?e :f/f.n ?n]]")),
    ).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
    expect(rowsOf(held, "[:find ?id ?r :where [?e :node/id ?id] [?e :f/f.r ?r]]")).toEqual([
      ["a", "b"],
    ]);
  });
});

describe("reach is a closure", () => {
  const facts = outline([
    node("a", { mentions: ["b"] }),
    node("b", { mentions: ["c"] }),
    node("c", { text: "leaf" }),
  ]);

  test("constructed reach IR returns the closure", () => {
    const ir: IrQuery = {
      kind: "query",
      find: [{ kind: "var", name: "id" }],
      where: [
        { kind: "pattern", entity: "root", attr: ":node/id", value: { t: "str", value: "a" } },
        { kind: "reach", from: "root", to: "n", edge: ":node/mentions" },
        { kind: "pattern", entity: "n", attr: ":node/id", value: { t: "var", name: "id" } },
      ],
    };
    const rows = run(facts, ir);
    expect(
      sortedRows(rows)
        .map((r) => r[0])
        .toSorted((x, y) => String(x).localeCompare(String(y))),
    ).toEqual(["b", "c"]);
  });
});

function reachIr(root: string, edge: string, extra: Partial<IrQuery> = {}): IrQuery {
  return {
    kind: "query",
    find: [{ kind: "var", name: "id" }],
    ...extra,
    where: [
      { kind: "pattern", entity: "root", attr: ":node/id", value: { t: "str", value: root } },
      { kind: "reach", from: "root", to: "n", edge },
      { kind: "pattern", entity: "n", attr: ":node/id", value: { t: "var", name: "id" } },
      ...(extra.where ?? []),
    ],
  };
}

function ids(rows: unknown): unknown[] {
  return sortedRows(rows)
    .map((r) => r[0])
    .toSorted((x, y) => String(x).localeCompare(String(y)));
}

describe("reach steps through nodes only", () => {
  const facts = outline([
    node("a", {
      fields: {
        parent: [to("b"), to("ghost")],
      },
    }),
    node("b", { fields: { parent: [to("c")] } }),
    node("c", { fields: { parent: [to("gone")] } }),
  ]);

  test("a dangling ref is neither followed nor returned", () => {
    expect(ids(run(facts, reachIr("a", ":f/parent")))).toEqual(["b", "c"]);
    const bare: IrQuery = {
      kind: "query",
      find: [{ kind: "var", name: "n" }],
      where: [
        { kind: "pattern", entity: "root", attr: ":node/id", value: { t: "str", value: "a" } },
        { kind: "reach", from: "root", to: "n", edge: ":f/parent" },
      ],
    };
    expect(ids(run(facts, bare))).toEqual(["b", "c"]);
  });

  test("the bounded form skips dangling refs too", () => {
    const ir = reachIr("a", ":f/parent");
    const where = ir.where.map((c) => (c.kind === "reach" ? { ...c, maxHops: 5 } : c));
    expect(ids(run(facts, { ...ir, where }))).toEqual(["b", "c"]);
  });
});

describe("reach shares the % slot with the caller's rules", () => {
  const facts = outline([
    node("a", { mentions: ["b"] }),
    node("b", { mentions: ["c"] }),
    node("c", { text: "leaf" }),
  ]);
  const leafRule = `[[(leaf ?n) [?n :node/text "leaf"]]]`;

  test("a declared % receives both rule sets", () => {
    const ir = reachIr("a", ":node/mentions", {
      in: ["%"],
      where: [{ kind: "rule", name: "leaf", args: [{ t: "var", name: "n" }] }],
    });
    expect(ids(run(facts, ir, leafRule))).toEqual(["c"]);
  });

  test("% declared after another input still lines up", () => {
    const ir = reachIr("a", ":node/mentions", {
      in: ["text", "%"],
      where: [
        { kind: "pattern", entity: "n", attr: ":node/text", value: { t: "var", name: "text" } },
      ],
    });
    expect(ids(run(facts, ir, "leaf", "[]"))).toEqual(["c"]);
  });
});

describe("children clause replaces the cartesian join", () => {
  const facts = outline([
    node("p", { children: ["c1", "c2", "c3"] }),
    node("c1"),
    node("c2"),
    node("c3"),
  ]);
  const cartesian = `[:find ?cId ?ord :where [?p :node/id "p"] [?p :node/child ?c] [?p :node/child-order ?ord] [?c :node/id ?cId]]`;

  test("parse collapses child+child-order to children, one row per child", () => {
    const ir = parse(cartesian);
    expect(ir.kind).toBe("query");
    if (ir.kind !== "query") return;
    expect(ir.where.some((c) => c.kind === "children")).toBe(true);
    const rows = run(facts, ir);
    expect(sortedRows(rows)).toHaveLength(3);
  });

  test("child-order as the last clause still collapses", () => {
    const lastClause = `[:find ?id ?i :where [?p :node/id "p"] [?p :node/child ?c] [?c :node/id ?id] [?p :node/child-order ?i]]`;
    const ir = parse(lastClause);
    expect(ir.kind).toBe("query");
    if (ir.kind !== "query") return;
    expect(ir.where.some((c) => c.kind === "children")).toBe(true);
    // The find is kept as written; the order variable gets no column.
    expect(ir.find.some((p) => p.kind === "var" && p.name === "i")).toBe(true);
    expect(rowsOf(facts, lastClause)).toEqual([["c1"], ["c2"], ["c3"]]);
  });
});

/** A find naming the order of a children clause in each branch of a plain `or`, then `extra`. */
const inOr = (extra: string) =>
  `[:find ?id ?o :where (or (and [?p :node/id "p"] [?p :node/child ?c] [?p :node/child-order ?o]) (and [?p :node/id "q"] [?p :node/child ?c] [?p :node/child-order ?o])) [?c :node/id ?id]${extra}]`;

describe("a find variable gets a column unless it is a children clause's order", () => {
  const facts = outline([node("p", { text: "parent", children: ["c1", "c2", "c3"] }), node("c1")]);

  test("a variable bound only by :in is a column", () => {
    const edn = '[:find ?t ?x :in $ ?x :where [?e :node/text ?t] [?e :node/id "p"]]';
    expect(rowsOf(facts, edn, 7)).toEqual([["parent", 7]]);
  });

  test("a :node/child-order pattern without a :node/child one is kept, not dropped", () => {
    const edn = '[:find ?o :where [?p :node/id "p"] [?p :node/child-order ?o]]';
    expect(sortedRows(rowsOf(facts, edn))).toEqual([[0]]);
  });

  const family = outline([node("p", { children: ["c1", "c2"] }), node("c1"), node("c2")]);

  test("the order of a children clause inside a plain or branch has no column", () => {
    const edn = inOr("");
    expect(sortedRows(rowsOf(family, edn))).toEqual([["c1"], ["c2"]]);
  });

  test("that order keeps its column when another clause binds it", () => {
    const edn = inOr(" [(= 1 1) ?o]");
    expect(sortedRows(rowsOf(family, edn))).toEqual([
      ["c1", true],
      ["c2", true],
    ]);
  });

  test("the order of a children clause in an or-join branch, off its vector, is private to it", () => {
    const edn =
      '[:find ?id ?o :where (or-join [?c] (and [?p :node/id "p"] [?p :node/child ?c] [?p :node/child-order ?o])) [?c :node/id ?id] [?c :node/text ?o]]';
    expect(sortedRows(rowsOf(family, edn))).toEqual([
      ["c1", "c1"],
      ["c2", "c2"],
    ]);
  });

  test("a variable nothing binds is the engine's error, as in raw EDN", () => {
    const edn = "[:find ?id ?nowhere :where [?n :node/id ?id]]";
    expect(() => rowsOf(facts, edn)).toThrow(DatalogError);
    expect(() => rowsOf(facts, edn)).toThrow(/unknown vars/);
  });
});

const RULES_SUBTAG = `[[(subtag ?child ?parent) [?child :f/sys.f.onto.extends ?parent]]
                       [(subtag ?child ?parent) [?child :f/sys.f.onto.extends ?mid] (subtag ?mid ?parent)]
                       [(has-tag ?n ?tag) [?n :f/sys.f.type ?tag]]
                       [(has-tag ?n ?tag) [?n :f/sys.f.type ?sub] (subtag ?sub ?tag)]]`;

describe("what a rule binds is answered as what it is", () => {
  const facts = outline([
    node("tag-root", { text: "root-tag" }),
    node("tag-child", {
      text: "child-tag",
      fields: { "sys.f.onto.extends": [to("tag-root")] },
    }),
    node("n-tagged", {
      text: "tagged",
      fields: { "sys.f.type": [to("tag-child")] },
    }),
    node("n-direct", {
      text: "direct",
      fields: { "sys.f.type": [to("tag-root")] },
    }),
  ]);

  test("a node bound only by the rule is its id", () => {
    const edn = `[:find ?n :in $ % ?tagId :where [?tag :node/id ?tagId] (has-tag ?n ?tag)]`;
    const ir = parse(edn);
    expect(ir.kind).toBe("query");
    if (ir.kind !== "query") return;
    const rows = run(facts, ir, RULES_SUBTAG, "tag-root");
    expect(sortedRows(rows)).toEqual([["n-direct"], ["n-tagged"]]);
  });
});
