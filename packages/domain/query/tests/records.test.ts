/**
 * A query's rows as records named by its `:find` columns: the shape a chart
 * reads its data in.
 */
import { describe, expect, test } from "bun:test";
import { GraphIndex, derivedWith, queryRecords } from "@kb/query";
import { SYSTEM_IDS, type KbNode } from "@kb/model";

const AT = "2026-01-01T00:00:00.000Z";

function node(id: string, text: string, props: KbNode["props"] = {}): KbNode {
  return { id, text, props, children: [], createdAt: AT, updatedAt: AT };
}

describe("queryRecords", () => {
  test("each row of a real query is a record keyed by its columns", () => {
    const index = new GraphIndex(
      [node("t.a", "a", { [SYSTEM_IDS.queryField]: [{ t: "str", v: "x" }] }), node("t.b", "b")],
      { derived: derivedWith({}) },
    );
    const edn = "[:find ?id ?text :where [?n :node/id ?id] [?n :node/text ?text]]";
    const { columns, records } = queryRecords(edn, index.runDatalog(edn));
    expect(columns).toEqual(["id", "text"]);
    expect(records.toSorted((x, y) => String(x["id"]).localeCompare(String(y["id"])))).toEqual([
      { id: "t.a", text: "a" },
      { id: "t.b", text: "b" },
    ]);
  });

  test("unreadable columns are numbered up to the widest row", () => {
    expect(queryRecords("not edn", [[1], [2, 3]])).toEqual({
      columns: ["col_1", "col_2"],
      records: [
        { col_1: 1, col_2: undefined },
        { col_1: 2, col_2: 3 },
      ],
    });
  });
});
