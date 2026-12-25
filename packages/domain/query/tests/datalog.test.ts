/**
 * The datalog engine (DESIGN.md → Query layer): each quirk of the dialect by
 * example, and the law. Whatever a query says and whatever was read before,
 * its answer is what the definition of datalog gives over the graph as it
 * stands (`reference-datalog.ts`), its rows in the order DESIGN.md gives them.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { DatalogError, GraphIndex, derivedWith, parseEdn } from "@kb/query";
import type { KbNode, PropValue, StoreTx } from "@kb/model";
import { programOf, rulesFrom } from "../src/datalog/program.ts";
import { KB_DIALECT } from "../src/ir/kb-dialect.ts";
import { AREAS } from "./corpora.ts";
import { CLOCK, FIXTURE } from "./datalog-fixture.ts";
import { ReferenceDatalog } from "./reference-datalog.ts";

const derived = derivedWith({});

for (const [area, cases] of AREAS) {
  describe(area, () => {
    test.each([...cases])("$query", ({ query, inputs = [], rows, says = "" }) => {
      const index = new GraphIndex(FIXTURE, { derived, clock: () => CLOCK });
      if (rows === null) {
        expect(() => index.runDatalog(query, ...inputs)).toThrow(DatalogError);
        expect(() => index.runDatalog(query, ...inputs)).toThrow(says);
      } else expect(index.runDatalog(query, ...inputs)).toEqual(rows.map((row) => [...row]));
    });
  });
}

/** `value` as the constant a query writes it. */
const written = (value: unknown): string => {
  if (!Array.isArray(value)) return JSON.stringify(value);
  const items = value.map((item) => (item === ":node/id" ? item : written(item)));
  return `[${items.join(" ")}]`;
};

describe("an input", () => {
  const texts = fc.constantFrom("a", "b", "s.doing", "s.done", "Doing", "x", "zz", ":f/status");
  const input: fc.Arbitrary<unknown> = fc.oneof(
    texts,
    fc.constantFrom(3, 5, 0, -2.5, true, false),
    texts.map((id) => [":node/id", id]),
    fc.tuple(texts, texts),
  );
  const index = new GraphIndex(FIXTURE, { derived, clock: () => CLOCK });
  const answers = (query: string, ...inputs: unknown[]) =>
    new Set(index.runDatalog(query, ...inputs).map((row) => JSON.stringify(row)));

  test("means what the constant in its place means", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          "[?n :f/status ?x] [?n :node/id ?id]",
          "[?n :f/est ?x] [?n :node/id ?id]",
          "[?n :node/child ?x] [?n :node/id ?id]",
          "[?x :node/id ?id]",
          "[?n :node/text ?x] [?n :node/id ?id]",
          "[?n :node/id ?id] (not [?n :f/status ?x])",
          "[?n :node/id ?id] [?n :f/status ?s] [(= ?s ?x)]",
          "[?n :node/id ?id] [?n ?a ?x]",
        ),
        input,
        input,
        (where, one, other) => {
          const constant = (value: unknown) =>
            answers(`[:find ?id :where ${where.replace("?x", written(value))}]`);
          const both = new Set([...constant(one), ...constant(other)]);
          expect(answers(`[:find ?id :in $ ?x :where ${where}]`, one)).toEqual(constant(one));
          expect(answers(`[:find ?id :in $ [?x ...] :where ${where}]`, [one, other])).toEqual(both);
          expect(answers(`[:find ?id :in $ [_ ?x] :where ${where}]`, [one, other])).toEqual(
            constant(other),
          );
        },
      ),
      { numRuns: 400 },
    );
  });
});

describe("a field named like an object's member", () => {
  test.each(["constructor", "toString", "__proto__"])("%s is a field like any other", (id) => {
    const plain = { text: "", children: [], createdAt: "", updatedAt: "" };
    const held: KbNode["props"] = Object.fromEntries([[id, [{ t: "str", v: "x" }]]]);
    const index = new GraphIndex(
      [
        { ...plain, id: "without", props: {} },
        { ...plain, id: "with", props: held },
      ],
      { derived },
    );
    expect(index.runDatalog(`[:find ?n ?v :where [?n :f/${id} ?v]]`)).toEqual([["with", "x"]]);
    expect(index.runDatalog(`[:find ?a :where [?n ?a "x"]]`)).toEqual([[`:f/${id}`]]);
    expect(
      index.runDatalog(`[:find ?n :where [?n :node/id _] [(missing? $ ?n :f/${id})]]`),
    ).toEqual([["without"]]);
  });
});

