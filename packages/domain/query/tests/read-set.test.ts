/**
 * An index runs a query again only when a transaction touched what its last
 * run read (DESIGN.md → Query layer → A run's read set). The law: after any
 * sequence of transactions, the answer the index gives is the answer an
 * index built fresh over the same nodes gives, in the same order. The
 * examples pin which edits a read set lets through and which it does not,
 * negative reads and clocked answers included.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { bundledDerived } from "@kb/bundled";
import {
  canonicalJsonl,
  type ClockSample,
  type KbNode,
  type PropValue,
  type StoreTx,
} from "@kb/model";
import { GraphIndex, lowerIr, parseEdn, printEdn } from "@kb/query";
import { treeArb } from "./condition-arb.ts";
import { ednCorpus } from "./edn-corpus.ts";

const AT = "2026-10-20T10:00:00.000Z";
const CLOCK: ClockSample = { nowMs: Date.UTC(2026, 9, 20, 12), timeZone: "UTC" };

/** The ids and fields `treeArb`'s conditions name, so its rows meet the graph. */
const IDS = ["a", "b", "c", "d", "tag.todo", "s.doing"];
const TEXTS = ["draft", "Doing", "kb notes", "", "see [[a]]", "2026-10-21"];
const DATES = ["2026-10-14", "2026-10-20", "2026-10-21", "2026-11-03"];

const pick = <T>(xs: readonly T[]) => fc.constantFrom(...xs);
const ref = pick([...IDS, "gone"]).map((v): PropValue => ({ t: "ref", v }));
const str = pick([...TEXTS, ...DATES]).map((v): PropValue => ({ t: "str", v }));
// Small integers are eids too: a run revives one as a node once its attribute holds a ref.
const num = pick([1000.5, 3.25, -7.5, 0.5, 1, 2, 3]).map((v): PropValue => ({ t: "num", v }));
const bool = fc.boolean().map((v): PropValue => ({ t: "bool", v }));
const FIELD_VALUES: Record<string, fc.Arbitrary<PropValue>> = {
  "sys.f.type": ref,
  status: fc.oneof(ref, str),
  due: str,
  est: fc.oneof({ weight: 4, arbitrary: num }, { weight: 1, arbitrary: ref }),
  note: fc.oneof(str, bool),
  owner: ref,
};

const nodeArb = (id: string): fc.Arbitrary<KbNode> =>
  fc
    .record({
      text: pick(TEXTS),
      children: fc.uniqueArray(pick([...IDS, "gone"]), { maxLength: 3 }),
      props: fc.record(
        Object.fromEntries(
          Object.entries(FIELD_VALUES).map(([f, v]) => [f, fc.array(v, { maxLength: 2 })]),
        ),
      ),
      updatedAt: pick(["2026-10-01T00:00:00.000Z", "2026-10-19T00:00:00.000Z", AT]),
    })
    .map(({ text, children, props, updatedAt }) => ({
      id,
      text,
      children: children.filter((c) => c !== id),
      props: Object.fromEntries(Object.entries(props).filter(([, vs]) => vs.length > 0)),
      createdAt: AT,
      updatedAt,
    }));

const graphArb: fc.Arbitrary<KbNode[]> = fc
  .subarray(IDS, { minLength: 2 })
  .chain((ids) => fc.tuple(...ids.map(nodeArb)));

/** One edit: a node written whole (made, if it was not there), written twice, or one deleted. */
const txArb: fc.Arbitrary<StoreTx> = fc.oneof(
  {
    weight: 4,
    arbitrary: pick(IDS)
      .chain(nodeArb)
      .map((n) => ({ upserts: [n], deletes: [] })),
  },
  {
    weight: 1,
    arbitrary: pick(IDS)
      .chain((id) => fc.tuple(nodeArb(id), nodeArb(id)))
      .map((upserts) => ({ upserts, deletes: [] })),
  },
  { weight: 1, arbitrary: pick(IDS).map((id) => ({ upserts: [], deletes: [id] })) },
);

