/**
 * The graph as the datalog engine asks it (`NodeFacts`), moved by each
 * transaction, is what it would read off the graph as it then stands,
 * whatever was read before and in whatever order: a value, who holds it,
 * which targets exist, and how two nodes stand. And it keeps every promise
 * the engine relies on (`brokenPromises`). The edits reach every way a
 * node's facts depend on another node: a target made or deleted, a child, a
 * field's type, a tag's `extends`, who holds a key, and a virtual node.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { SYSTEM_IDS, type KbNode, type PropValue, type StoreTx } from "@kb/model";
import { brokenPromises, Entity, totalOrder, type StatedFact, type Value } from "@kb/datalog";
import { derivedWith, GraphIndex } from "@kb/query";
import { derivedTargets, graphReadsIn } from "../src/index/derived.ts";
import { NodeFacts } from "../src/index/node-facts.ts";
import { NodeTable } from "../src/index/node-table.ts";

const AT = "2026-01-01T00:00:00.000Z";
const FIELDS = ["f.when", "f.key", "f.to"] as const;
const TAGS = ["t.one", "t.two", "t.three"] as const;
const IDS = ["a", "b", "c", "d", ...FIELDS, ...TAGS] as const;
const KEYS = ["k1", "k2"] as const;

/** A value of a date field names the node that holds it as its key, and the node of that id. */
const DERIVED = derivedWith({
  carriers: [
    {
      refsOf: (value, field) =>
        value.t === "str" && field.type === "date"
          ? [value.v, { field: "f.key", value: value.v }]
          : [],
    },
  ],
  owners: new Map([["a", "b"]]),
});
const ATTRS = [
  ":node/id",
  ":node/text",
  ":node/child",
  ":node/child-order",
  ":node/children",
  ":node/mentions",
  ":node/owner",
  ":node/is",
  `:f/${SYSTEM_IDS.typeField}`,
  ...FIELDS.map((field) => `:f/${field}`),
];

const pick = <T>(xs: readonly T[]) => fc.constantFrom(...xs);
const ref = (v: string): PropValue => ({ t: "ref", v });
const str = (v: string): PropValue => ({ t: "str", v });
const refs = (ids: readonly string[]) => fc.uniqueArray(pick(ids), { maxLength: 2 });

/** The node `id`, its text its id unless `over` says otherwise. */
const nodeOf = (id: string, over: Partial<KbNode> = {}): KbNode => ({
  id,
  text: id,
  props: {},
  children: [],
  createdAt: AT,
  updatedAt: AT,
  ...over,
});

const nodeArb: fc.Arbitrary<KbNode> = fc
  .record({
    id: pick(IDS),
    text: fc.oneof(
      fc.constant("plain"),
      pick(IDS).map((id) => `see [[${id}]]`),
    ),
    children: fc.uniqueArray(pick(IDS), { maxLength: 3 }),
    tags: refs(TAGS),
    above: refs(TAGS),
    type: fc.option(pick([SYSTEM_IDS.ftDate, SYSTEM_IDS.ftText]), { nil: undefined }),
    values: fc.dictionary(
      pick(FIELDS),
      fc.array(fc.oneof(pick(IDS).map(ref), pick([...KEYS, "a", "b"]).map(str)), {
        minLength: 1,
        maxLength: 2,
      }),
      { maxKeys: 2 },
    ),
  })
  .map(({ id, text, children, tags, above, type, values }) => ({
    id,
    text,
    children,
    props: {
      ...values,
      ...(tags.length > 0 && { [SYSTEM_IDS.typeField]: tags.map(ref) }),
      ...(above.length > 0 && { [SYSTEM_IDS.extendsField]: above.map(ref) }),
      ...(type !== undefined && { [SYSTEM_IDS.fieldTypeField]: [ref(type)] }),
    },
    createdAt: AT,
    updatedAt: AT,
  }));
const nodesArb = (maxLength: number) =>
  fc.uniqueArray(nodeArb, { selector: (n) => n.id, maxLength });

