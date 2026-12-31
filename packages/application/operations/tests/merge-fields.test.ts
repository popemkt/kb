import { expect, test } from "bun:test";
import { mergeNodeSets, parseDay, present, type KbNode } from "@kb/model";
import { graphRulesOf } from "../src/write-refusal.ts";

const owner = {
  name: "owner",
  graph: {
    fields: { ownFields: ["held"], merge: () => ({ held: [{ t: "bool" as const, v: true }] }) },
  },
};
const other = {
  name: "other",
  graph: { fields: { ownFields: ["sample"], merge: () => ({ held: [] }) } },
};

test("two merge rules cannot claim the same field", () => {
  expect(() => graphRulesOf([owner, { ...owner, name: other.name }])).toThrow(/held/);
});

test("a merge rule cannot erase another rule's field on a node without its own", () => {
  const { merges } = graphRulesOf([owner, other]);
  const at = "2026-12-31T00:00:00.000Z";
  const nodes: KbNode[] = [
    {
      id: "n",
      text: "Note",
      children: [],
      props: owner.graph.fields.merge(),
      createdAt: at,
      updatedAt: at,
    },
  ];
  const day = present(parseDay("2026-12-31"), "today");
  expect(() => mergeNodeSets(nodes, nodes, nodes, day, merges)).toThrow(/held/);
});