const IDS = ["a", "b", "c", "t.x", "t.y"];
const TEXTS = ["draft", "Doing", "", "see [[a]]", "[[b]] [[c]]", "a"];
const AT = "2026-10-20T10:00:00.000Z";
const NODES = ["n", "m", "o"];
const VALUES = ["v", "w"];
const EDGES = [":node/child", ":node/mentions", ":node/is", ":f/rel"];
const OTHER_ENDS = [":node/_child", ":node/_mentions", ":f/_rel"];
const SCALARS = [":f/s", ":f/est", ":f/mix", ":node/text", ":node/id"];

const RULES = `[[(up ?a ?b) [?a :node/child ?b]] [(up ?a ?b) [?a :node/child ?c] (up ?c ?b)]
  [(kin ?a ?b) [?a :node/child ?b]] [(kin ?a ?b) [?b :node/mentions ?a]]
  [(odd ?a ?b) [?a :f/rel ?b] [?b :node/id _]] [(odd ?a ?b) [?a :f/rel ?c] (even ?c ?b)]
  [(even ?a ?b) [?a :f/rel ?c] (odd ?c ?b)]
  [(lone ?a ?b) [?a :node/mentions ?b] (not (kin ?a ?b))]]`;

/** What a program is drawn with: one choice at a time, each shrunk on its own. */
interface Draw {
  readonly of: <T>(from: readonly T[]) => T;
  readonly count: (max: number) => number;
  readonly chance: (outOf: number) => boolean;
}

const drawn = (g: fc.GeneratorValue): Draw => ({
  of: (from) => g(() => fc.constantFrom(...from)),
  count: (max) => g(fc.nat, max),
  chance: (outOf) => g(fc.nat, outOf - 1) === outOf - 1,
});

const many = <T>(d: Draw, max: number, make: () => T): T[] =>
  Array.from({ length: d.count(max) }, make);

function valueIn(d: Draw, field: string): PropValue {
  const ref = (): PropValue => ({ t: "ref", v: d.of([...IDS, "gone"]) });
  const str = (): PropValue => ({ t: "str", v: d.of(TEXTS) });
  const num = (): PropValue => ({ t: "num", v: d.of([1, 2, 3.25, -7.5]) });
  if (field === "rel") return ref();
  if (field === "s") return str();
  return field === "est" ? num() : d.of([ref, str, num])();
}

function nodeOf(d: Draw, id: string): KbNode {
  const fields = ["rel", "s", "est", "mix"].map(
    (field) => [field, many(d, 2, () => valueIn(d, field))] as const,
  );
  const tag: PropValue = { t: "ref", v: d.of(["t.x", "t.y"]) };
  const children = many(d, 3, () => d.of([...IDS, "gone"])).filter((child) => child !== id);
  return {
    id,
    text: d.of(TEXTS),
    props: {
      ...Object.fromEntries(fields.filter(([, values]) => values.length > 0)),
      ...(d.chance(2) ? { "sys.f.type": [tag] } : {}),
      ...(id === "t.x" && d.chance(2) ? { "sys.f.extends": [{ t: "ref", v: "t.y" }] } : {}),
    },
    children: [...new Set(children)],
    createdAt: AT,
    updatedAt: AT,
  };
}

function txOf(d: Draw): StoreTx {
  const id = d.of(IDS);
  return d.chance(4) ? { upserts: [], deletes: [id] } : { upserts: [nodeOf(d, id)], deletes: [] };
}

/** The variables bound so far: a clause drawn next reads one of them, so few queries are products. */
type Bound = Set<string>;

const v = (name: string): string => `?${name}`;

function known(d: Draw, bound: Bound, among: readonly string[]): string {
  const seen = among.filter((name) => bound.has(name));
  return seen.length > 0 && !d.chance(12) ? d.of(seen) : d.of(among);
}

function patternOf(d: Draw, bound: Bound): string {
  if (!bound.has("p") && d.chance(8)) return childrenOf(d, bound);
  const e = known(d, bound, NODES);
  bound.add(e);
  const attr = d.of([...EDGES, ...SCALARS]);
  if (d.chance(5)) return `[${v(e)} :node/id "${d.of([...IDS, "nobody"])}"]`;
  if (d.chance(5)) return `[${v(e)} ${attr} _]`;
  if (d.chance(5)) return `[${v(e)} ${attr} ${d.of(['"draft"', '"gone"', "1", "3.25"])}]`;
  const value = d.of(EDGES.includes(attr) ? NODES : VALUES);
  bound.add(value);
  return `[${v(e)} ${attr} ${v(value)}]`;
}

/** A parent's children in their order, of one parent or of any. */
function childrenOf(d: Draw, bound: Bound): string {
  const child = d.of(NODES);
  for (const name of ["p", child]) bound.add(name);
  const parent = d.chance(2) ? `[?p :node/id "${d.of(IDS)}"] ` : "";
  return `${parent}[?p :node/child ${v(child)}] [?p :node/child-order ?place]`;
}

