/**
 * A `NodeIndex` is one contract with two implementations: the `NodeTable`
 * a host keeps beside a query engine that runs elsewhere, and the
 * `GraphIndex` that keeps its datoms over one. Driven by the same
 * transactions, every point read answers the same from both, and so does
 * the generation a reader keys its cache on. A derived attribute's point
 * read (`related`) is what its datoms state.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { applyTx, SYSTEM_IDS, trashedIn, type KbNode, type StoreTx } from "@kb/model";
import { GraphIndex, backlinksQuery, derivedWith, type NodeIndex } from "@kb/query";
import { NodeTable } from "../src/index/node-table.ts";

const IDS = ["a", "b", "c(+", "d", "e", SYSTEM_IDS.trash] as const;

const nodeArb: fc.Arbitrary<KbNode> = fc.record({
  id: fc.constantFrom(...IDS),
  text: fc.oneof(
    fc.string({ maxLength: 6 }),
    fc.constantFrom(...IDS).map((id) => `see [[${id}]]`),
  ),
  children: fc.uniqueArray(fc.constantFrom(...IDS), { maxLength: 3 }),
  props: fc.dictionary(
    fc.constantFrom("f.one", "f.two"),
    fc.array(
      fc.oneof(
        fc.constantFrom(...IDS).map((v) => ({ t: "ref" as const, v })),
        fc.string({ maxLength: 4 }).map((v) => ({ t: "str" as const, v })),
      ),
      { minLength: 1, maxLength: 2 },
    ),
    { maxKeys: 2 },
  ),
  createdAt: fc.constant("2026-01-01T00:00:00.000Z"),
  updatedAt: fc.constant("2026-01-01T00:00:00.000Z"),
});

type Step =
  | { kind: "tx"; tx: StoreTx }
  | { kind: "rebuild"; nodes: KbNode[] }
  | { kind: "virtual"; nodes: KbNode[] };

/** Who seeds whom: `c(+` is its own, which a node never is (`ownerCarrier`). */
const OWNERS = new Map([
  ["a", "b"],
  ["c(+", "c(+"],
  ["d", SYSTEM_IDS.trash],
]);
const DERIVED_ATTRS = [":node/mentions", ":node/owner"] as const;

const uniqueNodes = fc.uniqueArray(nodeArb, { selector: (n) => n.id, maxLength: 4 });

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("tx" as const),
      tx: fc.record({
        upserts: uniqueNodes,
        deletes: fc.uniqueArray(fc.constantFrom(...IDS), { maxLength: 2 }),
      }),
    }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ kind: fc.constant("rebuild" as const), nodes: uniqueNodes }),
  },
  {
    weight: 1,
    arbitrary: fc.record({ kind: fc.constant("virtual" as const), nodes: uniqueNodes }),
  },
);

function apply(index: NodeIndex, step: Step): void {
  if (step.kind === "tx") index.applyTx(step.tx);
  else if (step.kind === "rebuild") index.rebuild(step.nodes);
  else index.withVirtual(step.nodes);
}

/** Ids no node has, more than an index looks for one by one. */
const MANY_MORE = Array.from({ length: 1200 }, (_, at) => `none.${at}`);

/** Everything a point reader can ask, as one comparable value. */
function reads(index: NodeIndex) {
  return {
    generation: index.generation,
    stored: index.storedNodes().map((n) => n.id),
    all: [...index.allNodes()].map((n) => n.id),
    each: IDS.map((id) => index.getNode(id) ?? null),
    virtual: IDS.map((id) => index.isVirtual(id)),
    refs: [...index.allNodes()].map((n) => [...index.referencesOf(n)].toSorted()),
    related: IDS.map((id) => DERIVED_ATTRS.map((attr) => index.related(id, attr))),
    trashed: index.trashed,
    referrers: index.referrersOf(IDS),
    refersTo: [...index.allNodes()].map((n) => [...index.refersTo(n)].toSorted()),
    search: index.search("[[", 3).map((n) => n.id),
    searchWithTrashed: index.search("[[", 3, true).map((n) => n.id),
  };
}