/** Queries over value tests, negations, `missing?`, a pull, a count and raw datalog, beside the builder's. */
const HAND: readonly string[] = [
  `[:find ?id :where [?n :node/id ?id] (not [?n :f/status _])]`,
  `[:find ?id :where [?n :node/id ?id] [(missing? $ ?n :f/due)]]`,
  `[:find ?id :where [?n :node/id ?id] [(missing? $ ?n :node/_child)]]`,
  `[:find ?v :where [?n :node/id "c"] [(get-else $ ?n :f/_owner "none") ?v]]`,
  `[:find ?id :where [?n :f/due ?d] [(< ?d "2026-10-21")] [?n :node/id ?id]]`,
  `[:find ?id :where [?n :f/due ?d] [(>= "2026-10-20" ?d)] [?n :node/id ?id]]`,
  `[:find ?id :where [?n :node/text ?t] [(clojure.string/starts-with? ?t "Do")] [?n :node/id ?id]]`,
  `[:find ?id :where [?n :node/text ?t] [(kb/includes-ci? ?t "KB")] [?n :node/id ?id]]`,
  `[:find ?id :where [?n :f/est ?e] [(> ?e 1)] [?n :node/id ?id]]`,
  `[:find ?id :where [?n :f/note ?v] [(= ?v true)] [?n :node/id ?id]]`,
  `[:find ?id :where [?n :f/status ?s] [(not= ?s "draft")] [?n :node/id ?id]]`,
  `[:find (count ?n) :where [?n :node/id _]]`,
  `[:find (pull ?n [:node/id :node/text]) :where [?n :f/sys.f.type ?t] [?t :node/id "tag.todo"]]`,
  `[:find ?id :where [?p :node/id "a"] [?p :node/child ?c] [?c :node/id ?id]]`,
  `[:find ?id :where [?p :node/id "b"] [?p :node/child ?c] [?p :node/child-order ?o] [?c :node/id ?id]]`,
  `[:find ?id :where [?n :node/id ?id] (or-join [?n] [?n :f/owner ?o] (and [?n :node/text ?t] [(= ?t "draft")]))]`,
  `[:find ?id :where [?n :node/id ?id] (not-join [?n] [?n :node/mentions ?m] [?m :node/id "a"])]`,
  `[:find ?id :where [?r :node/id "c"] (reach ?r :node/child ?n) [?n :node/id ?id]]`,
  `[:find ?id ?u :where [?n :node/id ?id] [?n :node/updated-at ?u] [(> ?u "2026-10-10")]]`,
  `[:find ?id :where [?n :node/id ?id] [?n :f/due ?d] [(kb/today) ?today] [(<= ?d ?today)]]`,
  `[:find ?x :where [?n :node/id ?x] [(get-else $ ?n :node/text "") ?t]]`,
  `[:find ?v :where [?n :node/id "a"] [?n :f/est ?v]]`,
  `[:find (pull ?n [:node/id :node/_child]) :where [?n :node/id "a"]]`,
  `[:find ?id :where [?n :f/est ?v] [(clojure.string/includes? ?n "x")] [(> ?v 1)] [?n :node/id ?id]]`,
  `[:find ?t :where [[:node/id "a"] :node/text ?t]]`,
  `[:find ?id :where [?n :f/status [:node/id "s.doing"]] [?n :node/id ?id]]`,
  `[:find ?id :where [?n :f/status ?s] [(= ?s [:node/id "b"])] [?n :node/id ?id]]`,
  `[:find ?id :where [?n :node/id ?id] (not [?n :f/owner [:node/id "c"]])]`,
  `[:find ?id :where [?n :node/id ?id] [(ground [:node/id "d"]) ?o] [?n :f/owner ?o]]`,
  // Whatever a query makes of its rows is made in their order.
  `[:find ?text ?id :where [?n :node/id ?id] [?n :node/text ?text]]`,
  `[:find ?s ?id :where [?n :f/status ?s] [?n :node/id ?id]]`,
  `[:find ?a ?b :where [?a :node/mentions ?b]]`,
  `[:find ?a ?b ?o :where [?a :node/child ?b] [(compare ?a ?b) ?o]]`,
  `[:find ?v :where [?n :f/note ?v]]`,
  `[:find [?id ...] :where [?n :f/sys.f.type ?t] [?n :node/id ?id]]`,
  `[:find ?id . :where [?n :f/sys.f.type ?t] [?t :node/id "tag.todo"] [?n :node/id ?id]]`,
  `[:find ?s (collect ?id) (sum ?e) :where [?n :f/status ?s] [?n :f/est ?e] [?n :node/id ?id]]`,
  `[:find ?s (collect ?t) (collect ?id) :where [?n :f/status ?s] [?n :node/text ?t] [?n :node/id ?id]]`,
  `[:find ?p (collect ?c) :where [?p :node/child ?c] [?p :node/child-order ?o]]`,
  `[:find ?t :where [?p :node/child ?c] [?p :node/child-order ?o] [?c :node/text ?t]]`,
  `[:find [?c ...] :where [?p :node/child ?c] [?p :node/child-order ?o]]`,
  `[:find (pull ?n [:node/child :f/status :node/mentions]) :where [?n :node/id _]]`,
  `[:find (pull ?n [*]) :where [?n :node/id "a"]]`,
  `[:find (pull ?t [[:f/_sys.f.type :limit 1]]) :where [?t :node/id "tag.todo"]]`,
];

