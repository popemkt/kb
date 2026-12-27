/**
 * What a stored query points at (`QUERY_CARRIER`): every id and field it
 * names, however it says them, and nothing it only searches for. Two laws
 * hold it to the queries kb writes and to those this repository holds, so a
 * new way to write an id that the reading misses turns one of them red.
 */
import { describe, expect, test } from "bun:test";
import { formsIn, queryForm } from "@kb/datalog";
import { isNodeIdShaped, SYSTEM_IDS, type PropValue } from "@kb/model";
import { canonicalConditions, lowerIr, printEdn, QUERY_CARRIER, type Condition } from "@kb/query";
import fc from "fast-check";
import { treeArb } from "./condition-arb.ts";
import { ednCorpus } from "./edn-corpus.ts";

const named = (value: PropValue) => [...QUERY_CARRIER.refsOf(value, { id: "f.any", type: "text" })];
const inQuery = (edn: string) => named({ t: "str", v: edn });

describe("what a stored query points at", () => {
  test("each node it names by id, then each field it reads", () => {
    expect(
      inQuery(
        '[:find ?id :where [?n :f/sys.f.type ?t] [?t :node/id "t.todo"] [?n :f/f.status ?s] [?s :node/id "o.done"] [?n :node/id ?id]]',
      ),
    ).toEqual(["t.todo", "o.done", "sys.f.type", "f.status"]);
  });

  test("a query the condition model cannot hold is read as well", () => {
    expect(
      inQuery(
        '{:find [(pull ?n [{:f/f.owner [:node/text]}])] :where [[?n :node/id ?id] [(contains? #{"a" "b"} ?id)]]}',
      ),
    ).toEqual(["a", "b", "f.owner"]);
  });

  test("text it searches for or compares other values with points at nothing", () => {
    // The Pinned and Views lists' ids are words, which a query may only look for.
    const { pinnedRoot, viewsList } = SYSTEM_IDS;
    expect(
      inQuery(
        `[:find ?n :where [?n :node/text ?t] [(kb/includes-ci? ?t "${pinnedRoot}")] [?n :node/created-at "${viewsList}"]]`,
      ),
    ).toEqual([]);
  });

  test("a value that is no query points at nothing", () => {
    for (const text of ["", "[:find ?n :where", 'asked [:find ?n :where [?n :node/id "a"]] once'])
      expect(inQuery(text)).toEqual([]);
    expect(named({ t: "ref", v: "a" })).toEqual([]);
  });
});

/** The ids and fields `conditions` name, wherever they stand: a row says each by what it calls it. */
function namedBy(conditions: readonly Condition[]): string[] {
  return conditions.flatMap((c): string[] => {
    if (c.kind === "any-of" || c.kind === "none-of") return c.branches.flatMap(namedBy);
    if (c.kind === "all-of") return namedBy(c.conditions);
    return [
      ...("tag" in c ? [c.tag] : []),
      ...("node" in c ? [c.node] : []),
      ...("field" in c ? [c.field] : []),
      ...("via" in c && c.via.t === "field" ? [c.via.field] : []),
      ...("values" in c ? c.values.flatMap((v) => (v.t === "ref" ? [v.v] : [])) : []),
    ];
  });
}

test("a query the builder writes points at every node and field its conditions name", () => {
  fc.assert(
    fc.property(treeArb(2), (tree) => {
      const conditions = canonicalConditions(tree);
      const points = new Set(inQuery(printEdn(lowerIr(conditions))));
      expect(namedBy(conditions).filter((id) => !points.has(id))).toEqual([]);
    }),
  );
});

test("a query this repository holds points at every id written in it", () => {
  let ids = 0;
  for (const { source, edn } of ednCorpus()) {
    const query = queryForm(edn);
    if (query === null) throw new Error(`${source}: no query`);
    const written = [...formsIn(query)].flatMap((form) =>
      form.k === "str" && isNodeIdShaped(form.v) ? [form.v] : [],
    );
    const points = new Set(inQuery(edn));
    expect({ source, missed: written.filter((id) => !points.has(id)) }).toEqual({
      source,
      missed: [],
    });
    ids += written.length;
  }
  expect(ids).toBeGreaterThan(10);
});