function testOf(d: Draw, bound: Bound): string {
  const [a, b] = [d.of([...bound]), d.of([...bound])];
  const constant = d.of(['"draft"', '"b"', "2", '""']);
  return d.of([
    `[(missing? $ ${v(a)} ${d.of([...EDGES, ...SCALARS, ...OTHER_ENDS])})]`,
    `[(${d.of(["=", "not="])} ${v(a)} ${d.chance(2) ? v(b) : constant})]`,
    `[(${d.of(["<", ">=", "kb/includes-ci?"])} ${v(a)} ${constant})]`,
  ]);
}

function pairOf(d: Draw, bound: Bound): string {
  const [a, b] = [known(d, bound, NODES), d.of(NODES)];
  bound.add(a);
  bound.add(b);
  if (d.chance(2)) return `(${d.of(["up", "kin", "odd", "even", "lone"])} ${v(a)} ${v(b)})`;
  return `(reach ${v(a)} ${d.of(EDGES)} ${v(b)}${d.chance(3) ? ` ${1 + d.count(2)}` : ""})`;
}

/** A plain `or` whose branches each tell of one node, one of them of another variable already bound. */
function eitherOf(d: Draw, bound: Bound): string {
  const [e, other] = [d.of(NODES), d.of([...bound])];
  const about = (): string => `[${v(e)} ${d.of([...EDGES, ...SCALARS])}`;
  bound.add(e);
  return `(or ${about()} ${v(other)}] ${about()} _])`;
}

function nestedOf(d: Draw, bound: Bound, depth: number): string {
  if (d.chance(2)) {
    const about = `[${v(d.of([...bound]))} ${d.of([...EDGES, ...SCALARS])} _]`;
    return `(not ${about} ${conjunctionOf(d, new Set(bound), depth - 1, 1).join(" ")})`;
  }
  const join = [known(d, bound, NODES)];
  const inside = (): string[] =>
    conjunctionOf(d, new Set(join.filter((name) => bound.has(name))), depth - 1, 2);
  if (d.chance(2) && join.every((name) => bound.has(name))) {
    return `(not-join [${join.map(v).join(" ")}] ${inside().join(" ")})`;
  }
  // Each branch binds what the or shares, so it means the same wherever it is written.
  const branch = (): string =>
    `(and ${join.map((name) => `[${v(name)} ${d.of(EDGES)} _]`).join(" ")} ${inside().join(" ")})`;
  const or = `(or-join [${join.map(v).join(" ")}] ${branch()} ${branch()})`;
  for (const name of join) bound.add(name);
  return or;
}

function conjunctionOf(d: Draw, bound: Bound, depth: number, more: number): string[] {
  const clauses = [patternOf(d, bound)];
  for (let left = d.count(more); left > 0; left -= 1) {
    const kind = d.count(depth > 0 ? 5 : 4);
    if (kind < 2) clauses.push(patternOf(d, bound));
    else if (kind === 2) clauses.push(d.chance(4) ? eitherOf(d, bound) : pairOf(d, bound));
    else if (kind === 5) clauses.push(nestedOf(d, bound, depth));
    else clauses.push(testOf(d, bound));
  }
  return clauses;
}

function queryOf(d: Draw): string {
  const bound: Bound = new Set();
  const where = conjunctionOf(d, bound, 2, 3);
  const names = [...bound].filter(() => d.chance(2));
  const find = (names.length === 0 ? [...bound].slice(0, 1) : names).map(v).join(" ");
  return `[:find ${find} :in $ % :where ${where.join(" ")}]`;
}

describe("any query, over any graph, after any edits", () => {
  test("answers what the definition of datalog gives, in the one order of an answer", () => {
    const rules = rulesFrom(RULES);
    const attrs = derived.map(({ attr }) => attr);
    fc.assert(
      fc.property(fc.gen(), (g) => {
        const d = drawn(g);
        const nodes = IDS.filter(() => !d.chance(5)).map((id) => nodeOf(d, id));
        const index = new GraphIndex(nodes, { derived });
        const queries = Array.from({ length: 1 + d.count(3) }, () => queryOf(d));
        for (const tx of [null, ...many(d, 3, () => txOf(d))]) {
          if (tx !== null) index.applyTx(tx);
          const reference = new ReferenceDatalog(index, attrs, rules);
          for (const query of queries) {
            const rows = index.runDatalog(query, RULES).map((row) => JSON.stringify(row));
            expect({ query, rows }).toEqual({
              query,
              rows: reference.rows(programOf(parseEdn(query), KB_DIALECT, [RULES])),
            });
          }
        }
      }),
      // A failure is shrunk for as long as this allows, then reported as it stands.
      { numRuns: 300, interruptAfterTimeLimit: 20_000, markInterruptAsFailure: true },
    );
  }, 30_000);
});