const corpus = ednCorpus()
  .filter((entry) => entry.ir.in === undefined)
  .map((entry) => entry.edn);

const queryArb: fc.Arbitrary<string> = fc.oneof(
  treeArb(2).map((tree) => printEdn(lowerIr(tree))),
  pick(HAND),
  pick(corpus),
);

const options = { derived: bundledDerived(), clock: () => CLOCK };

/** `nodes` as a store opened now hands them over: by id, and each one's fields by theirs. */
function opened(nodes: readonly KbNode[]): KbNode[] {
  const lines = canonicalJsonl(nodes).split("\n").filter(Boolean);
  return lines.map((line) => JSON.parse(line) as KbNode);
}

/** What a query answers, or that it threw. */
function outcome(index: GraphIndex, edn: string): string {
  try {
    const { rows, holdsUntilMs } = index.answerDatalog(edn);
    return JSON.stringify([rows, holdsUntilMs]);
  } catch (error) {
    return `threw ${error instanceof Error ? error.name : "?"}`;
  }
}

describe("an answer the index remembers", () => {
  test("is the answer an index built fresh gives, row for row, after any edits", () => {
    fc.assert(
      fc.property(
        graphArb,
        fc.array(queryArb, { minLength: 1, maxLength: 6 }),
        fc.array(txArb, { minLength: 1, maxLength: 8 }),
        (nodes, queries, txs) => {
          const index = new GraphIndex(nodes, options);
          for (const edn of queries) outcome(index, edn);
          for (const tx of txs) {
            index.applyTx(tx);
            const fresh = new GraphIndex(opened(index.storedNodes()), options);
            for (const edn of queries)
              expect({ edn, answer: outcome(index, edn) }).toEqual({
                edn,
                answer: outcome(fresh, edn),
              });
          }
        },
      ),
      { numRuns: 300 },
    );
  }, 30_000);
});

function node(id: string, extra: Partial<KbNode> = {}): KbNode {
  return { id, text: id, props: {}, children: [], createdAt: AT, updatedAt: AT, ...extra };
}

const tagged = (tag: string): KbNode["props"] => ({ "sys.f.type": [{ t: "ref", v: tag }] });

