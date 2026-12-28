/**
 * An index runs a query again only when a transaction touched what its last
 * run read (DESIGN.md → Query layer → A run's read set). The law: after any
 * sequence of transactions, the answer the index gives is the answer an
 * index built fresh over the same nodes gives, in the same order. The
 * examples pin which edits a read set lets through and which it does not,
 * negative reads and clocked answers included. A walk (`reach`) from a named
 * node has a law of its own at the end, over an outline whose tree moves, and
 * for every way an index is kept and asked again.
 */
import { describe, expect, spyOn, test } from "bun:test";
import fc from "fast-check";
import { bundledDerived } from "@kb/bundled";
import { KeptWalks } from "@kb/datalog";
import {
  applyTx,
  canonicalJsonl,
  diffTx,
  type ClockSample,
  type KbNode,
  type PropValue,
  type StoreTx,
} from "@kb/model";
import {
  derivedWith,
  GraphIndex,
  inThreadPort,
  lowerIr,
  parseEdn,
  printEdn,
  RemoteIndex,
  type AskedQuery,
} from "@kb/query";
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
function outcome(index: GraphIndex, edn: string, shown = false): string {
  try {
    const { rows, holdsUntilMs } = index.answerDatalog({ edn, shown });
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

/** How many runs answering `asked`, a query as a program asks it unless it says more, once more costs after `tx`. */
function rerunsAfter(index: GraphIndex, asked: string | AskedQuery, tx: StoreTx): number {
  const query = typeof asked === "string" ? { edn: asked } : asked;
  index.answerDatalog(query);
  const before = index.runs;
  index.applyTx(tx);
  index.answerDatalog(query);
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
    expect(new Set(index.answerDatalog({ edn: todos }).rows.map((r) => r[0]))).toEqual(
      new Set(["x", "y"]),
    );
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
    expect(index.answerDatalog({ edn: later }).rows).toEqual([]);
    expect(rerunsAfter(index, later, { upserts: [node("tag.later")], deletes: [] })).toBe(1);
    expect(index.answerDatalog({ edn: later }).rows).toEqual([["v"]]);
  });

  test.each([
    `[:find ?t :where [[:node/id "later"] :node/text ?t]]`,
    `[:find ?v :where [?v :f/up [:node/id "later"]]]`,
    `[:find ?v :where [?v :f/up ?o] [(= ?o [:node/id "later"])]]`,
    `[:find ?v :where [(ground [:node/id "later"]) ?o] [?v :f/up ?o]]`,
  ])("a node named in place is read by its id: %s", (named) => {
    const up = node("v", { props: { up: [{ t: "ref", v: "later" }] } });
    const index = new GraphIndex([...graph(), up], options);
    expect(index.answerDatalog({ edn: named }).rows).toEqual([]);
    expect(rerunsAfter(index, named, { upserts: [node("later")], deletes: [] })).toBe(1);
    expect(index.answerDatalog({ edn: named }).rows).toHaveLength(1);
    expect(rerunsAfter(index, named, { upserts: [node("z")], deletes: [] })).toBe(0);
    index.applyTx({ upserts: [], deletes: ["later"] });
    expect(index.answerDatalog({ edn: named }).rows).toEqual([]);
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
    for (const ask of [edn, pull]) index.answerDatalog({ edn: ask });
    const moved = node("p", { children: ["x", "y", "tag.other"] });
    expect(rerunsAfter(index, edn, { upserts: [moved], deletes: [] })).toBe(1);
    expect(index.answerDatalog({ edn }).rows).toEqual([["x"], ["y"], ["tag.other"]]);
    expect(index.answerDatalog({ edn: pull }).rows).toEqual([
      [{ ":node/child": ["x", "y", "tag.other"] }],
    ]);
    const renamed = { ...moved, text: "typed" };
    expect(rerunsAfter(index, edn, { upserts: [renamed], deletes: [] })).toBe(0);
  });

  test("a rebuild forgets every answer", () => {
    const index = new GraphIndex(graph(), options);
    index.answerDatalog({ edn: todos });
    index.rebuild(graph());
    index.answerDatalog({ edn: todos });
    expect(index.runs).toBe(2);
  });

  test("a clocked answer is run again once its time is up, without an edit", () => {
    let now = CLOCK.nowMs;
    const index = new GraphIndex(graph(), {
      derived: bundledDerived(),
      clock: () => ({ ...CLOCK, nowMs: now }),
    });
    const today = `[:find ?d :where [(kb/today) ?d] [?n :node/id "x"]]`;
    const first = index.answerDatalog({ edn: today });
    index.answerDatalog({ edn: today });
    expect(index.runs).toBe(1);
    now = first.holdsUntilMs ?? 0;
    expect(index.answerDatalog({ edn: today }).rows).toEqual([["2026-10-21"]]);
    expect(index.runs).toBe(2);
  });

  test("a query with inputs is run every time", () => {
    const index = new GraphIndex(graph(), options);
    const edn = `[:find ?id :in $ ?t :where [?n :node/text ?t] [?n :node/id ?id]]`;
    index.answerDatalog({ edn, inputs: ["x"] });
    index.answerDatalog({ edn, inputs: ["x"] });
    expect(index.runs).toBe(2);
  });
});

