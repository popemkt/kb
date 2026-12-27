/**
 * The engine: each quirk of the dialect by example, and its laws. Whatever a
 * query says, its answer is what the definition of datalog gives over the
 * graph (`reference-datalog.ts`), its rows in the order DESIGN.md → Query
 * layer gives them; and it stays the answer until a change touches what the
 * run read.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { DatalogError, programOf, runProgram, touches, type StatedFact } from "@kb/datalog";
import { rulesFrom } from "../src/program.ts";
import { AREAS } from "./corpora.ts";
import { FIXTURE } from "./datalog-fixture.ts";
import { drawn, edited, graphOf, many, queryOf, RULES, RUNS } from "./drawn.ts";
import { DIALECT, FUNCTIONS, parse, rowsOf } from "./host.ts";
import { ID, MemoryFacts } from "./memory-facts.ts";
import { factsOf, node, outline } from "./outline.ts";
import { ReferenceDatalog } from "./reference-datalog.ts";

for (const [area, cases] of AREAS) {
  describe(area, () => {
    test.each([...cases])("$query", ({ query, inputs = [], rows, says = "" }) => {
      const answer = () => rowsOf(FIXTURE, query, ...inputs);
      if (rows === null) {
        expect(answer).toThrow(DatalogError);
        expect(answer).toThrow(says);
      } else expect(answer()).toEqual(rows.map((row) => [...row]));
    });
  });
}

/** `value` as the constant a query writes it. */
const written = (value: unknown): string => {
  if (!Array.isArray(value)) return JSON.stringify(value);
  const items = value.map((item) => (item === ":node/id" ? item : written(item)));
  return `[${items.join(" ")}]`;
};

/** The rows of `query` over the fixture, in no order. */
const answers = (query: string, ...inputs: unknown[]) =>
  new Set(rowsOf(FIXTURE, query, ...inputs).map((row) => JSON.stringify(row)));

describe("an input", () => {
  const texts = fc.constantFrom("a", "b", "s.doing", "s.done", "Doing", "x", "zz", ":f/status");
  const input: fc.Arbitrary<unknown> = fc.oneof(
    texts,
    fc.constantFrom(3, 5, 0, -2.5, true, false),
    texts.map((id) => [":node/id", id]),
    fc.tuple(texts, texts),
  );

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

describe("an attribute named like an object's member", () => {
  test.each(["constructor", "toString", "__proto__"])("%s is one like any other", (name) => {
    const facts = outline([
      node("without"),
      node("with", { fields: Object.fromEntries([[name, ["x"]]]) }),
    ]);
    expect(rowsOf(facts, `[:find ?n ?v :where [?n :f/${name} ?v]]`)).toEqual([["with", "x"]]);
    expect(rowsOf(facts, `[:find ?a :where [?n ?a "x"]]`)).toEqual([[`:f/${name}`]]);
    expect(rowsOf(facts, `[:find ?n :where [?n :node/id _] [(missing? $ ?n :f/${name})]]`)).toEqual(
      [["without"]],
    );
  });
});

describe("an attribute everyone holds one vector of", () => {
  const facts = new MemoryFacts(
    [
      ...["a", "b", "c"].map((id): StatedFact => [id, ID, id]),
      ["a", ":f/at", [1, 2]],
      ["b", ":f/at", [1, 2]],
      ["c", ":f/at", [2, 1]],
    ],
    [":f/at"],
  );
  test.each([
    ["b", [["b"]]],
    ["c", []],
  ])("is matched by what the vector holds: %s", (id, rows) => {
    const at = `[?m :node/id "${id}"] [?m :f/at ?at]`;
    expect(rowsOf(facts, `[:find ?m :where [?n :node/id "a"] [?n :f/at ?at] ${at}]`)).toEqual(rows);
    expect(rowsOf(facts, `[:find ?m :in $ ?at :where ${at}]`, [1, 2])).toEqual(rows);
  });
});

describe("any query, over any graph", () => {
  test("answers what the definition of datalog gives, in the one order of an answer", () => {
    const rules = rulesFrom(RULES);
    fc.assert(
      fc.property(fc.gen(), (g) => {
        const d = drawn(g);
        for (const nodes of [graphOf(d), ...many(d, 3, () => graphOf(d))]) {
          const facts = outline(nodes);
          const reference = new ReferenceDatalog(factsOf(nodes), rules);
          for (const query of Array.from({ length: 1 + d.count(3) }, () => queryOf(d))) {
            const rows = rowsOf(facts, query, RULES).map((row) => JSON.stringify(row));
            expect({ query, rows }).toEqual({
              query,
              rows: reference.rows(programOf(parse(query), DIALECT, [RULES])),
            });
          }
        }
      }),
      RUNS,
    );
  }, 30_000);

  test("answers the same after a change its read set says does not touch it", () => {
    let kept = 0;
    fc.assert(
      fc.property(fc.gen(), (g) => {
        const d = drawn(g);
        let nodes = graphOf(d);
        const facts = outline(nodes);
        const query = queryOf(d);
        const program = programOf(parse(query), DIALECT, [RULES]);
        for (let left = 1 + d.count(3); left > 0; left -= 1) {
          const { answer, reads } = runProgram(program, { facts, functions: FUNCTIONS });
          nodes = edited(d, nodes);
          if (touches(reads, facts.restate(factsOf(nodes)))) continue;
          kept += 1;
          expect({ query, rows: rowsOf(facts, query, RULES) }).toEqual({
            query,
            rows: answer.rows,
          });
        }
      }),
      RUNS,
    );
    expect(kept).toBeGreaterThan(50);
  }, 30_000);
});