/** How many runs answering `edn` once more costs after `tx`. */
function rerunsAfter(index: GraphIndex, edn: string, tx: StoreTx): number {
  index.answerDatalog(edn);
  const before = index.runs;
  index.applyTx(tx);
  index.answerDatalog(edn);
  return index.runs - before;
}

describe("a read set", () => {
  const todos = printEdn(lowerIr([{ kind: "has-tag", tag: "tag.todo" }]));
  const graph = () => [
    node("tag.todo"),
    node("tag.other"),
    node("x", { props: tagged("tag.todo") }),
    node("y"),
  ];

  test("an edit to what a query did not read runs nothing", () => {
    const index = new GraphIndex(graph(), options);
    expect(
      rerunsAfter(index, todos, { upserts: [node("y", { text: "typed" })], deletes: [] }),
    ).toBe(0);
    expect(
      rerunsAfter(index, todos, {
        upserts: [node("x", { text: "typed", props: tagged("tag.todo") })],
        deletes: [],
      }),
    ).toBe(0);
    expect(
      rerunsAfter(index, todos, {
        upserts: [node("y", { props: tagged("tag.other") })],
        deletes: [],
      }),
    ).toBe(0);
  });

  test("an edit to what it read runs it again", () => {
    const index = new GraphIndex(graph(), options);
    expect(
      rerunsAfter(index, todos, {
        upserts: [node("y", { props: tagged("tag.todo") })],
        deletes: [],
      }),
    ).toBe(1);
    expect(new Set(index.answerDatalog(todos).rows.map((r) => r[0]))).toEqual(new Set(["x", "y"]));
    expect(rerunsAfter(index, todos, { upserts: [], deletes: ["x"] })).toBe(1);
  });

  test("a node made that no clause matches runs nothing; one that matches runs it", () => {
    const index = new GraphIndex(graph(), options);
    expect(rerunsAfter(index, todos, { upserts: [node("z")], deletes: [] })).toBe(0);
    expect(
      rerunsAfter(index, todos, {
        upserts: [node("w", { props: tagged("tag.todo") })],
        deletes: [],
      }),
    ).toBe(1);
  });

  test("a read that found nothing is a read: the node it names, made, runs it", () => {
    const later = printEdn(lowerIr([{ kind: "has-tag", tag: "tag.later" }]));
    const index = new GraphIndex([...graph(), node("v", { props: tagged("tag.later") })], options);
    expect(index.answerDatalog(later).rows).toEqual([]);
    expect(rerunsAfter(index, later, { upserts: [node("tag.later")], deletes: [] })).toBe(1);
    expect(index.answerDatalog(later).rows).toEqual([["v"]]);
  });

  test.each([
    `[:find ?t :where [[:node/id "later"] :node/text ?t]]`,
    `[:find ?v :where [?v :f/up [:node/id "later"]]]`,
    `[:find ?v :where [?v :f/up ?o] [(= ?o [:node/id "later"])]]`,
    `[:find ?v :where [(ground [:node/id "later"]) ?o] [?v :f/up ?o]]`,
  ])("a node named in place is read by its id: %s", (named) => {
    const up = node("v", { props: { up: [{ t: "ref", v: "later" }] } });
    const index = new GraphIndex([...graph(), up], options);
    expect(index.answerDatalog(named).rows).toEqual([]);
    expect(rerunsAfter(index, named, { upserts: [node("later")], deletes: [] })).toBe(1);
    expect(index.answerDatalog(named).rows).toHaveLength(1);
    expect(rerunsAfter(index, named, { upserts: [node("z")], deletes: [] })).toBe(0);
    index.applyTx({ upserts: [], deletes: ["later"] });
    expect(index.answerDatalog(named).rows).toEqual([]);
  });

  test("a negation reads what it rules out", () => {
    const untagged = `[:find ?id :where [?n :node/id ?id] (not [?n :f/sys.f.type _])]`;
    const index = new GraphIndex(graph(), options);
    expect(
      rerunsAfter(index, untagged, { upserts: [node("y", { text: "typed" })], deletes: [] }),
    ).toBe(0);
    expect(
      rerunsAfter(index, untagged, {
        upserts: [node("y", { props: tagged("tag.other") })],
        deletes: [],
      }),
    ).toBe(1);
  });

  test("a value test lets through only the values it could keep", () => {
    const kb = printEdn(lowerIr([{ kind: "text-contains", text: "kb", exactCase: false }]));
    const index = new GraphIndex(graph(), options);
    expect(rerunsAfter(index, kb, { upserts: [node("y", { text: "typed" })], deletes: [] })).toBe(
      0,
    );
    expect(
      rerunsAfter(index, kb, { upserts: [node("y", { text: "KB notes" })], deletes: [] }),
    ).toBe(1);
    expect(rerunsAfter(index, kb, { upserts: [node("y", { text: "gone" })], deletes: [] })).toBe(1);
  });

  test("raw datalog, a caller's rules, and an attribute pull read everything", () => {
    const index = new GraphIndex(graph(), options);
    const raw = `[:find ?x :where [?n :node/id ?x] [(get-else $ ?n :node/text "") ?t]]`;
    expect(parseEdn(raw).kind).toBe("raw");
    const pull = `[:find (pull ?n [*]) :where [?n :node/id "x"]]`;
    for (const [i, edn] of [raw, pull].entries()) {
      const typed = { upserts: [node("y", { text: `typed ${i}` })], deletes: [] };
      expect(rerunsAfter(index, edn, typed)).toBe(1);
    }
  });

  test("the order a node lists its values in is read with them", () => {
    const edn = `[:find ?id :where [?p :node/id "p"] [?p :node/child ?c] [?p :node/child-order ?o] [?c :node/id ?id]]`;
    const pull = `[:find (pull ?p [:node/child]) :where [?p :node/id "p"]]`;
    const index = new GraphIndex(
      [...graph(), node("p", { children: ["y", "x", "tag.other"] })],
      options,
    );
    for (const ask of [edn, pull]) index.answerDatalog(ask);
    const moved = node("p", { children: ["x", "y", "tag.other"] });
    expect(rerunsAfter(index, edn, { upserts: [moved], deletes: [] })).toBe(1);
    expect(index.answerDatalog(edn).rows).toEqual([["x"], ["y"], ["tag.other"]]);
    expect(index.answerDatalog(pull).rows).toEqual([[{ ":node/child": ["x", "y", "tag.other"] }]]);
    const renamed = { ...moved, text: "typed" };
    expect(rerunsAfter(index, edn, { upserts: [renamed], deletes: [] })).toBe(0);
  });

  test("a rebuild forgets every answer", () => {
    const index = new GraphIndex(graph(), options);
    index.answerDatalog(todos);
    index.rebuild(graph());
    index.answerDatalog(todos);
    expect(index.runs).toBe(2);
  });

  test("a clocked answer is run again once its time is up, without an edit", () => {
    let now = CLOCK.nowMs;
    const index = new GraphIndex(graph(), {
      derived: bundledDerived(),
      clock: () => ({ ...CLOCK, nowMs: now }),
    });
    const today = `[:find ?d :where [(kb/today) ?d] [?n :node/id "x"]]`;
    const first = index.answerDatalog(today);
    index.answerDatalog(today);
    expect(index.runs).toBe(1);
    now = first.holdsUntilMs ?? 0;
    expect(index.answerDatalog(today).rows).toEqual([["2026-10-21"]]);
    expect(index.runs).toBe(2);
  });

  test("a query with inputs is run every time", () => {
    const index = new GraphIndex(graph(), options);
    const edn = `[:find ?id :in $ ?t :where [?n :node/text ?t] [?n :node/id ?id]]`;
    index.answerDatalog(edn, "x");
    index.answerDatalog(edn, "x");
    expect(index.runs).toBe(2);
  });
});