/** What `index`'s datalog says `id` points at by `attr`, sorted. */
const targets = (index: GraphIndex, id: string, attr: string) =>
  index
    .runDatalog(
      `[:find ?to :in $ ?id :where [?n :node/id ?id] [?n ${attr} ?t] [?t :node/id ?to]]`,
      id,
    )
    .map(([to]) => String(to))
    .toSorted();

describe("NodeIndex contract", () => {
  test("NodeTable and GraphIndex answer every point read alike", () => {
    fc.assert(
      fc.property(uniqueNodes, fc.array(stepArb, { maxLength: 8 }), (start, steps) => {
        const derived = derivedWith({ owners: OWNERS });
        const table = new NodeTable(start, derived);
        const index = new GraphIndex(start, { derived });
        expect(reads(table)).toEqual(reads(index));
        for (const step of steps) {
          apply(table, step);
          apply(index, step);
          expect(reads(table)).toEqual(reads(index));
        }
      }),
    );
  });

  test("its stored nodes are what the store's transactions leave, and a list of them stays as it was given", () => {
    fc.assert(
      fc.property(uniqueNodes, fc.array(stepArb, { maxLength: 8 }), (start, steps) => {
        const derived = derivedWith({ owners: OWNERS });
        for (const index of [new NodeTable(start, derived), new GraphIndex(start, { derived })]) {
          let store: KbNode[] = start;
          for (const step of steps) {
            const list = index.storedNodes();
            const was = [...list];
            apply(index, step);
            // Deletes first, then upserts: a node deleted and written in one transaction stands.
            if (step.kind === "tx") store = [...applyTx(store, step.tx).values()];
            else if (step.kind === "rebuild") store = step.nodes;
            expect([...index.stored.values()]).toEqual(store);
            expect(index.storedNodes()).toEqual(store);
            for (const id of IDS) expect(index.stored.has(id)).toBe(store.some((n) => n.id === id));
            expect(list).toEqual(was);
          }
        }
      }),
    );
  });

  test("a derived attribute's point read is what its datoms state", () => {
    fc.assert(
      fc.property(uniqueNodes, fc.array(stepArb, { maxLength: 8 }), (start, steps) => {
        const index = new GraphIndex(start, { derived: derivedWith({ owners: OWNERS }) });
        for (const step of steps) apply(index, step);
        for (const id of IDS)
          for (const attr of DERIVED_ATTRS)
            expect([...index.related(id, attr)].toSorted(), `${attr} of ${id}`).toEqual(
              targets(index, id, attr),
            );
        // Who seeds a node: one owner at most, never itself.
        for (const id of IDS)
          expect(index.related(id, ":node/owner").length).toBeLessThanOrEqual(1);
        expect(index.related("c(+", ":node/owner")).toEqual([]);
      }),
    );
  });

  test("who refers to a node is who its backlinks name, and who refers to a field is who holds it too", () => {
    fc.assert(
      fc.property(uniqueNodes, fc.array(stepArb, { maxLength: 8 }), (start, steps) => {
        const index = new GraphIndex(start, { derived: derivedWith({ owners: OWNERS }) });
        for (const step of steps) {
          apply(index, step);
          const asked = [...IDS, "f.one"];
          const referrers = index.referrersOf(asked);
          const withMore = index.referrersOf([...asked, ...MANY_MORE]);
          for (const id of asked) expect(withMore.get(id)).toEqual(referrers.get(id));
          for (const id of IDS.filter((each) => index.getNode(each) !== undefined)) {
            const backlinks = index.runDatalog(backlinksQuery(id)).map(([from]) => String(from));
            expect(referrers.get(id), `who refers to ${id}`).toEqual(backlinks.toSorted());
          }
          const holding = [...index.allNodes()].filter(({ props }) => "f.one" in props);
          expect(referrers.get("f.one")).toEqual(holding.map(({ id }) => id).toSorted());
        }
      }),
    );
  });

  test("what a node refers to is who it is a referrer of, also before it is stored", () => {
    fc.assert(
      fc.property(
        uniqueNodes,
        fc.array(stepArb, { maxLength: 8 }),
        nodeArb,
        (start, steps, planned) => {
          const index = new NodeTable(start, derivedWith({ owners: OWNERS }));
          for (const step of steps) apply(index, step);
          const refersTo = index.refersTo(planned);
          index.applyTx({ upserts: [planned], deletes: [] });
          expect(index.refersTo(planned)).toEqual(refersTo);
          for (const id of [...IDS, "f.one", "f.two"]) {
            const by = [...index.allNodes()].filter((node) => index.refersTo(node).has(id));
            expect(index.referrersOf([id]).get(id)).toEqual(by.map((node) => node.id).toSorted());
          }
        },
      ),
    );
  });

  test("a virtual node is one the index serves and does not store", () => {
    fc.assert(
      fc.property(uniqueNodes, fc.array(stepArb, { maxLength: 8 }), (start, steps) => {
        const table = new NodeTable(start, derivedWith({}));
        for (const step of steps) apply(table, step);
        const stored = new Set(table.storedNodes().map((n) => n.id));
        for (const id of IDS)
          expect(table.isVirtual(id)).toBe(table.getNode(id) !== undefined && !stored.has(id));
      }),
    );
  });

  test("what is in Trash is what stands under it now, and a search finds it where it is asked to", () => {
    fc.assert(
      fc.property(uniqueNodes, fc.array(stepArb, { maxLength: 8 }), (start, steps) => {
        const index = new NodeTable(start, derivedWith({}));
        for (const step of steps) {
          expect(index.trashed).toBe(index.trashed);
          apply(index, step);
          const nodes = new Map([...index.allNodes()].map((n) => [n.id, n]));
          const trashed = trashedIn(nodes);
          expect(index.trashed).toEqual(trashed);
          const live = [...nodes.keys()].filter((id) => !trashed.has(id)).toSorted();
          expect(index.search("").map((n) => n.id)).toEqual(live);
          expect(index.search("", 2).map((n) => n.id)).toEqual(live.slice(0, 2));
          const all = [...nodes.keys()].toSorted();
          expect(index.search("", undefined, true).map((n) => n.id)).toEqual(all);
          expect(index.search("", 2, true).map((n) => n.id)).toEqual(all.slice(0, 2));
        }
      }),
    );
  });

  test("a transaction that changes nothing keeps the generation", () => {
    const table = new NodeTable([], derivedWith({}));
    const before = table.generation;
    table.applyTx({ upserts: [], deletes: ["missing"] });
    expect(table.generation).toBe(before);
  });

  test("search finds a node by its text or its name, alike in every implementation", () => {
    const at = "2026-11-14T00:00:00.000Z";
    const node = (id: string, text: string, props: KbNode["props"] = {}): KbNode => ({
      id,
      text,
      props,
      children: [],
      createdAt: at,
      updatedAt: at,
    });
    const nodes = [
      node("t.task", "task", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
        [SYSTEM_IDS.tagTitleField]: [{ t: "str", v: "[[sys.f.node.text]] for [[f.who]]" }],
      }),
      node("ann", "Ann"),
      node("rob", "Robert"),
      node("check", "Check up with [[rob|Rob]] in `code`"),
      node("t1", "ship", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: "t.task" }],
        "f.who": [{ t: "ref", v: "ann" }],
      }),
    ];
    const derived = derivedWith({ owners: OWNERS });
    const indexes: NodeIndex[] = [
      new NodeTable(nodes, derived),
      new GraphIndex(nodes, { derived }),
    ];
    for (const index of indexes) {
      expect(index.search("SHIP").map((n) => n.id)).toEqual(["t1"]);
      // "ann" is Ann's text, and t1's title is "ship for Ann".
      expect(index.search("for ann").map((n) => n.id)).toEqual(["t1"]);
      expect(index.search("ann").map((n) => n.id)).toEqual(["ann", "t1"]);
      // The words "check" reads as, not only its markup; the stored text still finds it.
      expect(index.search("with rob in code").map((n) => n.id)).toEqual(["check"]);
      expect(index.search("[[rob|").map((n) => n.id)).toEqual(["check"]);
    }
  });
});