const TRASH = "sys.trash";
/** The nodes of a tag as a person is shown them: a walk down from Trash meets none of them. */
const shownOf = (tag: string) => ({
  edn: `[:find ?id :where [?t :node/id "${tag}"] [?n :f/sys.f.type ?t] [?n :node/id ?id]]`,
  shown: true,
});

describe("a walk from a named node", () => {
  /** home > a > b > c, and Trash > t > u; every one of them a todo, `loose` under nothing. */
  const outline = () => [
    node("tag.todo"),
    ...[
      node("home", { children: ["a"] }),
      node("a", { children: ["b"] }),
      node("b", { children: ["c"] }),
      node("c"),
      node(TRASH, { children: ["t"] }),
      node("t", { children: ["u"] }),
      node("u"),
      node("loose"),
    ].map((n) => ({ ...n, props: tagged("tag.todo") })),
  ];
  const [down, up, near, between, live] = [
    `[:find ?id :where [?r :node/id "a"] (reach ?r :node/child ?n) [?n :node/id ?id]]`,
    `[:find ?id :where [?r :node/id "c"] (reach ?n :node/child ?r) [?n :node/id ?id]]`,
    `[:find ?id :where [?r :node/id "a"] (reach ?r :node/child ?n 1) [?n :node/id ?id]]`,
    `[:find ?id :where [?r :node/id "a"] [?n :node/id "loose"] (reach ?r :node/child ?n) [?n :node/id ?id]]`,
    shownOf("tag.todo"),
  ];
  const todo = tagged("tag.todo");
  const under = (id: string, ...children: string[]) => node(id, { children, props: todo });
  const plain = (id: string) => node(id);

  test.each<[what: string, asked: string | AskedQuery, tx: StoreTx, runs: number]>([
    ["a new row beside it", down, write(under("home", "a", "new"), plain("new")), 0],
    ["a row that moves beside it", down, write(under("home", "a", "t"), under(TRASH)), 0],
    ["a typed word in it", down, write({ ...under("b", "c"), text: "typed" }), 0],
    ["a new row in it", down, write(under("b", "c", "new"), plain("new")), 1],
    ["a level under its last row", down, write(under("c", "new"), plain("new")), 1],
    ["a row that moves out of it", down, write(under("a"), under("home", "a", "b")), 1],
    ["a row that moves into it", down, write(under("b", "c", "t"), under(TRASH)), 1],
    ["a row of it deleted, which its parent still names", down, write("c"), 1],
    ["the node it starts at deleted", down, write("a"), 1],
    ["walked up, a new row under a parent", up, write(under("a", "b", "new"), plain("new")), 0],
    ["walked up, a new row under where it starts", up, write(under("c", "new"), plain("new")), 0],
    ["walked up, a second parent", up, write(under("t", "u", "b")), 1],
    ["walked up, a new row above it all", up, write(under("new", "home")), 1],
    ["walked up, a parent that lets go", up, write(under("a"), under("home", "a", "b")), 1],
    ["bounded, a new row past the bound", near, write(under("b", "c", "new"), plain("new")), 0],
    ["bounded, a new row within it", near, write(under("a", "b", "new"), plain("new")), 1],
    [
      "between two, a way of two new edges",
      between,
      write(under("c", "x"), under("x", "loose")),
      1,
    ],
    ["not in Trash, a new row anywhere", live, write(under("home", "a", "new"), plain("new")), 0],
    ["not in Trash, a row that moves", live, write(under("a"), under("home", "a", "b")), 0],
    ["not in Trash, a row put there", live, write(under("b"), under(TRASH, "t", "c")), 1],
    ["not in Trash, a row put deep there", live, write(under("b"), under("u", "c")), 1],
    ["not in Trash, a row brought back", live, write(under("t"), under("b", "c", "u")), 1],
  ])("%s", (_what, asked, change, runs) => {
    const index = new GraphIndex(outline(), options);
    expect(rerunsAfter(index, asked, change)).toBe(runs);
    const fresh = new GraphIndex(opened(index.storedNodes()), options);
    const { edn, shown = false } = typeof asked === "string" ? { edn: asked } : asked;
    expect(outcome(index, edn, shown)).toBe(outcome(fresh, edn, shown));
  });

  test("a node it starts at that is not there yet is read by its id", () => {
    const later = down.replace(`"a"`, `"later"`);
    const index = new GraphIndex(outline(), options);
    expect(rerunsAfter(index, later, write(under("c", "new"), plain("new")))).toBe(0);
    expect(rerunsAfter(index, later, write(under("later", "loose")))).toBe(1);
    expect(index.answerDatalog({ edn: later }).rows).toEqual([["loose"]]);
  });

  test("from a node nothing names it reads every edge", () => {
    const any = `[:find ?id :where [?r :node/text "a"] (reach ?r :node/child ?n) [?n :node/id ?id]]`;
    const index = new GraphIndex(outline(), options);
    expect(rerunsAfter(index, any, write(under("t", "u", "new"), plain("new")))).toBe(1);
  });

  test("past 50,000 nodes it reads every edge, so what a kept answer holds has a bound", () => {
    const many = Array.from({ length: 50_001 }, (_, i) => `m${i}`);
    const grown = [...outline(), under("big", ...many), ...many.map(plain)];
    const index = new GraphIndex(grown, options);
    const asked = `[:find (count ?n) :where [?r :node/id "big"] (reach ?r :node/child ?n)]`;
    expect(rerunsAfter(index, asked, write(under("c", "new"), plain("new")))).toBe(1);
    expect(index.answerDatalog({ edn: asked }).rows).toEqual([[50_001]]);
  });

  test("a new row runs none of 20 queries shown to a person, and a row put there runs each once", () => {
    const tags = Array.from({ length: 20 }, (_, i) => `tag.${i}`);
    const rows = tags.flatMap((tag, i) => [
      node(tag),
      node(`live.${i}`, { props: tagged(tag) }),
      node(`gone.${i}`, { props: tagged(tag) }),
    ]);
    const index = new GraphIndex(
      [...outline(), ...rows, under("u", ...tags.map((_, i) => `gone.${i}`))],
      options,
    );
    const shown = tags.map(shownOf);
    const answers = () => shown.map((asked) => index.answerDatalog(asked).rows);
    expect(answers()).toEqual(tags.map((_, i) => [[`live.${i}`]]));
    const asked = index.runs;
    for (let i = 0; i < 20; i += 1) {
      index.applyTx(write(under("c", ...Array.from({ length: i + 1 }, (_, at) => `new.${at}`))));
      index.applyTx(write(plain(`new.${i}`)));
      answers();
    }
    expect(index.runs - asked).toBe(0);
    index.applyTx(write(under(TRASH, "live.0", "t")));
    expect(answers()).toEqual(tags.map((_, i) => (i === 0 ? [] : [[`live.${i}`]])));
    expect(index.runs - asked).toBe(20);
  });

  test("into Trash is taken once for every query shown, until what is there moves", () => {
    const keep = spyOn(KeptWalks.prototype, "keep");
    const index = new GraphIndex(outline(), options);
    const walks = (...changes: readonly KbNode[]) => {
      if (changes.length > 0) index.applyTx(write(...changes));
      for (const tag of ["tag.todo", "tag.done", "tag.none"]) index.answerDatalog(shownOf(tag));
      index.showDatalog("[:find ?n :in $ ?text :where [?n :node/text ?text]]", "a");
      return new Set(keep.mock.calls.map(([, , met]) => met)).size;
    };
    expect(walks()).toBe(1);
    expect(walks(under("home", "a", "new"), under("new"))).toBe(1);
    expect(walks(under("b"), under("u", "c"))).toBe(2);
    keep.mockRestore();
  });
});

