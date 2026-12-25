/**
 * What a match requires (DESIGN.md → Query layer → What a match requires).
 * Its laws: a query's conditions a new node can be made to hold are held by
 * one made with what `requirementsOf` gives, and `unheld` names nothing
 * exactly when the query answers the node made.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { SYSTEM_IDS, type KbNode } from "@kb/model";
import {
  conditionGraph,
  derivedWith,
  GraphIndex,
  lowerIr,
  printEdn,
  readMatch,
  readQuery,
  requirementsOf,
  unheld,
  type Condition,
  type ConditionValue,
} from "@kb/query";

const AT = "2026-11-14T00:00:00.000Z";

function node(id: string, text: string, props: KbNode["props"] = {}, children: string[] = []) {
  return { id, text, props, children, createdAt: AT, updatedAt: AT } satisfies KbNode;
}

const ref = (v: string) => ({ t: "ref" as const, v });
const fieldOf = (type: string, one = false) => ({
  [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.field)],
  [SYSTEM_IDS.fieldTypeField]: [ref(type)],
  ...(one ? { [SYSTEM_IDS.cardinalityField]: [ref(SYSTEM_IDS.cardinalityOne)] } : {}),
});

/** Two tags, a parent, and a field of each kind a label is read by. */
const GRAPH: KbNode[] = [
  node("t.task", "task", { [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)] }),
  node("t.bug", "bug", { [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)] }),
  node("inbox", "Inbox"),
  node("elsewhere", "Elsewhere"),
  node("f.status", "status", fieldOf(SYSTEM_IDS.ftRef, true), ["o.open", "o.doing"]),
  node("o.open", "Open"),
  node("o.doing", "Doing"),
  node("f.labels", "labels", fieldOf(SYSTEM_IDS.ftRef), ["o.red", "o.blue"]),
  node("o.red", "Red"),
  node("o.blue", "Blue"),
  node("f.est", "estimate", fieldOf(SYSTEM_IDS.ftNumber)),
  node("f.done", "done", fieldOf(SYSTEM_IDS.ftCheckbox)),
  node("f.note", "note", fieldOf(SYSTEM_IDS.ftText)),
];
const BY_ID = new Map(GRAPH.map((n) => [n.id, n]));
const read = (id: string) => BY_ID.get(id);

/** The node `requirementsOf` describes, put in the graph as `node.add` would put it. */
function made(conditions: readonly Condition[]): { nodes: KbNode[]; made: KbNode } {
  const req = requirementsOf(conditions, read);
  const props: KbNode["props"] = {};
  for (const tag of req.tags) (props[SYSTEM_IDS.typeField] ??= []).push(ref(tag));
  for (const { field, value } of req.props) (props[field] ??= []).push(value);
  const fresh = node("new", "", props);
  const nodes = GRAPH.map((n) =>
    n.id === req.parent ? { ...n, children: [...n.children, fresh.id] } : n,
  );
  return { nodes: [...nodes, fresh], made: fresh };
}

/** Which of `conditions` the node made with what they require does not hold. */
function missed(conditions: readonly Condition[]) {
  const { nodes, made: fresh } = made(conditions);
  const graph = conditionGraph(new Map(nodes.map((n) => [n.id, n])), derivedWith({}));
  return unheld(conditions, fresh, graph);
}

const pick = <T>(xs: readonly T[]) => fc.constantFrom(...xs);
const FIELDS = ["f.status", "f.labels", "f.est", "f.done", "f.note", SYSTEM_IDS.typeField];
const valueArb: fc.Arbitrary<ConditionValue> = fc.oneof(
  pick(["o.open", "o.doing", "o.red", "t.task", "gone"]).map((v) => ({ t: "ref" as const, v })),
  pick(["Open", "x", ""]).map((v) => ({ t: "str" as const, v })),
  pick([3, 4.5]).map((v) => ({ t: "num" as const, v })),
  fc.boolean().map((v) => ({ t: "bool" as const, v })),
  pick(["Doing", "Red", "o.blue", "3", "true", "nothing", "Inbox"]).map((v) => ({
    t: "label" as const,
    v,
  })),
);
const rowArb: fc.Arbitrary<Condition> = fc.oneof(
  pick(["t.task", "t.bug", "gone"]).map((tag) => ({ kind: "has-tag" as const, tag })),
  pick(["t.task"]).map((tag) => ({ kind: "lacks-tag" as const, tag })),
  pick(["inbox", "elsewhere", "gone"]).map((n) => ({ kind: "child-of" as const, node: n })),
  fc
    .record({ field: pick(FIELDS), values: fc.array(valueArb, { minLength: 1, maxLength: 2 }) })
    .map((r) => ({ kind: "field-is" as const, ...r })),
  fc
    .record({ field: pick(FIELDS), values: fc.array(valueArb, { minLength: 1, maxLength: 1 }) })
    .map((r) => ({ kind: "field-is-not" as const, ...r })),
  pick(FIELDS).map((field) => ({ kind: "field-set" as const, field })),
  fc.constant({ kind: "text-contains" as const, text: "a", exactCase: false }),
);
const conditionArb: fc.Arbitrary<Condition> = fc.oneof(
  { weight: 4, arbitrary: rowArb },
  {
    weight: 1,
    arbitrary: fc
      .array(fc.array(rowArb, { minLength: 1, maxLength: 2 }), { minLength: 1, maxLength: 2 })
      .map((branches) => ({ kind: "any-of" as const, branches })),
  },
);

