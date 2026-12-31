/**
 * A query asked without some of the nodes. A host keeps what was deleted out
 * of an answer by it, so a node missed here is one that comes back, and one
 * asked about too many is a row lost. The law is the first test of the last
 * group: while nothing else points into what is left out, a query answers as
 * if it were not there. Red cases: read an attribute named from its other
 * end as the forward one, or ask about the nodes answered with alone.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  DatalogError,
  leavingOut,
  programOf,
  runProgram,
  touches,
  type Facts,
  type Program,
} from "@kb/datalog";
import type { ProgramClause } from "../src/program.ts";
import { AREAS } from "./corpora.ts";
import { FIXTURE } from "./datalog-fixture.ts";
import { drawn, edited, graphOf, IDS, many, queryOf, RULES, RUNS } from "./drawn.ts";
import { DIALECT, FUNCTIONS, parse } from "./host.ts";
import { ID, to } from "./memory-facts.ts";
import { factsOf, node, outline, type OutlineNode } from "./outline.ts";
import { ReferenceDatalog } from "./reference-datalog.ts";

const LEFT_OUT = { id: ID, member: ":node/child", tops: ["bin"] };

const asked = (query: string, inputs: readonly unknown[] = []): Program =>
  leavingOut(programOf(parse(query), DIALECT, inputs), LEFT_OUT);

/** What `query` answers over `facts` without what is in the bin. */
const shown = (facts: Facts, query: string, ...inputs: readonly unknown[]): unknown[][] =>
  runProgram(asked(query, inputs), { facts, functions: FUNCTIONS }).answer.rows;

/** The nodes `clauses` ask about, wherever they do. */
const keptIn = (clauses: readonly ProgramClause[]): string[] =>
  clauses.flatMap((c) => {
    if (c.kind === "kept") return [`?${c.name}`];
    if (c.kind === "or") return c.branches.flatMap(keptIn);
    return c.kind === "not" ? keptIn(c.clauses) : [];
  });
const nodesOf = (query: string): string[] => keptIn(asked(query).where).toSorted();

describe("the nodes a query is asked about", () => {
  test("the one its rows are, found as itself, by its id or by what it holds", () => {
    expect(nodesOf("[:find ?n :where [?n :f/est ?e]]")).toEqual(["?n"]);
    expect(nodesOf("[:find ?id :where [?n :f/est ?e] [?n :node/id ?id]]")).toEqual(["?n"]);
    expect(nodesOf("[:find (pull ?n [:node/text]) :where [?n :f/est ?e]]")).toEqual(["?n"]);
    expect(nodesOf("[:find ?id . :where [$ ?n :node/id ?id]]")).toEqual(["?n"]);
    expect(nodesOf("[:find [?id ...] :where [?n :node/id ?id]]")).toEqual(["?n"]);
    expect(nodesOf("{:where [[?n :node/id ?id]] :find [?id] :keys [id]}")).toEqual(["?n"]);
    expect(
      nodesOf("[:find ?short :where [?n :node/text ?t] [(subs ?t 0 3) ?s] [(str ?s) ?short]]"),
    ).toContain("?n");
  });

  // A row is not lost with what it names: a task keeps the status it was given.
  test("not one that is a value of another", () => {
    const status = "[?n :f/status ?s] [?s :node/text ?name]";
    expect(nodesOf(`[:find ?id ?name :where [?n :node/id ?id] ${status}]`)).toEqual(["?n"]);
    expect(nodesOf("[:find ?n ?s :where [?n :f/status ?s]]")).toEqual(["?n"]);
    expect(nodesOf("[:find ?n ?t :where (or [?n :f/status ?t] [?n :f/other ?t])]")).toEqual(["?n"]);
    expect(nodesOf(`[:find ?name (count ?n) :where ${status}]`)).toEqual(["?n"]);
    expect(nodesOf(`[:find (count ?n) ?name :where ${status}]`)).toEqual(["?n"]);
    expect(nodesOf("[:find ?s (count ?n) :where [?n :f/status ?s]]")).toEqual(["?n"]);
  });

  test("but the one its rows are, whatever it is a value of", () => {
    expect(nodesOf("[:find ?sid ?n :where [?n :f/status ?s] [?s :node/id ?sid]]")).toEqual([
      "?n",
      "?s",
    ]);
  });

  test("one it only reads something off, and not one it names", () => {
    expect(nodesOf("[:find ?p :where [?n :f/project ?p]]")).toEqual(["?n", "?p"]);
    expect(nodesOf("[:find ?p :where [_ :f/project ?p]]")).toContain("?p");
    expect(nodesOf("[:find ?p :where [_ :f/project ?p]]")).toHaveLength(2);
    expect(nodesOf('[:find ?n :where [?n :node/is ?t] [?t :node/id "t"]]')).toEqual(["?n"]);
    expect(nodesOf('[:find ?n :where [?x :node/id "x"] [?x :node/mentions ?n]]')).toEqual(["?n"]);
    expect(nodesOf('[:find ?n :where [[:node/id "x"] :node/mentions ?n]]')).toEqual(["?n"]);
    expect(nodesOf('[:find ?id :where [?x :node/id "x"] [?x :node/id ?id]]')).toEqual(["?x"]);
  });

  test("a member stands for itself beside the node it is under", () => {
    expect(nodesOf("[:find ?p ?c :where [?p :node/child ?c]]")).toEqual(["?c", "?p"]);
    expect(nodesOf("[:find ?c ?x :where [?c :node/_child ?p] [?p :f/est ?x]]")).toEqual([
      "?c",
      "?p",
    ]);
    expect(nodesOf("[:find ?p ?m :where (reach ?p :node/child ?m)]")).toEqual(["?m", "?p"]);
  });

  test("what one branch of an `or` says of a node is not said by the other", () => {
    expect(nodesOf("[:find ?a :where [?a :f/est _] (or [?a :f/rel ?n] [?n :f/est 1])]")).toEqual([
      "?a",
      "?n",
    ]);
  });
});

