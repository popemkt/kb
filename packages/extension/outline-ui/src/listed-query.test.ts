/**
 * A list on a node's page and the query it opens as answer the same rows,
 * whichever carrier made the references.
 */
import { describe, expect, it } from "vitest";
import { bundledDerived, bundledSeed } from "@kb/bundled";
import type { WireNode } from "@kb/contracts";
import { present, type PropValue, SYSTEM_IDS } from "@kb/model";
import { GraphIndex } from "@kb/ui-test-kit";
import { conditionsEdn, queryFieldCarriers, queryTaggedInstances, schemaOf } from "@kb/ui-sdk";
import { backlinkRows, relationWords } from "./backlinks";
import { instancesQuery, relationQuery } from "./listed-query";
import { groupByRelation } from "./reference-groups";

const ISO = "2026-11-12T00:00:00.000Z";
const ref = (v: string): PropValue => ({ t: "ref", v });
const str = (v: string): PropValue => ({ t: "str", v });

function node(id: string, text: string, props: WireNode["props"] = {}): WireNode {
  return { id, text, props, children: [], createdAt: ISO, updatedAt: ISO };
}
const tagged = (...tags: string[]) => ({ [SYSTEM_IDS.typeField]: tags.map(ref) });
const field = (id: string, text: string, type: string) =>
  node(id, text, { ...tagged(SYSTEM_IDS.field), [SYSTEM_IDS.fieldTypeField]: [ref(type)] });

const DAY = "n.day";
const nodes: WireNode[] = [
  ...bundledSeed(ISO),
  node("t.task", "task", tagged(SYSTEM_IDS.tag)),
  node("t.urgent", "urgent", tagged(SYSTEM_IDS.tag)),
  field("f.due", "due", SYSTEM_IDS.ftDate),
  field("f.about", "about", SYSTEM_IDS.ftRef),
  field("f.notes", "notes", SYSTEM_IDS.ftText),
  node(DAY, "Thu, Nov 12", { "sys.f.days.key": [str("2026-11-12")] }),
  node("n.a", "Plumber", { ...tagged("t.task", "t.urgent"), "f.due": [str("2026-11-12")] }),
  node("n.b", "Taxes", { ...tagged("t.task"), "f.due": [str("2026-11-12"), str("2026-11-20")] }),
  node("n.c", "Later", { ...tagged("t.task"), "f.due": [str("2026-11-20")] }),
  node("n.d", "Both", { "f.about": [ref(DAY)], "f.notes": [str(`before [[${DAY}]]`)] }),
  node("n.e", "Labelled", { "f.notes": [str(`on [[${DAY}|that day]], then`)] }),
  node("n.f", "Other", { "f.notes": [str("on Thu, Nov 12")], "f.about": [ref("n.a")] }),
  // A reference wears its target's tags and holds its own field.
  node("n.g", "", { [SYSTEM_IDS.refTargetField]: [ref("n.a")], "f.notes": [str(`[[${DAY}]]`)] }),
];

const index = new GraphIndex(nodes, { derived: bundledDerived() });
const schema = schemaOf({ wireNodes: nodes });
const run = (edn: string) => index.runDatalog(edn);

const groups = groupByRelation(backlinkRows(run, schema, index, DAY), schema);
const answered = (query: ReturnType<typeof instancesQuery>) =>
  run(conditionsEdn(query.conditions))
    .map(([id]) => String(id))
    .toSorted();
const ids = (hits: readonly { readonly id: string }[]) => hits.map(({ id }) => id).toSorted();

describe("a relation's query", () => {
  it.each([
    ["f.due", ["n.a", "n.b"], "#task · due is Thu, Nov 12"],
    ["f.about", ["n.d"], "about is Thu, Nov 12"],
    ["f.notes", ["n.d", "n.e", "n.g"], "notes is Thu, Nov 12"],
  ])("through %s answers exactly the group's rows", (through, rows, text) => {
    const group = present(
      groups.find((one) => one.field === through),
      through,
    );
    expect(ids(group.rows)).toEqual(rows);
    const query = relationQuery(schema, index, DAY, group);
    expect(query.text).toBe(text);
    expect(answered(query)).toEqual(rows);
  });

  it("covers every field that references the node", () => {
    expect(groups.map((group) => group.field).toSorted()).toEqual(["f.about", "f.due", "f.notes"]);
  });
});

describe("a definition's query", () => {
  it("answers a tag's instances, and a field's holders", () => {
    const task = instancesQuery(schema, "t.task", "tag");
    expect(task.text).toBe("#task");
    expect(answered(task)).toEqual(ids(queryTaggedInstances(run, "t.task")));
    const due = instancesQuery(schema, "f.due", "field");
    expect(due.text).toBe("due is set");
    expect(answered(due)).toEqual(ids(queryFieldCarriers(run, "f.due")));
  });
});

describe("groupByRelation", () => {
  it("says a tag in the heading only when every row has it, and keeps the others on their rows", () => {
    const due = present(
      groups.find((group) => group.field === "f.due"),
      "due",
    );
    expect(relationWords(due)).toBe("as due");
    expect(due.tags.map(({ id }) => id)).toEqual(["t.task"]);
    expect(due.rows.map(({ id, tags }) => [id, tags.map((tag) => tag.id)])).toEqual([
      ["n.a", ["t.urgent"]],
      ["n.b", []],
    ]);
  });

  it("puts the field with the most referrers first, then by its words", () => {
    expect(groups.map((group) => [relationWords(group), group.rows.length])).toEqual([
      ["as notes", 3],
      ["as due", 2],
      ["as about", 1],
    ]);
  });
});