type Step =
  | { readonly kind: "tx"; readonly tx: StoreTx }
  | { readonly kind: "virtual"; readonly nodes: KbNode[] }
  /** Read one attribute: of one node, by one value, or whole. */
  | {
      readonly kind: "read";
      readonly attr: string;
      readonly how: "of" | "holding" | "all";
      readonly id: string;
    };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({
    kind: fc.constant("tx" as const),
    // One node may be written twice, or deleted and written: it is what it is written last.
    tx: fc.record({
      upserts: fc.array(nodeArb, { maxLength: 3 }),
      deletes: fc.uniqueArray(pick(IDS), { maxLength: 2 }),
    }),
  }),
  fc.record({ kind: fc.constant("virtual" as const), nodes: nodesArb(2) }),
  fc.record({
    kind: fc.constant("read" as const),
    attr: pick(ATTRS),
    how: pick(["of", "holding", "all"] as const),
    id: pick(IDS),
  }),
);

/** The table and the facts kept of it, once `steps` have been read and taken. */
function after(start: KbNode[], steps: readonly Step[]) {
  const table = new NodeTable(start, DERIVED);
  const facts = new NodeFacts(table, DERIVED);
  for (const step of steps) {
    if (step.kind === "read") {
      const relation = facts.relation(step.attr);
      const e = entityOf(step.id, facts);
      if (step.how === "all") relation.all();
      else if (e !== undefined && step.how === "of") relation.of(e);
      else relation.holding(e ?? step.id);
      continue;
    }
    const change = step.kind === "tx" ? table.change(step.tx) : table.changeVirtual(step.nodes);
    if (change !== null) facts.follow(change);
  }
  return { table, facts };
}

function entityOf(id: string, facts: NodeFacts): Entity | undefined {
  const [e] = facts.relation(":node/id").holding(id);
  return e;
}

/** The node `id` names, as a stated fact says it. */
const to = (id: string): Value => [":node/id", id];

/** Every fact `nodes` state, worked out from each node on its own. */
function factsOf(nodes: readonly KbNode[]): StatedFact[] {
  const there = new Map(nodes.map((node) => [node.id, node]));
  const reads = graphReadsIn(
    (id) => there.get(id),
    () => nodes,
  );
  return nodes.flatMap((node): StatedFact[] => {
    const children = node.children.map((id, i) => ({ id, i })).filter(({ id }) => there.has(id));
    return [
      [node.id, ":node/id", node.id],
      [node.id, ":node/text", node.text],
      [node.id, ":node/created-at", node.createdAt],
      [node.id, ":node/updated-at", node.updatedAt],
      ...children.map(({ id }): StatedFact => [node.id, ":node/child", to(id)]),
      ...children.map(({ i }): StatedFact => [node.id, ":node/child-order", i]),
      ...(children.length === 0
        ? []
        : [[node.id, ":node/children", children.map(({ id }) => to(id))] as const]),
      ...Object.entries(node.props).flatMap(([field, values]) =>
        values.map((value): StatedFact => {
          const names = value.t === "ref" && there.has(value.v);
          return [node.id, `:f/${field}`, names ? to(value.v) : value.v];
        }),
      ),
      ...DERIVED.flatMap((entry) =>
        derivedTargets(node, entry, reads)
          .map(({ id }) => id)
          .filter((id) => there.has(id))
          .toSorted()
          .map((id): StatedFact => [node.id, entry.attr, to(id)]),
      ),
    ];
  });
}

/** A value, comparable between two readings: a node by its id, apart from the string that spells it. */
function plain(value: Value): unknown {
  if (value instanceof Entity) return { node: value.id };
  return Array.isArray(value) ? value.map(plain) : value;
}

/** Who holds a value, which comes in no order. */
const ids = (entities: Iterable<Entity>) => [...entities].map((e) => e.id).toSorted();