/** Two projects and their tasks. In the bin: a task of each, the project `old`, and a status and a tag others still hold. */
const BOARD = outline([
  node("t.task"),
  node("t.gone"),
  node("open"),
  node("done"),
  node("stale"),
  node("bin", { children: ["p.old", "k3", "k5", "stale", "t.gone"] }),
  node("p.one", { fields: { owner: ["ann"] } }),
  node("p.two", { fields: { owner: ["bob"] } }),
  node("p.old", { fields: { owner: ["cid"] }, children: ["note"] }),
  node("note", { mentions: ["p.one"] }),
  ...(
    [
      ["k1", "p.one", "open", 1],
      ["k2", "p.one", "stale", 2],
      ["k3", "p.two", "open", 4],
      ["k4", "p.old", "done", 8],
      ["k5", "p.one", "open", 16],
    ] as const
  ).map(([id, project, status, est]) =>
    node(id, {
      is: id === "k2" ? ["t.gone"] : ["t.task"],
      fields: { project: [to(project)], status: [to(status)], est: [est] },
    }),
  ),
]);
const board = (query: string, ...inputs: readonly unknown[]) => shown(BOARD, query, ...inputs);

describe("an answer without what is in the bin", () => {
  test("counts and sums what is not in it, by a status that is", () => {
    const status = "[?n :f/status ?s] [?n :f/est ?e]";
    const byStatus = [
      ["done", 1, 8],
      ["open", 1, 1],
      ["stale", 1, 2],
    ];
    const totals = "(count ?n) (sum ?e)";
    expect(board(`[:find ?name ${totals} :where ${status} [?s :node/text ?name]]`)).toEqual(
      byStatus,
    );
    expect(board(`[:find ?id ${totals} :where ${status} [?s :node/id ?id]]`)).toEqual(byStatus);
    expect(board(`[:find ?s ${totals} :where ${status}]`)).toEqual(byStatus);
    expect(board(`[:find (count ?n) ?s :where ${status}]`)).toEqual([
      [1, "done"],
      [1, "open"],
      [1, "stale"],
    ]);
    expect(board("[:find (sum ?e) . :with ?n :where [?n :f/est ?e]]")).toEqual([[11]]);
  });

  test("is not decided by what is in it, which only points at a row", () => {
    const project = "[?p :node/id ?id]";
    expect(board(`[:find ?id :where [?n :f/project ?p] ${project}]`)).toEqual([["p.one"]]);
    expect(board("[:find ?p :where [_ :f/project ?p]]")).toEqual([["p.one"]]);
    const owned = `[:find ?id :where [?p :f/owner _] ${project}`;
    const open = '[?n :f/project ?p] [?n :f/status [:node/id "open"]]';
    expect(board(`${owned} (not ${open})]`)).toEqual([["p.two"]]);
    expect(board(`${owned} (not-join [?p] (or-join [?p] (and ${open})))]`)).toEqual([["p.two"]]);
    expect(board(`${owned} [(missing? $ ?p :f/_project)]]`)).toEqual([["p.two"]]);
    expect(
      board(
        `[:find ?id ?by :where [?p :f/owner _] ${project} [(get-else $ ?p :f/_project "none") ?by]]`,
      ),
    ).toEqual([
      ["p.one", "k1"],
      ["p.two", "none"],
    ]);
  });

  test("still reads, of what is not in it, all it holds", () => {
    expect(board("[:find ?n ?name :where [?n :f/project ?p] [?p :node/text ?name]]")).toEqual([
      ["k1", "p.one"],
      ["k2", "p.one"],
      ["k4", "p.old"],
    ]);
    expect(board('[:find ?n :where [?n :node/is ?t] [?t :node/id "t.gone"]]')).toEqual([["k2"]]);
    expect(board("[:find ?by :in $ ?p :where [?p :f/owner ?by]]", to("p.old"))).toEqual([["cid"]]);
    expect(board('[:find ?t :where [?x :node/id "note"] [?x :node/mentions ?t]]')).toEqual([
      ["p.one"],
    ]);
  });

  test("leaves it out where an `or-join` or a rule binds what is found", () => {
    const either = "(and [?n :f/est ?e] [?n :node/id ?id]) (and [?p :f/owner _] [?p :node/id ?id])";
    const live = ["k1", "k2", "k4", "p.one", "p.two"].map((id) => [id]);
    expect(board(`[:find ?id :where (or-join [?id] ${either})]`)).toEqual(live);
    const rules = `[[(about ?id) [?n :f/est _] [?n :node/id ?id]] [(about ?id) [?p :f/owner _] [?p :node/id ?id]]
      [(ests ?n ?e) [?n :f/est ?e]] [(at ?n ?name) [?n :f/status ?s] [?s :node/text ?name]]]`;
    expect(board("[:find ?id :in $ % :where (about ?id)]", rules)).toEqual(live);
    expect(board("[:find (sum ?e) :in $ % :where (ests _ ?e)]", rules)).toEqual([[11]]);
    expect(board("[:find ?n ?name :in $ % :where (at ?n ?name)]", rules)).toEqual([
      ["k1", "open"],
      ["k2", "stale"],
      ["k4", "done"],
    ]);
  });

  test("pulls it from no node it points at", () => {
    const pulled = (pattern: string) =>
      board(`[:find (pull ?p [${pattern}]) :where [?p :node/id "p.one"]]`);
    expect(pulled(":f/_project")).toEqual([[{ ":f/_project": ["k1", "k2"] }]]);
    expect(pulled("{:node/_mentions [:node/text]}")).toEqual([[null]]);
    expect(pulled("{:f/_project [{:f/status [:node/text]}]}")).toEqual([
      [
        {
          ":f/_project": [
            { ":f/status": [{ ":node/text": "open" }] },
            { ":f/status": [{ ":node/text": "stale" }] },
          ],
        },
      ],
    ]);
  });
});

