/**
 * A query as a person is shown its rows (DESIGN.md → Removal → Out of
 * sight): what is in Trash is in no row, no count and no sum, and nothing
 * else moves; and as a program is given them, with which of the nodes they
 * name are there. The laws run over every query kb ships or this repository
 * holds, on this repository's own nodes with some of them in Trash. Red
 * case: ask it as a program does, and what is in Trash comes back.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { DatalogError } from "@kb/datalog";
import { SYSTEM_IDS, trashedIn, type KbNode } from "@kb/model";
import { derivedWith, GraphIndex, trashedAmong, type AskedQuery } from "@kb/query";
import { ednCorpus } from "./edn-corpus.ts";

const AT = "2026-12-27T00:00:00.000Z";
const ref = (v: string) => ({ t: "ref", v }) as const;
const node = (id: string, over: Partial<KbNode> = {}): KbNode => ({
  id,
  text: id,
  children: [],
  props: {},
  createdAt: AT,
  updatedAt: AT,
  ...over,
});
const indexOf = (nodes: readonly KbNode[]) =>
  new GraphIndex([...nodes], {
    derived: derivedWith({}),
    clock: () => ({ nowMs: Date.parse(AT), timeZone: "UTC" }),
  });

/** `nodes` with the nodes `roots` put under `sys.trash`, out of where they were. */
function withTrashed(nodes: readonly KbNode[], roots: ReadonlySet<string>): KbNode[] {
  const kept = nodes
    .filter((each) => each.id !== SYSTEM_IDS.trash)
    .map((each) => ({ ...each, children: each.children.filter((id) => !roots.has(id)) }));
  return [...kept, node(SYSTEM_IDS.trash, { text: "Trash", children: [...roots] })];
}

const repository = readFileSync(join(import.meta.dir, "../../../../.kb/nodes.jsonl"), "utf8")
  .split("\n")
  .filter((line) => line !== "")
  .map((line) => JSON.parse(line) as KbNode);

/** Each query of the corpus once, a suite's own among them, less those that take inputs and those about Trash. */
const corpus = [
  ...new Set(ednCorpus().flatMap(({ edn, ir }) => (ir.in === undefined ? [edn] : []))),
].filter((edn) => !/sys\.(f\.)?trash/.test(edn));

/** What `index` answers to `asked`, or how it refuses it: a suite holds queries that are wrong on purpose. */
function answer(index: GraphIndex, asked: AskedQuery): readonly unknown[][] | string {
  try {
    return index.answerDatalog(asked).rows;
  } catch (error) {
    if (error instanceof DatalogError) return error.message;
    throw error;
  }
}