/** A write: each node given whole, and each id deleted. */
function write(...changes: readonly (KbNode | string)[]): StoreTx {
  return {
    upserts: changes.filter((change) => typeof change !== "string"),
    deletes: changes.filter((change) => typeof change === "string"),
  };
}

/** A query, and the rules it is asked with where it reads one. */
interface Asked {
  readonly edn: string;
  readonly inputs: readonly unknown[];
}

/** An index as something asks it again after each write. */
interface Reader {
  readonly applyTx: (change: StoreTx) => void;
  readonly answer: (asked: Asked) => string | Promise<string>;
  /** How many times it ran a query, where it can tell. */
  readonly runs: () => number;
}

const plainOptions = { derived: derivedWith({}) };
const engineHere = () => inThreadPort({ carriers: [] }, () => 0, queueMicrotask);

/** Every way an index is kept in step and asked again. */
const READERS: Record<string, (nodes: KbNode[], asked: readonly Asked[]) => Reader> = {
  "that remembers its answers": (nodes) => reading(new GraphIndex(nodes, plainOptions)),
  "whose answers a subscription holds": (nodes, asked) => {
    const index = new GraphIndex(nodes, plainOptions);
    for (const { edn, inputs } of asked) if (inputs.length === 0) index.retainDatalog(edn);
    return reading(index);
  },
  "behind a port": (nodes) => {
    const index = new RemoteIndex(nodes, {}, engineHere, { set: () => () => undefined });
    return {
      applyTx: (change) => index.applyTx(change),
      answer: async ({ edn, inputs }) => {
        const answer = await index.transport.run({ edn, inputs, budgetMs: 1 });
        return JSON.stringify(answer.kind === "rows" ? answer.rows : answer);
      },
      runs: () => 0,
    };
  },
};