/** What a query answers, or what it is refused for. */
function answer(of: () => unknown[][]): readonly unknown[][] | string {
  try {
    return of();
  } catch (error) {
    if (error instanceof DatalogError) return error.message;
    throw error;
  }
}

const overFixture = (made: Program): unknown[][] =>
  runProgram(made, { facts: FIXTURE, functions: FUNCTIONS }).answer.rows;

test("a query answers the same rows in the same order while nothing is left out", () => {
  const cases = AREAS.flatMap(([, all]) => all);
  expect(cases.length).toBeGreaterThan(300);
  for (const { query, inputs = [] } of cases) {
    const program = () => programOf(parse(query), DIALECT, inputs);
    expect({ query, rows: answer(() => overFixture(leavingOut(program(), LEFT_OUT))) }).toEqual({
      query,
      rows: answer(() => overFixture(program())),
    });
  }
});

/** `ids`, and what is under each in `nodes`. */
function under(nodes: readonly OutlineNode[], ids: readonly string[]): ReadonlySet<string> {
  const met = new Set(ids);
  for (const id of met)
    for (const child of nodes.find((n) => n.id === id)?.children ?? []) met.add(child);
  return met;
}

/** What `n` holds, less all that is one of `out`. */
const apart = (n: OutlineNode, out: ReadonlySet<string>): OutlineNode => ({
  ...n,
  children: n.children.filter((id) => !out.has(id)),
  mentions: n.mentions.filter((id) => !out.has(id)),
  is: n.is.filter((id) => !out.has(id)),
  fields: Object.fromEntries(
    Object.entries(n.fields).map(([field, values]) => [
      field,
      values.filter((value) => !(Array.isArray(value) && out.has(String(value[1])))),
    ]),
  ),
});