/** Everything `facts` answers. */
function everything(facts: NodeFacts) {
  const stand = IDS.flatMap((id) => entityOf(id, facts) ?? []);
  const attributes = ATTRS.map((attr) => {
    const relation = facts.relation(attr);
    return {
      attr,
      of: stand.map((e) => [e.id, relation.of(e).map(plain)]),
      all: ids(relation.all()),
      holding: [...stand, ...IDS, ...KEYS, 0, 1].map((v) => [plain(v), ids(relation.holding(v))]),
    };
  });
  return { attributes, inOrder: stand.toSorted(totalOrder).map((e) => e.id) };
}

describe("what the engine keeps of the graph", () => {
  test("is what it would read off the graph as it stands, after any reads and edits", () => {
    fc.assert(
      fc.property(nodesArb(6), fc.array(stepArb, { maxLength: 12 }), (start, steps) => {
        const { table, facts } = after(start, steps);
        const fresh = new NodeTable([...table.stored.values()], DERIVED);
        fresh.withVirtual(table.virtualNodes());
        const kept = everything(facts);
        expect(kept).toEqual(everything(new NodeFacts(fresh, DERIVED)));
        expect(kept.inOrder).toEqual(kept.inOrder.toSorted());
      }),
      { numRuns: 2000 },
    );
  });

  test("keeps every promise the engine relies on, after any reads and edits", () => {
    fc.assert(
      fc.property(nodesArb(6), fc.array(stepArb, { maxLength: 12 }), (start, steps) => {
        const { table, facts } = after(start, steps);
        expect(brokenPromises(facts, factsOf([...table.allNodes()]))).toEqual([]);
      }),
      { numRuns: 1000 },
    );
  });

  test("a write reads the nodes it reaches, not the graph", () => {
    const read: string[] = [];
    const derived = derivedWith({}).map((entry) => ({
      ...entry,
      carriers: [
        { refsOf: ({ id }: KbNode) => (read.push(id), []), unwritten: {} },
        ...entry.carriers,
      ],
    }));
    const nodes = Array.from({ length: 1000 }, (_, i) =>
      nodeOf(`n${i}`, { text: `see [[n${i + 1}]]` }),
    );
    const index = new GraphIndex(nodes, { derived });
    const mentions = `[:find ?to :where [?n :node/id "n1"] [?n :node/mentions ?m] [?m :node/id ?to]]`;
    index.runDatalog(mentions);
    expect(read).toEqual(["n1"]);

    // Read again: the node written, and the one read to mention what came or went.
    const reads = (tx: StoreTx) => {
      read.length = 0;
      index.applyTx(tx);
      return [...new Set(read)].toSorted();
    };
    expect(reads({ upserts: [nodeOf("n5", { text: "edited" })], deletes: [] })).toEqual(["n5"]);
    expect(reads({ upserts: [nodeOf("n1000")], deletes: [] })).toEqual(["n1000"]);
    expect(reads({ upserts: [], deletes: ["n2"] })).toEqual(["n1"]);
    expect(reads({ upserts: [nodeOf("n2")], deletes: [] })).toEqual(["n1", "n2"]);
  });
});

describe("a pull of a node", () => {
  test("gives a value where a node holds at most one, its children as one vector, and else a list", () => {
    // All but the mentions hold one value here: it is given bare only where a node never holds more.
    const props = { "f.to": [ref("c")], [SYSTEM_IDS.typeField]: [ref("t.one")] };
    const nodes = [
      nodeOf("a", { children: ["d"], props }),
      ...["b", "c", "d", "t.one"].map((id) => nodeOf(id)),
    ];
    const index = new GraphIndex(nodes, { derived: DERIVED });
    expect(index.runDatalog('[:find (pull ?n [*]) :where [?n :node/id "a"]]')).toEqual([
      [
        {
          ":node/id": "a",
          ":node/text": "a",
          ":node/created-at": AT,
          ":node/updated-at": AT,
          ":node/child": ["d"],
          ":node/child-order": [0],
          ":node/children": ["d"],
          ":node/mentions": ["b", "c", "t.one"],
          ":node/owner": "b",
          ":node/is": ["t.one"],
          ":f/f.to": ["c"],
          [`:f/${SYSTEM_IDS.typeField}`]: ["t.one"],
        },
      ],
    ]);
  });
});