function reading(index: GraphIndex): Reader {
  return {
    applyTx: (change) => index.applyTx(change),
    answer: ({ edn, inputs }) => JSON.stringify(index.answerDatalog({ edn, inputs }).rows),
    runs: () => index.runs,
  };
}

/** Few enough that edits and walks meet. The outline starts with three, so a walk may name a node made later. */
const OUTLINE = [TRASH, "a", "b", "c", "d", "e", "f", "g"];

/** One thing done to an outline: a row filed, linked, let go, deleted with its parents still naming it or not, typed into, pointed elsewhere. */
const editArb = fc.record({
  kind: pick(["file", "file", "file", "link", "let go", "delete", "erase", "type", "point"]),
  id: pick(OUTLINE),
  at: pick(OUTLINE),
});
type Edit = typeof editArb extends fc.Arbitrary<infer E> ? E : never;

/** `nodes` after `edit`; what is filed or pointed at is made where it is not there. */
function edited(nodes: readonly KbNode[], { kind, id, at }: Edit): KbNode[] {
  const all = new Map(nodes.map((n) => [n.id, n]));
  const make = (made: string): KbNode => all.get(made) ?? node(made);
  const letGo = (): void => {
    for (const n of all.values())
      if (n.children.includes(id))
        all.set(n.id, { ...n, children: n.children.filter((child) => child !== id) });
  };
  if (["file", "let go", "erase"].includes(kind)) letGo();
  if (kind === "delete" || kind === "erase") all.delete(id);
  if ((kind === "file" || kind === "link") && id !== at) {
    all.set(id, make(id));
    const parent = make(at);
    all.set(at, { ...parent, children: [...new Set([id, ...parent.children])] });
  }
  if (kind === "type") all.set(id, { ...make(id), text: `see [[${at}]]` });
  if (kind === "point") {
    const props = { ...tagged(at), up: [{ t: "ref" as const, v: at }] };
    all.set(id, { ...make(id), props });
  }
  return [...all.values()];
}

