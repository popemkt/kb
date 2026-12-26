/** A caller's recursive `%` rules, and the `:node/child-order` idiom, as a run answers them. */
import { describe, expect, test } from "bun:test";
import { rowsOf, parse, answered } from "./host.ts";
import { to } from "./memory-facts.ts";
import { node, outline } from "./outline.ts";

const RULES_SUBTAG = `[[(subtag ?child ?parent) [?child :f/sys.f.onto.extends ?parent]]
                       [(subtag ?child ?parent) [?child :f/sys.f.onto.extends ?mid] (subtag ?mid ?parent)]
                       [(has-tag ?n ?tag) [?n :f/sys.f.type ?tag]]
                       [(has-tag ?n ?tag) [?n :f/sys.f.type ?sub] (subtag ?sub ?tag)]]`;

const Q4 = `[:find ?id :in $ % ?tagId :where [?tag :node/id ?tagId] (has-tag ?n ?tag) [?n :node/id ?id]]`;

const CARTESIAN_CHILDREN = `[:find ?cId ?ord :in $ ?parentId
  :where [?p :node/id ?parentId] [?p :node/child ?c] [?p :node/child-order ?ord] [?c :node/id ?cId]]`;

describe("a caller's rules", () => {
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
    node("n-other", { text: "other" }),
  ]);

  test("a recursive rule answers", () => {
    expect(parse(Q4).kind).toBe("query");
    const rows = rowsOf(facts, Q4, RULES_SUBTAG, "tag-root");
    const ids = rows.map((r) => r[0]).toSorted((a, b) => String(a).localeCompare(String(b)));
    expect(ids).toEqual(["n-direct", "n-tagged"]);
  });

  test("so does the IR of the query that calls it", () => {
    const ir = parse(Q4);
    expect(ir.kind).toBe("query");
    const rows = answered(facts, ir, RULES_SUBTAG, "tag-root").rows;
    const ids = rows
      .map((r) => (Array.isArray(r) ? r[0] : r))
      .toSorted((a, b) => String(a).localeCompare(String(b)));
    expect(ids).toEqual(["n-direct", "n-tagged"]);
  });
});

describe("the children idiom is no cartesian product", () => {
  const facts = outline([
    node("p", { text: "parent", children: ["c1", "c2", "c3"] }),
    node("c1", { text: "one" }),
    node("c2", { text: "two" }),
    node("c3", { text: "three" }),
  ]);

  test("a parent with several children returns one row per child, not N×N", () => {
    const rows = rowsOf(facts, CARTESIAN_CHILDREN, "p");
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r[0]).toSorted((a, b) => String(a).localeCompare(String(b)))).toEqual([
      "c1",
      "c2",
      "c3",
    ]);
  });

  test("child-set without the order join is unchanged", () => {
    const rows = rowsOf(
      facts,
      `[:find ?cId :in $ ?parentId :where [?p :node/id ?parentId] [?p :node/child ?c] [?c :node/id ?cId]]`,
      "p",
    );
    expect(rows).toHaveLength(3);
  });

  test("child-order as the last clause still returns one row per child", () => {
    const rows = rowsOf(
      facts,
      `[:find ?id ?i :where [?p :node/id "p"] [?p :node/child ?c] [?c :node/id ?id] [?p :node/child-order ?i]]`,
    );
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r[0]).toSorted((a, b) => String(a).localeCompare(String(b)))).toEqual([
      "c1",
      "c2",
      "c3",
    ]);
  });
});

describe("a node is its id in an answer", () => {
  const facts = outline([node("a", { text: "alpha" })]);

  test("whether the query names its id or not", () => {
    const rows = rowsOf(facts, '[:find ?n :where [?n :node/text "alpha"]]');
    expect(rows).toEqual([["a"]]);
  });
});
