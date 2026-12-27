/**
 * Which nodes an answer is of, and a query asked with more said of them. A
 * host leaves nodes out of an answer by it, so a node missed here is one
 * that stays in, and one too many is a row lost. Red case: read a backward
 * attribute as the forward one, and a parent stands for its member.
 */
import { describe, expect, test } from "bun:test";
import { alsoWhere, answerNodes, queryForm, readEdn, type Edn } from "@kb/datalog";
import { AREAS } from "./corpora.ts";
import { FIXTURE } from "./datalog-fixture.ts";
import { DIALECT, rowsOf } from "./host.ts";

const NAMING = { id: ":node/id", ...DIALECT.listing };

const formOf = (text: string): Edn => {
  const query = queryForm(text);
  if (query === null) throw new Error(`no query: ${text}`);
  return query;
};
const nodesOf = (text: string) => answerNodes(formOf(text), NAMING).nodes.toSorted();

describe("the nodes an answer is of", () => {
  test("the one its rows are, found as itself, by its id or by what it holds", () => {
    expect(nodesOf("[:find ?n :where [?n :f/est ?e]]")).toEqual(["?n"]);
    expect(nodesOf("[:find ?id :where [?n :f/est ?e] [?n :node/id ?id]]")).toEqual(["?n"]);
    expect(nodesOf("[:find (pull ?n [:node/text]) :where [?n :f/est ?e]]")).toEqual(["?n"]);
    expect(nodesOf("[:find ?id . :where [$ ?n :node/id ?id]]")).toEqual(["?n"]);
    expect(nodesOf("[:find [?id ...] :where [?n :node/id ?id]]")).toEqual(["?n"]);
    expect(
      nodesOf("[:find ?short :where [?n :node/text ?t] [(subs ?t 0 3) ?s] [(str ?s) ?short]]"),
    ).toContain("?n");
  });

  test("those it counts, and those it sums over", () => {
    expect(nodesOf("[:find (count ?n) :where [?n :f/est ?e]]")).toEqual(["?n"]);
    expect(nodesOf("[:find (sum ?e) . :with ?n :where [?n :f/est ?e]]")).toContain("?n");
    expect(
      nodesOf("[:find ?name (count ?n) :where [?n :f/status ?s] [?s :node/text ?name]]"),
    ).toEqual(["?n", "?name"]);
  });

  // A row is not lost with what it names: a task keeps the status it was given.
  test("not one that is a value of another", () => {
    expect(
      nodesOf("[:find ?id ?name :where [?n :node/id ?id] [?n :f/status ?s] [?s :node/text ?name]]"),
    ).toEqual(["?n"]);
    expect(nodesOf("[:find ?n ?s :where [?n :f/status ?s]]")).toEqual(["?n"]);
    expect(nodesOf("[:find ?n ?t :where (or [?n :f/status ?t] [?n :f/other ?t])]")).toEqual(["?n"]);
  });

  test("but the one its rows are, whatever it is a value of", () => {
    expect(nodesOf("[:find ?sid ?n :where [?n :f/status ?s] [?s :node/id ?sid]]")).toEqual([
      "?n",
      "?s",
    ]);
  });

  test("a member stands for itself beside the node it is under, and its place is no node", () => {
    const listed = "[?p :node/child ?c] [?p :node/child-order ?o]";
    expect(nodesOf(`[:find ?c ?o :where ${listed}]`)).toEqual(["?c"]);
    expect(nodesOf(`[:find ?p ?c :where ${listed}]`)).toEqual(["?c", "?p"]);
    expect(nodesOf("[:find ?c ?x :where [?c :node/_child ?p] [?p :f/est ?x]]")).toEqual([
      "?c",
      "?p",
    ]);
    expect(nodesOf("[:find ?p ?m :where (reach ?p :node/child ?m)]")).toEqual(["?m", "?p"]);
  });

  test("one a `not` speaks of answers nothing", () => {
    expect(
      nodesOf("[:find ?n :where [?n :f/est ?e] (not [?n :f/status ?s] [?s :node/id ?n])]"),
    ).toEqual(["?n"]);
  });

  test("what a pattern leaves out ties nothing to what another does", () => {
    expect(nodesOf("[:find ?m ?x :where [_ :f/est ?x] [?m :f/due _]]")).toEqual(["?m"]);
  });

  test("the map form is read as the vector is", () => {
    expect(nodesOf("{:where [[?n :node/id ?id]] :find [?id] :keys [id]}")).toEqual(["?n"]);
  });

  test("a variable no clause explains is said to be unread", () => {
    const unread = (text: string) => answerNodes(formOf(text), NAMING).unread;
    expect(unread("[:find ?id :where [?n :node/id ?id]]")).toEqual([]);
    expect(
      unread("[:find ?id :where (or-join [?id] [?id :f/a 1] (and [?n :f/b 1] [?n :node/id ?id]))]"),
    ).toEqual(["?id"]);
    expect(unread("[:find ?id :in $ % :where (of ?id)]")).toEqual(["?id"]);
  });
});

describe("a query asked with more said", () => {
  const CASES = AREAS.flatMap(([, cases]) => cases).filter(({ rows }) => rows !== null);

  test("is the query it was, when nothing more is said", () => {
    for (const { query, inputs = [] } of CASES)
      expect({ query, rows: rowsOf(FIXTURE, alsoWhere(formOf(query), []), ...inputs) }).toEqual({
        query,
        rows: rowsOf(FIXTURE, query, ...inputs),
      });
  });

  test("answers the same rows in the same order, when what is said holds of every node", () => {
    for (const { query, inputs = [] } of CASES) {
      const more = answerNodes(formOf(query), NAMING).nodes.map(
        (node) => `(not-join [${node}] [?none :node/id "none"] (reach ?none :node/child ${node}))`,
      );
      const asked = alsoWhere(formOf(query), more);
      expect({ asked, rows: rowsOf(FIXTURE, asked, ...inputs) }).toEqual({
        asked,
        rows: rowsOf(FIXTURE, query, ...inputs),
      });
    }
  });

  test("says it last, in either form, and before what follows the clauses", () => {
    const more = ["[?n :f/est 3]"];
    expect(alsoWhere(formOf("[:find ?n :where [?n :node/id ?id]]"), more)).toBe(
      "[:find ?n :where [?n :node/id ?id] [?n :f/est 3]]",
    );
    expect(alsoWhere(formOf("[:find ?n :where [?n :node/id ?id] :limit 3]"), more)).toBe(
      "[:find ?n :where [?n :node/id ?id] [?n :f/est 3] :limit 3]",
    );
    expect(alsoWhere(formOf("{:where [[?n :node/id ?id]] :find [?n]}"), more)).toBe(
      "[:where [?n :node/id ?id] [?n :f/est 3] :find ?n]",
    );
  });

  test("a query that says nowhere where it looks is as it was", () => {
    const text = "[:find ?n]";
    expect(readEdn(alsoWhere(formOf(text), ["[?n :f/est 3]"]))).toEqual(formOf(text));
  });
});
