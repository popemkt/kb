/** `(reach …)` over the edges kb derives and states: mentions by either carrier, and children. */
import { describe, expect, test } from "bun:test";
import type { KbNode } from "@kb/model";
import { GraphIndex, derivedWith } from "@kb/query";

const AT = "2026-01-01T00:00:00.000Z";

function node(id: string, over: Partial<KbNode> = {}): KbNode {
  return { id, text: id, props: {}, children: [], createdAt: AT, updatedAt: AT, ...over };
}

function firstColumn(rows: unknown[][]): string[] {
  return rows.map((r) => String(r[0])).toSorted();
}

describe("reach over the structural edges", () => {
  const index = new GraphIndex(
    [
      node("a", { text: "see [[b]]", children: ["a1"] }),
      node("a1", { children: ["a2"] }),
      node("a2"),
      node("b", { props: { rel: [{ t: "ref", v: "c" }] } }),
      node("c"),
    ],
    { derived: derivedWith({}) },
  );

  test(":node/mentions follows both carriers — text and ref props", () => {
    const rows = index.runDatalog(
      `[:find ?id :where [?r :node/id "a"] (reach ?r :node/mentions ?n) [?n :node/id ?id]]`,
    );
    expect(firstColumn(rows)).toEqual(["b", "c"]);
  });

  test(":node/child is the descendant closure", () => {
    const rows = index.runDatalog(
      `[:find ?id :where [?r :node/id "a"] (reach ?r :node/child ?n) [?n :node/id ?id]]`,
    );
    expect(firstColumn(rows)).toEqual(["a1", "a2"]);
  });

  test("two reach clauses in one query are two walks", () => {
    const rows = index.runDatalog(
      `[:find ?cid ?mid :where [?r :node/id "a"] (reach ?r :node/child ?c) (reach ?r :node/mentions ?m 1) [?c :node/id ?cid] [?m :node/id ?mid]]`,
    );
    expect(rows.map((r) => r.join(" ")).toSorted()).toEqual(["a1 b", "a2 b"]);
  });

  test("a caller's own % rules combine with reach", () => {
    const rows = index.runDatalog(
      `[:find ?id :in $ % :where [?r :node/id "a"] (reach ?r :node/mentions ?n) (leaf ?n) [?n :node/id ?id]]`,
      `[[(leaf ?n) [?n :node/text "c"]]]`,
    );
    expect(firstColumn(rows)).toEqual(["c"]);
  });
});