/** A walk that binds `?n`, down or up, from a node a clause names or from any. */
const walkArb = fc
  .record({
    start: pick([...OUTLINE, null]),
    edge: pick([":node/child", ":node/child", ":node/_child", ":f/up", ":node/mentions"]),
    hops: pick(["", "", " 1", " 2", " 3"]),
    down: fc.boolean(),
  })
  .map(({ start, edge, hops, down }) => {
    const [from, to] = down ? ["?s", "?n"] : ["?n", "?s"];
    return `${start === null ? "" : `[?s :node/id "${start}"] `}(reach ${from} ${edge} ${to}${hops})`;
  });

/** A walk where a query may hold one: found, to a named node, left out, in one branch of two, before another, and in a rule. */
const walkedArb: fc.Arbitrary<Asked> = fc
  .tuple(walkArb, walkArb, pick(OUTLINE), fc.nat(9))
  .map(([walk, other, tag, shape]) => {
    const inTag = `[?n :f/sys.f.type ?tag] [?tag :node/id "${tag}"]`;
    const where = [
      `${walk} [?n :node/id ?id]`,
      `${walk} [?n :node/text ?id]`,
      `${walk} [?n :node/id "${tag}"] [?n :node/id ?id]`,
      `${inTag} (not-join [?n] ${walk}) [?n :node/id ?id]`,
      `[?n :node/id ?id] (not ${walk})`,
      `(or-join [?n] (and ${walk}) (and ${other})) [?n :node/id ?id]`,
      `${walk} (not-join [?n] ${other}) [?n :node/id ?id]`,
      `${walk} (reach ?n :f/up ?m) [?m :node/id ?id]`,
      `[?n :node/id ?id] (not-join [?n] [?n :node/child ?k] (not-join [?k] ${walk.replaceAll("?n", "?k")}))`,
    ][shape];
    if (where !== undefined) return { edn: `[:find ?id :where ${where}]`, inputs: [] };
    return { edn: "[:find ?n :in $ % :where (led ?n)]", inputs: [`[[(led ?n) ${walk}]]`] };
  });

describe("an answer that walked", () => {
  test.each(Object.keys(READERS))(
    "is the answer a fresh run gives, after any edits, from an index %s",
    async (name) => {
      const seen = { asked: 0, runs: 0 };
      await fc.assert(
        fc.asyncProperty(
          fc.array(editArb, { maxLength: 12 }),
          fc.array(walkedArb, { minLength: 1, maxLength: 6 }),
          fc.array(fc.array(editArb, { minLength: 1, maxLength: 3 }), {
            minLength: 1,
            maxLength: 8,
          }),
          async (before, asked, changes) => {
            let nodes = before.reduce<KbNode[]>(edited, [node("a"), node("b"), node(TRASH)]);
            const reader = READERS[name]?.(nodes, asked);
            if (reader === undefined) throw new Error(`no reader ${name}`);
            for (const each of asked) await reader.answer(each);
            for (const edits of changes) {
              const change = diffTx(nodes, edits.reduce(edited, nodes));
              nodes = [...applyTx(nodes, change).values()];
              reader.applyTx(change);
              const fresh = reading(new GraphIndex(opened(nodes), plainOptions));
              const start = reader.runs();
              for (const each of asked)
                expect({ ...each, rows: await reader.answer(each) }).toEqual({
                  ...each,
                  rows: await fresh.answer(each),
                });
              seen.asked += asked.length;
              seen.runs += reader.runs() - start;
            }
          },
        ),
        { numRuns: 200 },
      );
      // The law says nothing of an index that runs every query every time.
      expect(seen.runs).toBeLessThan(seen.asked * 0.75);
    },
    60_000,
  );
});