describe("what a match requires", () => {
  test("a node made with what it gives misses nothing exactly when the query answers it", () => {
    fc.assert(
      fc.property(fc.array(conditionArb, { maxLength: 5 }), (conditions) => {
        const { nodes } = made(conditions);
        const index = new GraphIndex(nodes, { derived: derivedWith({}) });
        const answered = index.runDatalog(printEdn(lowerIr(conditions))).flat();
        expect(missed(conditions).length === 0).toBe(answered.includes("new"));
      }),
      { numRuns: 400 },
    );
  });

  test("tags, one value of each field and one parent are always held", () => {
    const sayable = fc.record({
      tags: fc.subarray(["t.task", "t.bug"]),
      status: fc.subarray(["o.open", "o.doing"], { maxLength: 1 }),
      labels: fc.subarray(["o.red", "o.blue"]),
      parent: fc.subarray(["inbox", "elsewhere"], { maxLength: 1 }),
    });
    fc.assert(
      fc.property(sayable, ({ tags, status, labels, parent }) => {
        const is = (field: string) => (id: string) =>
          ({ kind: "field-is", field, values: [ref(id)] }) as const;
        expect(
          missed([
            ...tags.map((tag) => ({ kind: "has-tag", tag }) as const),
            ...status.map(is("f.status")),
            ...labels.map(is("f.labels")),
            ...parent.map((id) => ({ kind: "child-of", node: id }) as const),
          ]),
        ).toEqual([]);
      }),
    );
  });

  test("tags, one value each and a parent are what a write can do", () => {
    const conditions: Condition[] = [
      { kind: "has-tag", tag: "t.task" },
      { kind: "field-is", field: "f.status", values: [{ t: "label", v: "Doing" }] },
      { kind: "field-is", field: "f.est", values: [{ t: "label", v: "3" }] },
      { kind: "field-is", field: "f.done", values: [{ t: "label", v: "true" }] },
      { kind: "field-is", field: "f.note", values: [{ t: "label", v: "Doing" }] },
      { kind: "child-of", node: "inbox" },
    ];
    expect(requirementsOf(conditions, read)).toEqual({
      tags: ["t.task"],
      props: [
        { field: "f.status", value: ref("o.doing") },
        { field: "f.est", value: { t: "num", v: 3 } },
        { field: "f.done", value: { t: "bool", v: true } },
        { field: "f.note", value: { t: "str", v: "Doing" } },
      ],
      parent: "inbox",
    });
    expect(missed(conditions)).toEqual([]);
  });

  test("what a write cannot choose for a person is missed, never guessed", () => {
    const choice: Condition = {
      kind: "field-is",
      field: "f.status",
      values: [ref("o.open"), ref("o.doing")],
    };
    const unknown: Condition = {
      kind: "field-is",
      field: "f.status",
      values: [{ t: "label", v: "Nobody" }],
    };
    expect(requirementsOf([choice, unknown], read).props).toEqual([]);
    expect(missed([choice, unknown])).toEqual([choice, unknown]);
  });

  test("what a new node holds as it is, is held: a negation, a field left empty", () => {
    expect(
      missed([
        { kind: "has-tag", tag: "t.task" },
        { kind: "lacks-tag", tag: "t.bug" },
        { kind: "field-is-not", field: "f.status", values: [ref("o.doing")] },
        { kind: "field-unset", field: "f.est" },
      ]),
    ).toEqual([]);
  });

  test("two values of a field that holds one, or two parents, disagree and are missed", () => {
    const conditions: Condition[] = [
      { kind: "field-is", field: "f.status", values: [ref("o.open")] },
      { kind: "field-is", field: "f.status", values: [ref("o.doing")] },
      { kind: "child-of", node: "inbox" },
      { kind: "child-of", node: "elsewhere" },
      { kind: "field-is", field: "f.labels", values: [ref("o.red")] },
      { kind: "field-is", field: "f.labels", values: [ref("o.blue")] },
    ];
    const req = requirementsOf(conditions, read);
    expect(req.parent).toBeNull();
    expect(req.props).toEqual([
      { field: "f.labels", value: ref("o.red") },
      { field: "f.labels", value: ref("o.blue") },
    ]);
    expect(missed(conditions)).toHaveLength(4);
  });

  test("a query's stored text is read as the builder reads it", () => {
    const reading = readQuery(
      '[:find ?id :where [?n :node/id ?id] [?t :node/id "t.task"] [?n :node/is ?t]]',
    );
    expect(reading).toEqual({ lifted: true, conditions: [{ kind: "has-tag", tag: "t.task" }] });
    expect(readQuery("[:find").lifted).toBe(false);
  });

  test("a match is read from a query that shows more than the node; the builder opens only one that does not", () => {
    const edn =
      '[:find ?id ?text ?due :where [?n :node/text ?text] [?n :f/f.note ?due] [?t :node/id "t.task"] [?n :node/id ?id] [?n :node/is ?t]]';
    expect(readMatch(edn)).toEqual({
      lifted: true,
      conditions: [
        { kind: "field-set", field: "f.note" },
        { kind: "has-tag", tag: "t.task" },
      ],
    });
    expect(readQuery(edn).lifted).toBe(false);
    expect(readMatch("[:find (count ?n) :where [?n :node/id ?id]]").lifted).toBe(false);
  });
});