const graphWithBin = (d: ReturnType<typeof drawn>): OutlineNode[] => [
  ...graphOf(d),
  node("bin", { children: IDS.filter(() => d.chance(3)) }),
];

describe("any query, over any graph with some of it in the bin", () => {
  test("answers as if that were not there, while nothing else points at it", () => {
    let asks = 0;
    fc.assert(
      fc.property(fc.gen(), (g) => {
        const d = drawn(g);
        const drawnNodes = graphOf(d);
        const roots = IDS.filter(() => d.chance(3));
        const out = under(drawnNodes, roots);
        const live = drawnNodes.filter(({ id }) => !out.has(id)).map((n) => apart(n, out));
        const whole = [
          ...live,
          ...drawnNodes.filter(({ id }) => out.has(id)),
          node("bin", { children: roots }),
        ];
        for (const query of many(d, 6, () => queryOf(d))) {
          // One that names what is in the bin asks for it, and the bin itself has children in one graph only.
          if ([...out].some((id) => query.includes(`"${id}"`))) continue;
          if (/missing\? \$ \?\w+ :node\/child\b/.test(query)) continue;
          asks += 1;
          expect({ query, rows: shown(outline(whole), query, RULES) }).toEqual({
            query,
            rows: shown(outline([...live, node("bin")]), query, RULES),
          });
        }
      }),
      RUNS,
    );
    expect(asks).toBeGreaterThan(300);
  }, 30_000);

  test("answers what the definition of datalog gives", () => {
    fc.assert(
      fc.property(fc.gen(), (g) => {
        const d = drawn(g);
        const nodes = graphWithBin(d);
        const query = queryOf(d);
        const program = asked(query, [RULES]);
        const reference = new ReferenceDatalog(factsOf(nodes), program.rules, program.leftOut);
        expect({
          query,
          rows: shown(outline(nodes), query, RULES).map((row) => JSON.stringify(row)),
        }).toEqual({ query, rows: reference.rows(program) });
      }),
      RUNS,
    );
  }, 30_000);

  test("answers the same after a change its read set says does not touch it", () => {
    let kept = 0;
    fc.assert(
      fc.property(fc.gen(), (g) => {
        const d = drawn(g);
        let nodes = graphWithBin(d);
        const facts = outline(nodes);
        const query = queryOf(d);
        for (let left = 1 + d.count(3); left > 0; left -= 1) {
          const { answer: before, reads } = runProgram(asked(query, [RULES]), {
            facts,
            functions: FUNCTIONS,
          });
          nodes = edited(d, nodes);
          if (touches(reads, facts.restate(factsOf(nodes)))) continue;
          kept += 1;
          expect({ query, rows: shown(facts, query, RULES) }).toEqual({ query, rows: before.rows });
        }
      }),
      RUNS,
    );
    expect(kept).toBeGreaterThan(50);
  }, 30_000);
});