describe("a query shown", () => {
  const live = indexOf(withTrashed(repository, new Set()));
  // One in three of the nodes with something under them, and so what is under those too.
  const roots = repository.filter(
    (each) => each.children.length > 0 && !each.id.startsWith("sys."),
  );
  const nodes = withTrashed(
    repository,
    new Set(roots.flatMap((each, i) => (i % 3 === 0 ? [each.id] : []))),
  );
  const some = indexOf(nodes);
  const trashed = trashedIn(new Map(nodes.map((each) => [each.id, each])));

  test("answers what it did, in the same order, while nothing is in Trash", () => {
    expect(corpus.length).toBeGreaterThan(100);
    for (const edn of corpus)
      expect({ edn, rows: answer(live, { edn, shown: true }) }).toEqual({
        edn,
        rows: answer(live, { edn }),
      });
  });

  test("answers, of a list of nodes, those not in Trash, in the order they stood in", () => {
    expect(trashed.size).toBeGreaterThan(100);
    const lists = corpus.filter((edn) => /^\s*\[:find \?id\s+:where/.test(edn));
    expect(lists.length).toBeGreaterThan(20);
    let left = 0;
    for (const edn of lists) {
      const rows = answer(some, { edn });
      if (typeof rows === "string") continue;
      const shown = rows.filter(([id]) => !trashed.has(String(id)));
      left += rows.length - shown.length;
      expect({ edn, rows: some.showDatalog(edn) }).toEqual({ edn, rows: shown });
    }
    expect(left).toBeGreaterThan(100);
  });
});

/** What is directly under `?t`, which `top` says out of what the query takes, `how`. */
const under = (top: string, how: string) =>
  `[:find [?id ...] :in $ ${how} :where ${top} [?t :node/child ?n] [?n :node/id ?id]]`;

describe("what is in Trash, of a small graph", () => {
  const STATUS = "f.status";
  const nodes = withTrashed(
    [
      node("t.task", { props: { [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)] } }),
      node("t.old", { props: { [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.tag)] } }),
      node("s.doing"),
      node("s.new"),
      node("s.old"),
      node("a", { props: { [SYSTEM_IDS.typeField]: [ref("t.task")], [STATUS]: [ref("s.doing")] } }),
      node("b", { props: { [SYSTEM_IDS.typeField]: [ref("t.task")], [STATUS]: [ref("s.old")] } }),
      node("c", {
        children: ["c1"],
        props: {
          [SYSTEM_IDS.typeField]: [ref("t.task")],
          [STATUS]: [ref("s.doing")],
          [SYSTEM_IDS.trashAtField]: [{ t: "str", v: "2026-12-27" }],
        },
      }),
      node("c1", {
        text: "of [[s.doing]]",
        props: { [SYSTEM_IDS.typeField]: [ref("t.task")], [STATUS]: [ref("s.new")] },
      }),
      node("d", { props: { [SYSTEM_IDS.typeField]: [ref("t.old")], est: [{ t: "num", v: 3 }] } }),
      node("e", { props: { est: [{ t: "num", v: 40 }] } }),
    ],
    new Set(["c", "t.old", "s.old", "e"]),
  );
  const index = indexOf(nodes);
  const rows = (edn: string, ...inputs: readonly unknown[]) => index.showDatalog(edn, ...inputs);

  test("is in no row and no count, its children among them", () => {
    const task = '[?n :f/sys.f.type ?t] [?t :node/id "t.task"]';
    expect(rows(`[:find ?id :where ${task} [?n :node/id ?id]]`)).toEqual([["a"], ["b"]]);
    expect(rows(`[:find (count ?n) :where ${task}]`)).toEqual([[2]]);
    expect(rows("[:find (sum ?est) . :with ?n :where [?n :f/est ?est]]")).toEqual([[3]]);
    expect(rows("{:find [?id] :where [[?n :f/est _] [?n :node/id ?id]]}")).toEqual([["d"]]);
  });

  test("still types what carries it and still names what holds it", () => {
    expect(
      rows('[:find ?id :where [?n :f/sys.f.type ?t] [?t :node/id "t.old"] [?n :node/id ?id]]'),
    ).toEqual([["d"]]);
    expect(
      rows(
        "[:find ?id ?status :where [?n :f/f.status ?s] [?s :node/text ?status] [?n :node/id ?id]]",
      ),
    ).toEqual([
      ["a", "s.doing"],
      ["b", "s.old"],
    ]);
    const counted = [
      ["s.doing", 1],
      ["s.old", 1],
    ];
    const by = (attr: string) =>
      rows(`[:find ?status (count ?n) :where [?n :f/f.status ?s] [?s ${attr} ?status]]`);
    expect(by(":node/text")).toEqual(counted);
    expect(by(":node/id")).toEqual(counted);
    expect(rows("[:find ?s (count ?n) :where [?n :f/f.status ?s]]")).toEqual(counted);
  });

  test("decides nothing by pointing at what is not", () => {
    expect(rows("[:find ?id :where [_ :f/f.status ?s] [?s :node/id ?id]]")).toEqual([["s.doing"]]);
    const statuses = '[?s :node/id ?id] [(clojure.string/starts-with? ?id "s.")]';
    expect(rows(`[:find ?id :where ${statuses} (not [_ :f/f.status ?s])]`)).toEqual([["s.new"]]);
    expect(
      rows('[:find (pull ?s [:f/_f.status :node/_mentions]) :where [?s :node/id "s.doing"]]'),
    ).toEqual([[{ ":f/_f.status": ["a"], ":node/_mentions": ["a"] }]]);
  });

  test("is left out where an or-join binds the id of the row", () => {
    expect(
      rows(
        '[:find ?id :where (or-join [?id] (and [?n :f/f.status ?s] [?s :node/id "s.doing"] [?n :node/id ?id]) (and [?n :f/est _] [?n :node/id ?id]))]',
      ),
    ).toEqual([["a"], ["d"]]);
  });

  test("answers a query about it", () => {
    const inTrash =
      '[:find ?id :where [?t :node/id "sys.trash"] [?t :node/child ?n] [?n :node/id ?id]]';
    expect(rows(inTrash).flat().map(String).toSorted()).toEqual(["c", "e", "s.old", "t.old"]);
    expect(rows("[:find ?id ?at :where [?n :f/sys.f.trash.at ?at] [?n :node/id ?id]]")).toEqual([
      ["c", "2026-12-27"],
    ]);
    // Whether the query names it, or what it is asked with does.
    const there = [["c"], ["e"], ["s.old"], ["t.old"]];
    expect(rows(under("[?t :node/id ?place]", "?place"), "sys.trash")).toEqual(there);
    expect(rows(under("[?t :node/id ?place]", "[?place ...]"), ["a", "sys.trash"])).toEqual(there);
    expect(rows(under("[(some? ?t)]", "?t"), [":node/id", "sys.trash"])).toEqual(there);
    const rules = '[[(place ?t) [?t :node/id "sys.trash"]]]';
    expect(rows(under("(place ?t)", "%"), rules)).toEqual(there);
    expect(rows(under("[?t :node/id ?place]", "?place"), "c")).toEqual([]);
  });

  test("is named among the rows a program is given: by an id in a column, a list or a pull", () => {
    const named = (edn: string) => trashedAmong(index, index.runDatalog(edn)).toSorted();
    const task = '[?n :f/sys.f.type ?t] [?t :node/id "t.task"]';
    const inTrash = ["c", "c1"];
    expect(
      named(`[:find ?id ?text :where ${task} [?n :node/id ?id] [?n :node/text ?text]]`),
    ).toEqual(inTrash);
    expect(named(`[:find [?id ...] :where ${task} [?n :node/id ?id]]`)).toEqual(inTrash);
    expect(named(`[:find ?n :where ${task}]`)).toEqual(inTrash);
    expect(
      named('[:find (pull ?n [:node/id {:node/children [:node/id]}]) :where [?n :node/id "c"]]'),
    ).toEqual(inTrash);
    // Two rows of one node name it once.
    expect(
      trashedAmong(index, [
        ["c", 1],
        ["c", 2],
        ["a", 1],
      ]),
    ).toEqual(["c"]);
    // Rows of no node's id name none, and neither do those of what is not there.
    expect(named(`[:find (count ?n) :where ${task}]`)).toEqual([]);
    expect(named('[:find ?text :where [?n :node/id "c1"] [?n :node/text ?text]]')).toEqual([]);
    expect(named('[:find ?id :where [?n :node/id "a"] [?n :node/id ?id]]')).toEqual([]);
  });

  test("does not take a number for the node that has its place in the index", () => {
    const numbered = indexOf(
      withTrashed(
        [
          node("x"),
          ...Array.from({ length: 9 }, (_, v) =>
            node(`n${v}`, { props: { est: [{ t: "num", v }] } }),
          ),
        ],
        new Set(["x"]),
      ),
    );
    const est = "[:find ?est :where [?n :f/est ?est]]";
    expect(numbered.showDatalog(est)).toEqual(numbered.runDatalog(est));
  });
});

test("text that is no query, or no datalog kb reads, is refused as it is from a program", () => {
  const index = indexOf([node("a")]);
  for (const edn of ["", "todo", "[:find ?n", '{:field sys.f.type :eq "todo"}']) {
    const refused = answer(index, { edn });
    expect(refused).toBeString();
    expect(answer(index, { edn, shown: true })).toBe(refused);
  }
});
