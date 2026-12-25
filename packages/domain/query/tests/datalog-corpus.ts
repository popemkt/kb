/**
 * What a query answers over `FIXTURE` (`datalog-fixture.ts`), one case a
 * quirk of the dialect. The answers were recorded from DataScript 1.8.1, the
 * engine kb ran on until its own; where kb's differs on purpose, `datascript`
 * says why.
 */
export interface DatalogCase {
  readonly query: string;
  readonly inputs?: readonly unknown[];
  /** The rows, in the engine's order; null where the query is refused. */
  readonly rows: readonly (readonly unknown[])[] | null;
  /** What a refusal says, in part, where it has to help. */
  readonly says?: string | RegExp;
  /** Why DataScript answered otherwise. */
  readonly datascript?: string;
}

export const DATALOG_CASES: Readonly<Record<string, readonly DatalogCase[]>> = {
  find: [
    {
      query: "[:find ?id :where [?n :node/id ?id]]",
      rows: [
        ["a"],
        ["a1"],
        ["a2"],
        ["a21"],
        ["a3"],
        ["b"],
        ["c"],
        ["d"],
        ["e"],
        ["k1"],
        ["k10"],
        ["k11"],
        ["k12"],
        ["k2"],
        ["k3"],
        ["k4"],
        ["k5"],
        ["k6"],
        ["k7"],
        ["k8"],
        ["k9"],
        ["n1"],
        ["opts"],
        ["p0"],
        ["p1"],
        ["p2"],
        ["q0"],
        ["q1"],
        ["q2"],
        ["q3"],
        ["s.doing"],
        ["s.done"],
        ["t.item"],
        ["t.task"],
        ["w1"],
        ["w2"],
        ['x"q'],
        ["x1"],
      ],
    },
    { query: "[:find ?n :where [?n :f/est _]]", rows: [["a"], ["b"], ["c"], ["d"], ["e"]] },
    { query: "[:find ?v :where [?n :f/dup ?v]]", rows: [["x"]] },
    {
      query: "[:find ?n ?v :where [?n :f/count ?v]]",
      rows: [
        ["n1", 1],
        ["n1", 2],
        ["n1", 3],
      ],
    },
    {
      query: "[:find ?n ?v :where [?n :f/mix ?v]]",
      rows: [
        ["c", true],
        ["c", 3],
        ["c", "x"],
        ["c", "a"],
        ["d", ""],
        ["d", "3"],
        ["d", "a"],
      ],
    },
    {
      query: "[:find ?n ?v :where [?n :f/status ?v]]",
      rows: [
        ["a", "s.doing"],
        ["b", "s.doing"],
        ["b", "s.done"],
        ["c", "s.gone"],
        ["c", "s.done"],
        ["d", "Doing"],
      ],
    },
    {
      query: "[:find ?n ?v :where [?n :f/flag ?v]]",
      rows: [
        ["a", true],
        ["b", false],
      ],
    },
    {
      query: "[:find ?id ?id :where [?n :f/est _] [?n :node/id ?id]]",
      rows: [
        ["a", "a"],
        ["b", "b"],
        ["c", "c"],
        ["d", "d"],
        ["e", "e"],
      ],
    },
    { query: '[:find ?id :where [?n :node/text "nope"] [?n :node/id ?id]]', rows: [] },
    { query: "[:find ?id :where [?n :no/such ?id]]", rows: [] },
    { query: "[:find ?v :where [?n :f/constructor ?v]]", rows: [] },
    { query: "[:find ?v :where [?n :f/toString ?v]]", rows: [] },
    { query: "[:find ?v :where [?n :f/__proto__ ?v]]", rows: [] },
    { query: "[:find ?z :where [?n :node/id ?id]]", rows: null },
    { query: "[:find (count ?z) :where [?n :node/id ?id]]", rows: null },
  ],
  edges: [
    {
      query: "[:find ?n ?v :where [?n :node/child ?v]]",
      rows: [
        ["a", "a1"],
        ["a", "a2"],
        ["a", "a3"],
        ["a2", "a21"],
        ["opts", "k1"],
        ["opts", "k10"],
        ["opts", "k11"],
        ["opts", "k12"],
        ["opts", "k2"],
        ["opts", "k3"],
        ["opts", "k4"],
        ["opts", "k5"],
        ["opts", "k6"],
        ["opts", "k7"],
        ["opts", "k8"],
        ["opts", "k9"],
        ["w1", "a1"],
        ["w2", "a21"],
      ],
    },
    {
      query: "[:find ?n ?v :where [?n :node/child-order ?v]]",
      rows: [
        ["a", 0],
        ["a", 2],
        ["a", 3],
        ["a2", 0],
        ["opts", 0],
        ["opts", 1],
        ["opts", 2],
        ["opts", 3],
        ["opts", 4],
        ["opts", 5],
        ["opts", 6],
        ["opts", 7],
        ["opts", 8],
        ["opts", 9],
        ["opts", 10],
        ["opts", 11],
        ["w1", 0],
        ["w1", 1],
        ["w2", 0],
      ],
    },
    {
      query: '[:find ?c :where [?p :node/id "a"] [?p :node/child ?c] [?p :node/child-order ?o]]',
      rows: [["a2"], ["a1"], ["a3"]],
    },
    {
      query: '[:find ?c ?o :where [?p :node/id "a"] [?p :node/child ?c] [?p :node/child-order ?o]]',
      rows: [["a2"], ["a1"], ["a3"]],
    },
    {
      query:
        '[:find ?c ?x :where [?p :node/id "a"] [?p :node/child ?c] [?p :node/child ?x] [?p :node/child-order ?o] [(not= ?c ?x)]]',
      rows: [
        ["a2", "a1"],
        ["a2", "a3"],
        ["a1", "a2"],
        ["a1", "a3"],
        ["a3", "a2"],
        ["a3", "a1"],
      ],
    },
    {
      query:
        '[:find ?c ?o ?q :where [?p :node/id "a2"] [?p :node/child ?c] [?p :node/child-order ?o] [?p :node/child-order ?q]]',
      rows: [["a21", 0, 0]],
    },
    {
      query: '[:find ?c :where [?p :node/id "w1"] [?p :node/child ?c] [?p :node/child-order ?o]]',
      rows: [["a1"]],
    },
    {
      query: '[:find ?c :where [?p :node/id "opts"] [?p :node/child ?c] [?p :node/child-order ?o]]',
      rows: [
        ["k7"],
        ["k1"],
        ["k9"],
        ["k3"],
        ["k11"],
        ["k5"],
        ["k2"],
        ["k12"],
        ["k4"],
        ["k10"],
        ["k6"],
        ["k8"],
      ],
    },
    {
      query:
        '[:find ?id :where [?p :node/id "q3"] [?p :node/child ?c] [?p :node/child-order ?o] [?c :node/id ?id]]',
      rows: [],
    },
    {
      query: "[:find ?n ?t :where [?n :node/is ?t]]",
      rows: [
        ["a", "t.item"],
        ["a", "t.task"],
        ["b", "t.item"],
        ["b", "t.task"],
        ["c", "t.item"],
      ],
    },
    {
      query: "[:find ?n ?t :where [?n :node/mentions ?t]]",
      rows: [
        ["a", "s.doing"],
        ["a", "t.task"],
        ["b", "s.doing"],
        ["b", "s.done"],
        ["b", "t.task"],
        ["c", "a"],
        ["c", "s.done"],
        ["c", "t.item"],
        ["e", "a"],
        ["e", "b"],
        ["p0", "p1"],
        ["p1", "p2"],
        ["p2", "p0"],
        ["p2", "p2"],
        ["q0", "q1"],
        ["q1", "q2"],
        ["q2", "q3"],
        ["t.task", "t.item"],
      ],
    },
    {
      query: "[:find ?n :where [?n :node/child-order 0]]",
      rows: [["a"], ["a2"], ["opts"], ["w1"], ["w2"]],
    },
    {
      query: "[:find ?n :where [?n :node/is 6]]",
      rows: [],
      datascript: "an entity id is DataScript's own number and must never be seen or matched",
    },
    { query: "[:find ?n :where [?n :node/mentions true]]", rows: [] },
    {
      query: '[:find ?n :where [?n :node/child "a1"]]',
      rows: [],
      datascript:
        "a string bound into an entity slot: DataScript throws only when the relation holding it has exactly one tuple, so the same query answers over other data; a value that is no node joins nothing (here a literal, so always)",
    },
    {
      query: '[:find ?n :where [?n :node/is "t.task"]]',
      rows: [],
      datascript:
        "a string bound into an entity slot: DataScript throws only when the relation holding it has exactly one tuple, so the same query answers over other data; a value that is no node joins nothing (here a literal, so always)",
    },
  ],
  "children-vector": [
    {
      query: '[:find ?v :where [?n :node/id "a"] [?n :node/children ?v]]',
      rows: [[["a2", "a1", "a3"]]],
    },
    {
      query: "[:find ?v :where [?n :node/children ?v]]",
      rows: [
        [["a21"]],
        [["a1", "a1"]],
        [["a2", "a1", "a3"]],
        [["k7", "k1", "k9", "k3", "k11", "k5", "k2", "k12", "k4", "k10", "k6", "k8"]],
      ],
      datascript: "two equal lists are two rows in DataScript, which compares them as JS objects",
    },
    {
      query:
        "[:find ?a ?b :where [?p :node/children ?v] [?q :node/children ?v] [?p :node/id ?a] [?q :node/id ?b]]",
      rows: [
        ["a", "a"],
        ["a2", "a2"],
        ["a2", "w2"],
        ["opts", "opts"],
        ["w1", "w1"],
        ["w2", "a2"],
        ["w2", "w2"],
      ],
      datascript: "equal lists join",
    },
    {
      query: '[:find ?id :where [?p :node/id "a"] [?p :node/children ?v] [?v :node/id ?id]]',
      rows: [],
      datascript:
        "a string bound into an entity slot: DataScript throws only when the relation holding it has exactly one tuple, so the same query answers over other data; a value that is no node joins nothing",
    },
    {
      query: "[:find ?id :where [?p :node/children ?v] [?v :node/id ?id]]",
      rows: [],
      datascript:
        "a list in an entity slot is read as a lookup ref, so it throws over many tuples too",
    },
    { query: "[:find ?n :where [?n :node/children 5]]", rows: [] },
  ],
  literals: [
    { query: "[:find ?n :where [?n :f/est 3]]", rows: [["a"], ["e"]] },
    { query: "[:find ?n :where [?n :f/est 3.0]]", rows: [["a"], ["e"]] },
    { query: "[:find ?n :where [?n :f/est -2.5]]", rows: [["c"]] },
    { query: "[:find ?n :where [?n :f/est 0]]", rows: [["d"]] },
    { query: "[:find ?n :where [?n :f/est -0]]", rows: [["d"]] },
    { query: "[:find ?n :where [?n :f/flag true]]", rows: [["a"]] },
    { query: "[:find ?n :where [?n :f/flag false]]", rows: [["b"]] },
    { query: '[:find ?n :where [?n :f/mix "3"]]', rows: [["d"]] },
    { query: "[:find ?n :where [?n :f/mix 3]]", rows: [["c"]] },
    { query: '[:find ?n :where [?n :f/mix ""]]', rows: [["d"]] },
    { query: "[:find ?n :where [?n :f/mix true]]", rows: [["c"]] },
    { query: '[:find ?n :where [?n :f/status "s.gone"]]', rows: [["c"]] },
    { query: '[:find ?n :where [?n :f/status "s.doing"]]', rows: [] },
    { query: '[:find ?n :where [?n :node/created-at "2026-10-18T09:00:00.000Z"]]', rows: [["b"]] },
    { query: '[:find ?n :where [?n :node/text "say \\"hi\\"\\\\\\nbye"]]', rows: [['x"q']] },
    { query: '[:find ?n :where [?n ":node/id" "a"]]', rows: [["a"]] },
  ],
  joins: [
    {
      query: "[:find ?a ?b :where [?a :f/est ?v] [?b :f/est ?v]]",
      rows: [
        ["a", "a"],
        ["a", "e"],
        ["b", "b"],
        ["c", "c"],
        ["d", "d"],
        ["e", "a"],
        ["e", "e"],
      ],
    },
    {
      query: "[:find ?n ?m :where [?n :node/text ?v] [?m :node/id ?v]]",
      rows: [
        ["n1", "n1"],
        ["p0", "p0"],
        ["p1", "p1"],
        ["p2", "p2"],
        ["q0", "q0"],
        ["q1", "q1"],
        ["q2", "q2"],
        ["q3", "q3"],
      ],
    },
    {
      query: "[:find ?id :where [?n :f/status ?v] [?v :node/id ?id]]",
      rows: [["s.doing"], ["s.done"]],
    },
    { query: '[:find ?n :where [?v :node/id "s.doing"] [?n :f/status ?v]]', rows: [["a"], ["b"]] },
    { query: '[:find ?n :where [?n :f/status ?v] [?v :node/id "s.doing"]]', rows: [["a"], ["b"]] },
    {
      query: "[:find ?n ?m :where [?n :f/est 3] [?m :f/due _]]",
      rows: [
        ["a", "a"],
        ["a", "b"],
        ["e", "a"],
        ["e", "b"],
      ],
    },
    { query: "[:find ?n :where [?n :f/count ?v] [?v :node/id ?x]]", rows: [] },
  ],
  "non-node-in-entity-slot": [
    { query: "[:find ?n :where [?n :f/status ?v] [?v :node/id ?x]]", rows: [["a"], ["b"], ["c"]] },
    {
      query: '[:find ?n :where [?n :node/id "d"] [?n :f/status ?v] [?v :node/id ?x]]',
      rows: [],
      datascript:
        "a string bound into an entity slot: DataScript throws only when the relation holding it has exactly one tuple, so the same query answers over other data; a value that is no node joins nothing",
    },
    {
      query: '[:find ?n :where [?n :node/id "a"] [?n :node/text ?v] [?v :node/id ?x]]',
      rows: [],
      datascript:
        "a string bound into an entity slot: DataScript throws only when the relation holding it has exactly one tuple, so the same query answers over other data; a value that is no node joins nothing",
    },
    { query: '[:find ?n :where [?n :node/id "a"] [?n :f/est ?v] [?v :node/id ?x]]', rows: [] },
    { query: '[:find ?n :where [?n :node/id "a"] [?n :f/flag ?v] [?v :node/id ?x]]', rows: [] },
    { query: '[:find ?n :where [?n :node/id "zz"] [?n :node/text ?v] [?v :node/id ?x]]', rows: [] },
    {
      query: '[:find ?id ?v :where [?n :node/id "c"] [?n :f/mix ?v] [?v :node/id ?id]]',
      rows: [["a", "a"]],
    },
    {
      query: "[:find ?t :in $ ?n :where [?n :node/text ?t]]",
      inputs: ["a"],
      rows: [],
      datascript:
        "a string bound into an entity slot: DataScript throws only when the relation holding it has exactly one tuple, so the same query answers over other data; a value that is no node joins nothing",
    },
    {
      query:
        '[:find ?id :where [?n :node/id ?id] (not-join [?n] (or-join [?n] (and [?n :f/status ?v1] [?v1 :node/id "s.doing"]) [?n :f/status "Doing"])) [?n :f/status ?v2] [?v2 :node/id "s.done"]]',
      rows: [["c"]],
    },
  ],
  "same-variable-twice": [
    {
      query: "[:find ?n :where [?n :f/parent ?n]]",
      rows: [["p2"]],
      datascript: "DataScript does not test a variable against itself inside one pattern",
    },
    {
      query: "[:find ?n :where [?n :node/mentions ?n]]",
      rows: [["p2"]],
      datascript: "DataScript does not test a variable against itself inside one pattern",
    },
    { query: '[:find ?n :where [?n :node/id "p2"] [?n :f/parent ?n]]', rows: [["p2"]] },
    {
      query: "[:find ?id :where [?n :node/text ?id] [?n :node/id ?id]]",
      rows: [["n1"], ["p0"], ["p1"], ["p2"], ["q0"], ["q1"], ["q2"], ["q3"]],
    },
    { query: "[:find ?n :where (reach ?n :f/parent ?n)]", rows: [["p0"], ["p1"], ["p2"]] },
    {
      query: "[:find ?n :where (reach ?n :f/up ?n)]",
      rows: [],
      datascript: "DataScript does not test a variable against itself inside one pattern",
    },
  ],
  comparisons: [
    { query: '[:find ?v :where [?n :node/id "a"] [(= 1 1.0) ?v]]', rows: [[true]] },
    { query: '[:find ?v :where [?n :node/id "a"] [(= 0 -0) ?v]]', rows: [[true]] },
    { query: '[:find ?v :where [?n :node/id "a"] [(= 1 true) ?v]]', rows: [[false]] },
    { query: '[:find ?v :where [?n :node/id "a"] [(= 3 "3") ?v]]', rows: [[false]] },
    { query: '[:find ?v :where [?n :node/id "a"] [(= "a") ?v]]', rows: [[true]] },
    { query: '[:find ?v :where [?n :node/id "a"] [(= "a" "a" "a") ?v]]', rows: [[true]] },
    { query: '[:find ?v :where [?n :node/id "a"] [(= "a" "a" "b") ?v]]', rows: [[false]] },
    { query: '[:find ?v :where [?n :node/id "a"] [(not= "a" "a" "b") ?v]]', rows: [[true]] },
    { query: '[:find ?v :where [?n :node/id "a"] [(< 1 2 3) ?v]]', rows: [[true]] },
    { query: '[:find ?v :where [?n :node/id "a"] [(< 1 3 2) ?v]]', rows: [[false]] },
    { query: '[:find ?v :where [?n :node/id "a"] [(< 1) ?v]]', rows: [[true]] },
    { query: '[:find ?v :where [?n :node/id "a"] [(<= 2 2) ?v]]', rows: [[true]] },
    { query: '[:find ?v :where [?n :node/id "a"] [(< "B" "a") ?v]]', rows: [[true]] },
    { query: '[:find ?v :where [?n :node/id "a"] [(< "é" "z") ?v]]', rows: [[false]] },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(< "2026-10-21" "2026-11-04") ?v]]',
      rows: [[true]],
    },
    { query: '[:find ?v :where [?n :node/id "a"] [(< false true) ?v]]', rows: [[true]] },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(< 1 "a") ?v]]',
      rows: [[false]],
      datascript: "values of two kinds have no order",
    },
    { query: '[:find ?v :where [?n :node/id "a"] [(> 1 "a") ?v]]', rows: [[false]] },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(< true 1) ?v]]',
      rows: [[false]],
      datascript: "values of two kinds have no order",
    },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(< true "a") ?v]]',
      rows: [[false]],
      datascript: "values of two kinds have no order",
    },
    {
      query: "[:find ?v :where [?n :f/mix ?v] [(> ?v 1)]]",
      rows: [[3]],
      datascript: "values of two kinds have no order",
    },
    {
      query: "[:find ?v :where [?n :f/mix ?v] [(< ?v 1)]]",
      rows: [],
      datascript: "values of two kinds have no order",
    },
    { query: '[:find ?v :where [?n :f/mix ?v] [(= ?v "3")]]', rows: [["3"]] },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(<) ?v]]',
      rows: null,
      datascript: "no argument to compare",
    },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(=) ?v]]',
      rows: null,
      datascript: "no argument to compare",
    },
    { query: "[:find ?n :where [?n :f/est ?v] [(> ?v 3)]]", rows: [["b"]] },
    { query: "[:find ?n :where [?n :f/est ?v] [(>= ?v 3)] [(not= ?v 5)]]", rows: [["a"], ["e"]] },
    { query: '[:find ?n :where [?n :f/due ?v] [(< ?v "2026-11-01")]]', rows: [["a"]] },
  ],
  "comparing-nodes": [
    {
      query: '[:find ?n ?m :where [?n :node/id "a"] [?m :node/id "a"] [(= ?n ?m)]]',
      rows: [["a", "a"]],
    },
    {
      query: "[:find ?n ?m :where [?n :f/est 3] [?m :f/est 3] [(not= ?n ?m)]]",
      rows: [
        ["a", "e"],
        ["e", "a"],
      ],
    },
    { query: "[:find ?n ?m :where [?n :f/est 3] [?m :f/est 3] [(< ?n ?m)]]", rows: [["a", "e"]] },
    {
      query: "[:find ?n ?o :where [?n :f/est 3] [?m :f/est 3] [(compare ?n ?m) ?o]]",
      rows: [
        ["a", -1],
        ["a", 0],
        ["e", 0],
        ["e", 1],
      ],
    },
    { query: '[:find ?n :where [?n :node/id "a"] [(= ?n "a")]]', rows: [] },
    {
      query: '[:find ?n :where [?n :node/id "a"] [(> ?n 0)]]',
      rows: [],
      datascript: "an entity id is DataScript's own number and must never be seen or matched",
    },
    { query: '[:find ?n ?m :where [?n :f/status ?m] [(= ?m "s.gone")]]', rows: [["c", "s.gone"]] },
  ],
  "string-functions": [
    {
      query: '[:find ?v :where [?n :node/id "a"] [(clojure.string/includes? "abc" "b") ?v]]',
      rows: [[true]],
    },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(clojure.string/includes? "abc" "") ?v]]',
      rows: [[true]],
    },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(clojure.string/starts-with? "abc" "ab") ?v]]',
      rows: [[true]],
    },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(clojure.string/ends-with? "abc" "bc") ?v]]',
      rows: [[true]],
    },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(clojure.string/ends-with? "abc" "") ?v]]',
      rows: [[true]],
    },
    { query: '[:find ?v :where [?n :node/id "a"] [(kb/includes? 3 "3") ?v]]', rows: [[false]] },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(kb/includes-ci? "Step" "sTEP") ?v]]',
      rows: [[true]],
    },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(kb/includes-ci? "STRASSE" "straße") ?v]]',
      rows: [[false]],
    },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(clojure.string/includes? "step 3" 3) ?v]]',
      rows: [[false]],
      datascript: "a number is not read as its text",
    },
    {
      query: '[:find ?v :where [?n :node/id "a"] [(clojure.string/includes? 3 "3") ?v]]',
      rows: [[false]],
      datascript:
        "DataScript throws a TypeError in the JS engine's own words; a value that is no text contains nothing, as kb/includes? has it",
    },
    {
      query: '[:find ?n :where [?n :f/mix ?v] [(clojure.string/includes? ?v "x")]]',
      rows: [["c"]],
      datascript: "throws by the data: one number in the field fails the query",
    },
    {
      query: '[:find ?n :where [?n :f/mix ?v] [(clojure.string/starts-with? ?v "x")]]',
      rows: [["c"]],
      datascript: "throws by the data",
    },
    {
      query: '[:find ?n :where [?n :f/mix ?v] [(clojure.string/ends-with? ?v "x")]]',
      rows: [["c"]],
    },
    { query: '[:find ?n :where [?n :f/mix ?v] [(kb/includes? ?v "x")]]', rows: [["c"]] },
    { query: '[:find ?n :where [?n :f/mix ?v] [(kb/includes-ci? ?v "X")]]', rows: [["c"]] },
    {
      query: '[:find ?n :where [?n :node/text ?t] [(kb/includes-ci? ?t "STEP")]]',
      rows: [["a1"], ["a2"], ["a3"], ["x1"]],
    },
  ],
  "function-binding": [
    {
      query: '[:find ?id ?z :where [?n :f/flag _] [?n :node/id ?id] [(= ?id "a") ?z]]',
      rows: [
        ["a", true],
        ["b", false],
      ],
    },
    {
      query: '[:find ?id :where [?n :f/flag _] [?n :node/id ?id] [(= ?id "a") ?z] [(= ?z false)]]',
      rows: [["b"]],
    },
    {
      query: '[:find ?id ?v :where [?n :node/id ?id] [?n :f/flag ?v] [(= ?id "a") ?v]]',
      rows: [
        ["a", true],
        ["b", false],
      ],
    },
    {
      query: "[:find ?id ?v :where [(= 1 1) ?v] [?n :f/flag ?v] [?n :node/id ?id]]",
      rows: [["a", true]],
    },
    { query: '[:find ?d :where [?n :node/id "a"] [(kb/today) ?d]]', rows: [["2026-10-21"]] },
    { query: "[:find ?n :where [?n :f/due ?d] [(kb/today) ?d]]", rows: [["a"]] },
    { query: "[:find ?n :where [?n :f/due ?d] [(kb/date-in-days 14) ?d]]", rows: [["b"]] },
    {
      query:
        "[:find ?n :where [?n :node/created-at ?c] [(kb/instant-days-ago 7) ?from] [(<= ?from ?c)]]",
      rows: [["b"]],
    },
    { query: "[:find ?n :where [?n :f/due ?d] [(kb/today)]]", rows: [["a"], ["b"]] },
    { query: '[:find ?d :where [?n :node/id "a"] [(kb/date-in-days 1.5) ?d]]', rows: null },
    { query: "[:find ?a ?b :where [(vector 1 2 3) [?a ?b]]]", rows: [[1, 2]] },
    {
      query: "[:find ?a ?b :where [(vector 1) [?a ?b]]]",
      rows: null,
      says: "the answer of 'vector': [?a ?b] takes a list of 2, and was given [1]",
    },
    { query: '[:find ?a :where [(get-else $ [:node/id "a1"] :f/est []) [?a ?b]]]', rows: [] },
    {
      query: "[:find ?a :where [(identity 1) [?a ...]]]",
      rows: null,
      says: "the answer of 'identity': [?a ...] takes a list, and was given 1",
    },
    {
      query: "[:find ?id ?a ?b :where [?n :node/id ?id] [?n :f/est ?v] [(range 3 ?v) [?a ?b]]]",
      rows: [["b", 3, 4]],
      datascript:
        "a binding that cannot take an answer apart is an error there, though it is one node's value; here the clause does not hold for it",
    },
  ],
  missing: [
    {
      query: "[:find ?n :where [?n :f/est _] [(missing? $ ?n :f/_rel)]]",
      rows: [["b"], ["c"], ["d"], ["e"]],
    },
    {
      query: "[:find ?n ?v :where [?n :f/est _] [(get-else $ ?n :f/_rel 0) ?v]]",
      rows: [
        ["a", "e"],
        ["b", 0],
        ["c", 0],
        ["d", 0],
        ["e", 0],
      ],
      datascript: "only missing? reads an attribute from its other end there",
    },
    {
      query: '[:find ?p :where [?c :node/id "a21"] [?c :node/_child ?p]]',
      rows: [["a2"], ["w2"]],
      datascript: "a clause names an attribute only as it is stated there",
    },
    {
      query: '[:find ?c :where [?c :node/_child [:node/id "a2"]]]',
      rows: [["a21"]],
      datascript: "a clause names an attribute only as it is stated there",
    },
    {
      query: "[:find ?n :where [?n :f/est _] [(missing? $ ?n :f/due)]]",
      rows: [["c"], ["d"], ["e"]],
    },
    {
      query: "[:find ?n :where [?n :f/est _] [(missing? $ ?n :f/flag)]]",
      rows: [["c"], ["d"], ["e"]],
    },
    {
      query: "[:find ?n ?m :where [?n :f/est _] [(missing? $ ?n :f/flag) ?m]]",
      rows: [
        ["a", false],
        ["b", false],
        ["c", true],
        ["d", true],
        ["e", true],
      ],
    },
    {
      query: "[:find ?n :where [?n :f/est _] [(missing? $ ?n :no/such)]]",
      rows: [["a"], ["b"], ["c"], ["d"], ["e"]],
    },
    {
      query: "[:find ?n :where [?n :f/est _] [(missing? $ ?n :node/children)]]",
      rows: [["b"], ["c"], ["d"], ["e"]],
    },
    {
      query: "[:find ?n :where [?n :f/status ?v] [(missing? $ ?v :node/children)]]",
      rows: [["a"], ["b"], ["c"], ["d"]],
    },
    {
      query: "[:find ?n :where [?n :f/est ?v] [(missing? $ ?v :node/id)]]",
      rows: [["a"], ["b"], ["c"], ["d"], ["e"]],
      datascript:
        "a number DataScript cannot read as an entity throws; no value that is no node holds an attribute",
    },
    {
      query: "[:find ?n :where [?n :f/est _] [(missing? ?n :f/est)]]",
      rows: null,
      datascript:
        "without `$` DataScript reads the arguments one off and answers true for every node",
    },
    { query: "[:find ?n :where [?n :f/est _] [(missing? $ ?n)]]", rows: null },
    {
      query: "[:find ?n ?d :where [?n :f/est _] [(get-else $ ?n :f/due nil) ?d]]",
      rows: null,
      says: "'get-else' is given nil, which is no value: write (get-else $ node attr otherwise)",
    },
    {
      query: "[:find ?n :where [?n :f/est _] [(missing? $ ?n nil)]]",
      rows: null,
      says: "'missing?' is given nil",
    },
    {
      query: "[:find ?n :where [?n :f/est nil]]",
      rows: null,
      says: "nil is no value, so no node holds it, and `_` is any value: [?n :f/est nil]",
      datascript: "nil is any value in a clause there",
    },
    { query: "[:find ?n :where [?n :f/est _] [(missing? $ ?zz :f/est)]]", rows: null },
  ],
  unbound: [
    { query: "[:find ?n :where [?n :node/id ?id] [(> ?x 3)]]", rows: null },
    {
      query: "[:find ?n :where [(> ?e 3)] [?n :f/est ?e]]",
      rows: [["b"]],
      datascript: "clauses are placed by what they need, not by where they are written",
    },
    {
      query: '[:find ?n :where [?n :node/id "zz"] [(> ?x 3)]]',
      rows: null,
      datascript:
        "DataScript skips the clauses after an empty relation, so its refusal depends on the data",
    },
    { query: '[:find ?n :where [?n :node/id "zz"] (nope ?n)]', rows: null },
    { query: '[:find ?n :where [?n :node/id "a"] (nope ?n)]', rows: null },
    {
      query: "[:find ?z :where [?n :f/est _] (not [?n :f/due ?z])]",
      rows: null,
      datascript: "a variable only a `not` names is never bound; DataScript answers null",
    },
    { query: "[:find ?z :where [?n :f/est _] (not-join [?n] [?n :node/text ?z])]", rows: null },
    { query: "[:find ?z :where [?n :f/est _] (or-join [?n] [?n :node/text ?z])]", rows: null },
  ],
  not: [
    { query: "[:find ?n :where [?n :f/est _] (not [?n :f/due _])]", rows: [["c"], ["d"], ["e"]] },
    {
      query: "[:find ?n :where [?n :f/est ?e] (not [(> ?e 3)])]",
      rows: [["a"], ["c"], ["d"], ["e"]],
    },
    {
      query: "[:find ?n :where [?n :f/est ?e] (not [(> ?e 3)] [(< ?e 5)])]",
      rows: [["a"], ["b"], ["c"], ["d"], ["e"]],
    },
    { query: "[:find ?n :where [?n :f/est ?e] (not (not [(> ?e 3)]))]", rows: [["b"]] },
    {
      query: "[:find ?n :where [?n :f/est ?v] (not [?n :f/mix ?v])]",
      rows: [["a"], ["b"], ["c"], ["d"], ["e"]],
    },
    {
      query: "[:find ?n :where [?n :node/id _] (not [?n :f/mix ?v]) [?n :f/est ?v]]",
      rows: [["a"], ["b"], ["e"]],
    },
    {
      query:
        "[:find ?n ?m :where [?n :f/due _] [?m :f/due _] (not [?n :f/status ?s] [?m :f/status ?s])]",
      rows: [],
    },
    { query: '[:find ?id :where (not [?n :node/text "x"]) [?n :node/id ?id]]', rows: null },
    { query: '[:find ?n :where [?n :f/est _] (not [?m :node/text "leaf"])]', rows: null },
    { query: "[:find ?n :where [?n :f/est _] (not [(> ?zz 3)])]", rows: null },
    {
      query: "[:find ?n :where [?n :f/est ?e] (not [?n :f/none _] [(> ?zz 3)])]",
      rows: null,
      datascript: "an unbound variable, hidden by an empty relation",
    },
    { query: "[:find ?n :where [?n :f/est _] (not)]", rows: null },
    {
      query:
        '[:find ?n :where [?n :f/est _] (not-join [?n] [?n :f/status ?v] [?v :node/id "s.done"])]',
      rows: [["a"], ["d"], ["e"]],
    },
    {
      query:
        '[:find ?n :where [?n :f/est _] (not-join [?n] [?v :node/id "s.done"] [?n :f/status ?v])]',
      rows: [["a"], ["d"], ["e"]],
    },
    { query: '[:find ?n :where [?n :f/est _] (not-join [?n] [?m :node/text "leaf"])]', rows: [] },
    {
      query: '[:find ?n :where [?n :f/est _] (not-join [?n] [?m :node/text "nope"])]',
      rows: [["a"], ["b"], ["c"], ["d"], ["e"]],
    },
    { query: '[:find ?n :where [?n :f/est _] (not-join [?m] [?m :node/text "leaf"])]', rows: null },
    {
      query: '[:find ?n :where [?n :f/est _] (not-join [] [?m :node/text "leaf"])]',
      rows: [],
      datascript: "a not-join of nothing asks whether its body holds at all",
    },
    { query: "[:find ?n :where [?n :f/est _] (not-join [?n ?z] [?n :node/text ?z])]", rows: null },
    {
      query: "[:find ?n :where [?n :f/est _] (not-join [?n ?n] [?n :f/due _])]",
      rows: null,
      says: "a join names ?n twice",
    },
    {
      query: "[:find ?n :where [?n :f/est 5] (not [_ :f/est 99])]",
      rows: [["b"]],
      datascript:
        "a rule, an or and a not name a variable there; here one that names none is asked whether it holds",
    },
  ],
  or: [
    {
      query: '[:find ?n :in $ ?v :where (or [?n :f/est ?v] [?n :f/due "2026-10-21"])]',
      inputs: [5],
      rows: [["a"], ["b"]],
    },
    {
      query: '[:find ?n ?e :where [?n :f/est ?e] (or [(> ?e 3)] [?n :f/due "2026-10-21"])]',
      rows: [
        ["a", 3],
        ["b", 5],
      ],
    },
    {
      query: '[:find ?n :where (or [?n :f/est ?v] [?n :f/due "2026-10-21"]) [_ :f/est ?v]]',
      rows: null,
      says: "same set of free vars: ?n, ?v",
    },
    { query: "[:find ?n :where (or [?n :f/est 3] [?n :f/est 5])]", rows: [["a"], ["b"], ["e"]] },
    {
      query: "[:find ?n :where [?n :node/id _] (or [?n :f/est 3] [?n :f/est 5])]",
      rows: [["a"], ["b"], ["e"]],
    },
    {
      query: "[:find ?n ?v :where [?n :node/id _] (or [?n :f/est ?v] [?n :f/due ?v])]",
      rows: [
        ["a", 3],
        ["a", "2026-10-21"],
        ["b", 5],
        ["b", "2026-11-04"],
        ["c", -2.5],
        ["d", 0],
        ["e", 3],
      ],
    },
    { query: "[:find ?n :where [?n :node/id _] (or [?n :f/est ?v] [?n :f/due ?w])]", rows: null },
    { query: "[:find ?n :where [?n :node/id _] (or [?n :f/est _] [?n :f/due ?w])]", rows: null },
    { query: "[:find ?n :where (or [?n :f/none 3] [?n :f/none 5])]", rows: [] },
    {
      query: "[:find ?n :where [?n :f/est ?e] (or [(= ?e 3)] [(= ?e 5)])]",
      rows: [["a"], ["b"], ["e"]],
    },
    {
      query: "[:find ?n ?x :where [?n :f/est ?e] (or [(= ?e 3) ?x] [(= ?e 5) ?x])]",
      rows: [
        ["a", false],
        ["a", true],
        ["b", false],
        ["b", true],
        ["c", false],
        ["d", false],
        ["e", false],
        ["e", true],
      ],
    },
    { query: "[:find ?n :where [?n :node/id _] (or [?n :f/est ?e] [(= ?e 5)])]", rows: null },
    {
      query:
        "[:find ?n :where [?n :node/id _] (or (and [?n :f/est ?e] [(> ?e 4)]) (and [?n :f/est ?e] [?n :f/dup _]))]",
      rows: [["b"], ["e"]],
    },
    { query: "[:find ?n :where [?n :node/id _] (or)]", rows: null },
    {
      query: "[:find ?n :where (or-join [?n] [?n :f/est ?e] [?n :f/due ?w])]",
      rows: [["a"], ["b"], ["c"], ["d"], ["e"]],
    },
    {
      query: "[:find ?n ?v :where (or-join [?n ?v] [?n :f/est ?v] [?n :f/due ?v])]",
      rows: [
        ["a", 3],
        ["a", "2026-10-21"],
        ["b", 5],
        ["b", "2026-11-04"],
        ["c", -2.5],
        ["d", 0],
        ["e", 3],
      ],
    },
    {
      query: "[:find ?n ?v :where [?n :node/id _] (or-join [?n ?v] [?n :f/est ?v] [?n :f/due _])]",
      rows: null,
    },
    {
      query: "[:find ?n :where [?n :f/est ?v] (or-join [?n] [?n :f/due ?v])]",
      rows: [["a"], ["b"]],
    },
    {
      query:
        "[:find ?n :where [?n :node/id _] (or [?n :f/est 3] (not-join [?n] [?n :node/id ?z]))]",
      rows: [["a"], ["e"]],
      datascript: "DataScript counts a nested not-join's own ?z as the branch's variable",
    },
    {
      query: "[:find ?n :where [?n :f/est ?v] (or-join [?n] (and [?n :f/est ?w] [(= ?w ?v)]))]",
      rows: null,
    },
    {
      query: '[:find ?n :where [?n :f/est _] (or-join [?n] [?x :node/text "leaf"])]',
      rows: [["a"], ["b"], ["c"], ["d"], ["e"]],
    },
    {
      query: '[:find ?n ?z :where [?n :f/est _] (or-join [?z] [?z :node/text "leaf"])]',
      rows: [
        ["a", "a21"],
        ["b", "a21"],
        ["c", "a21"],
        ["d", "a21"],
        ["e", "a21"],
      ],
    },
    {
      query: "[:find ?n :where [?n :f/est _] (or-join [?n] (not [?n :f/due _]))]",
      rows: [["c"], ["d"], ["e"]],
    },
    {
      query:
        "[:find ?n :where [?n :f/est _] (or-join [?n] (and [?n :node/text ?t] (not [?n :f/due _])))]",
      rows: [["c"], ["d"], ["e"]],
    },
    { query: "[:find ?n :where (or-join [?n] (not [?n :f/due _])) [?n :node/id _]]", rows: null },
    {
      query: "[:find ?n :where [?n :f/est _] (or-join [] [?n :f/est 3])]",
      rows: [["a"], ["b"], ["c"], ["d"], ["e"]],
      datascript: "an or-join of nothing asks whether a branch holds at all",
    },
    {
      query: "[:find ?n :where (or-join [[?n]] [?n :f/est 3] [?n :f/est 5]) [?n :node/id _]]",
      rows: [["a"], ["b"], ["e"]],
      datascript: "a required join variable may be bound by the or itself",
    },
    {
      query: "[:find ?n ?v :where [?n :f/due _] (or-join [[?n] ?v] [?n :f/est ?v])]",
      rows: [
        ["a", 3],
        ["b", 5],
      ],
    },
    {
      query: "[:find ?n ?v :where (or-join [[?n] ?v] [?n :f/est ?v])]",
      rows: null,
      says: "Insufficient bindings: ?n not bound",
    },
    {
      query: "[:find ?n ?v :where (or-join [?n ?v ?v] [?n :f/est ?v])]",
      rows: null,
      says: "a join names ?v twice",
    },
    {
      query: "[:find ?n :where [?n :f/est 5] (or [_ :f/est 99] [_ :f/est 5])]",
      rows: [["b"]],
      datascript:
        "a rule, an or and a not name a variable there; here one that names none is asked whether it holds",
    },
  ],
  reach: [
    {
      query: "[:find ?a ?b :where (reach ?a :f/up ?b)]",
      rows: [
        ["q0", "q1"],
        ["q0", "q2"],
        ["q0", "q3"],
        ["q1", "q2"],
        ["q1", "q3"],
        ["q2", "q3"],
      ],
    },
    {
      query: '[:find ?b :where [?a :node/id "p0"] (reach ?a :f/parent ?b)]',
      rows: [["p0"], ["p1"], ["p2"]],
    },
    { query: '[:find ?b :where [?a :node/id "p0"] (reach ?a :f/parent ?b 1)]', rows: [["p1"]] },
    {
      query: '[:find ?b :where [?a :node/id "p0"] (reach ?a :f/parent ?b 2)]',
      rows: [["p1"], ["p2"]],
    },
    {
      query: '[:find ?b :where [?a :node/id "a"] (reach ?a :node/child ?b)]',
      rows: [["a1"], ["a2"], ["a21"], ["a3"]],
    },
    {
      query: '[:find ?b :where [?a :node/id "a21"] (reach ?a :node/_child ?b)]',
      rows: [["a"], ["a2"], ["w2"]],
      datascript: "a clause names an attribute only as it is stated there",
    },
    {
      query: '[:find ?b :where [?a :node/id "a21"] (reach ?b :node/child ?a)]',
      rows: [["a"], ["a2"], ["w2"]],
    },
    {
      query: '[:find ?a :where [?a :node/id "a"] [?b :node/id "a21"] (reach ?a :node/child ?b)]',
      rows: [["a"]],
    },
    {
      query: '[:find ?a :where [?a :node/id "a"] [?b :node/id "a21"] (reach ?a :node/child ?b 1)]',
      rows: [],
    },
    {
      query: '[:find ?b :where [?a :node/id "a"] (reach ?a :node/is ?b)]',
      rows: [["t.item"], ["t.task"]],
    },
    { query: '[:find ?b :where [?a :node/id "a"] (reach ?a :f/est ?b)]', rows: [] },
    {
      query: '[:find ?b :where [?a :node/id "a"] (reach ?a :node/children ?b)]',
      rows: [],
      datascript:
        "a string bound into an entity slot: DataScript throws only when the relation holding it has exactly one tuple, so the same query answers over other data; a value that is no node joins nothing",
    },
    { query: '[:find ?b :where [?a :node/id "zz"] (reach ?a :node/child ?b)]', rows: [] },
    {
      query:
        '[:find ?n :where [?n :f/est _] (not-join [?n] [?a :node/id "a"] (reach ?a :node/child ?n))]',
      rows: [["a"], ["b"], ["c"], ["d"], ["e"]],
    },
    {
      query:
        '[:find ?n :where (or-join [?n] [?n :f/due _] (and [?a :node/id "a"] (reach ?a :node/child ?n)))]',
      rows: [["a"], ["a1"], ["a2"], ["a21"], ["a3"], ["b"]],
    },
    { query: "[:find ?b :where (reach ?a :f/up ?b 0)]", rows: null },
  ],
  rules: [
    {
      query: "[:find ?a ?b :in $ % :where (up ?a ?b)]",
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: [
        ["q0", "q1"],
        ["q0", "q2"],
        ["q0", "q3"],
        ["q1", "q2"],
        ["q1", "q3"],
        ["q2", "q3"],
      ],
    },
    {
      query: "[:find ?a ?b :in $ % :where (par ?a ?b)]",
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: [
        ["p0", "p0"],
        ["p0", "p1"],
        ["p0", "p2"],
        ["p1", "p0"],
        ["p1", "p1"],
        ["p1", "p2"],
        ["p2", "p0"],
        ["p2", "p1"],
        ["p2", "p2"],
      ],
    },
    {
      query: "[:find ?a ?b :in $ % :where (even ?a ?b)]",
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: [
        ["q0", "q2"],
        ["q1", "q3"],
      ],
    },
    {
      query: "[:find ?a ?b :in $ % :where (odd ?a ?b)]",
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: [
        ["q0", "q1"],
        ["q0", "q3"],
        ["q1", "q2"],
        ["q2", "q3"],
      ],
    },
    {
      query: '[:find ?b :in $ % :where [?a :node/id "q0"] (up ?a ?b)]',
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: [["q1"], ["q2"], ["q3"]],
    },
    {
      query: '[:find ?a :in $ % :where [?b :node/id "q3"] (up ?a ?b)]',
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: [["q0"], ["q1"], ["q2"]],
    },
    {
      query: "[:find ?a :in $ % :where (small ?a)]",
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: [["a"], ["c"], ["d"], ["e"]],
    },
    {
      query: "[:find ?a :in $ % :where [?a :f/est _] (not (small ?a))]",
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: [["b"]],
    },
    {
      query: "[:find ?a :in $ % :where [?a :node/id _] (or (small ?a) [?a :f/est 5])]",
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: [["a"], ["b"], ["c"], ["d"], ["e"]],
    },
    {
      query: "[:find ?a :in $ % :where [?a :f/est _] (small _)]",
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: [["a"], ["b"], ["c"], ["d"], ["e"]],
    },
    {
      query: '[:find ?a :in $ % :where [?a :node/id _] (r ?a "Draft plan")]',
      inputs: ["[[(r ?a ?t) [?a :node/text ?t]]]"],
      rows: [["a"]],
    },
    {
      query: "[:find ?a :in $ % :where [?a :node/id _] (r ?a false)]",
      inputs: ["[[(r ?a ?t) [?a :f/flag ?t]]]"],
      rows: [["b"]],
    },
    {
      query: "[:find ?v :in $ % :where (r ?a ?v)]",
      inputs: ["[[(r ?a ?t) [?a :f/status ?t]]]"],
      rows: [["Doing"], ["s.gone"], ["s.doing"], ["s.done"]],
    },
    {
      query: "[:find ?a :in $ % :where (up ?a ?a)]",
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: [],
      datascript: "DataScript does not test a variable against itself inside one pattern",
    },
    {
      query: "[:find ?a ?c :in $ % :where (up ?a ?b ?c)]",
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: null,
      datascript:
        "called with more arguments than the rule has; DataScript answers null for the extra",
    },
    {
      query: "[:find ?a :in $ % :where (up ?a)]",
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: null,
      datascript: "called with fewer arguments than the rule has",
    },
    {
      query: "[:find ?a :in $ % :where (nope ?a)]",
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: null,
    },
    {
      query: '[:find ?a :in $ % :where [?a :node/id "zz"] (nope ?a)]',
      inputs: [
        "[[(up ?a ?b) [?a :f/up ?b]] [(up ?a ?b) [?a :f/up ?c] (up ?c ?b)]\n [(par ?a ?b) [?a :f/parent ?b] [?b :node/id _]] [(par ?a ?b) [?a :f/parent ?c] [?c :node/id _] (par ?c ?b)]\n [(even ?a ?b) [?a :f/up ?c] (odd ?c ?b)] [(odd ?a ?b) [?a :f/up ?b]] [(odd ?a ?b) [?a :f/up ?c] (even ?c ?b)]\n [(small ?a) [?a :f/est ?e] [(< ?e 4)]]]",
      ],
      rows: null,
      datascript: "an unknown rule, hidden by an empty relation",
    },
    { query: "[:find ?a :where (up ?a ?b)]", rows: null },
    { query: "[:find ?a :in $ % :where (up ?a ?b)]", inputs: ["[[(up ?a ?b)]]"], rows: null },
    {
      query: "[:find ?a :in $ % :where (up ?a ?b)]",
      inputs: ["[[(up ?a ?b) [?a :f/up ?b]] [(up ?a) [?a :f/up _]]]"],
      rows: null,
    },
    {
      query: "[:find ?v :in $ % :where [?a :f/est _] (r ?a ?v)]",
      inputs: ['[[(r ?a ?t) [?a :node/text ?s] [(kb/includes-ci? ?s "a") ?t]]]'],
      rows: [[false], [true]],
      datascript: "a kb function works in a query and not in its caller's rules",
    },
    {
      query: '[:find ?b :in $ % :where [?a :node/id "q0"] (up ?a ?b)]',
      inputs: ["[[(up [?a] ?b) [?a :f/up ?b]] [(up [?a] ?b) [?a :f/up ?c] (up ?c ?b)]]"],
      rows: [["q1"], ["q2"], ["q3"]],
    },
    {
      query: "[:find ?a ?b :in $ % :where (up ?a ?b)]",
      inputs: ["[[(up [?a] ?b) [?a :f/up ?b]] [(up [?a] ?b) [?a :f/up ?c] (up ?c ?b)]]"],
      rows: null,
      says: "Insufficient bindings: ?a not bound",
      datascript: "a rule may be asked there without what its head says has to be bound",
    },
    {
      query: '[:find ?b :in $ % :where [?a :node/id "q0"] (up _ ?b)]',
      inputs: ["[[(up [?a] ?b) [?a :f/up ?b]] [(up [?a] ?b) [?a :f/up ?c] (up ?c ?b)]]"],
      rows: null,
      says: "the rule 'up' has to be given its ?a",
      datascript: "a rule may be asked there without what its head says has to be bound",
    },
    {
      query: "[:find ?a :in $ % :where [?a :f/est _] (r ?a ?a)]",
      inputs: ["[[(r ?x ?x) [?x :f/status _]]]"],
      rows: null,
      says: "the rule 'r' names ?x twice",
    },
    {
      query: "[:find ?a :in $ % :where [?a :f/est _] (r ?a ?a)]",
      inputs: ["[[(r [?x] ?y) [?x :f/status ?y]] [(r ?x ?y) [?x :f/rel ?y]]]"],
      rows: null,
      says: "the rule 'r' is written with different arguments",
    },
    {
      // More nodes hold a value than the rule is thought to answer, and it still waits for one.
      query: "[:find ?n ?v :in $ % :where [?n :f/many ?v] (late ?v 998)]",
      inputs: ["[[(late ?x ?m) (over ?x ?m)] [(over ?x ?m) [(> ?x ?m)]]]"],
      rows: [
        ["n1", 999],
        ["n1", 1000],
      ],
    },
    {
      query: "[:find ?v :in $ % :where (or-join [?v] (over ?v 998)) [_ :f/many ?v]]",
      inputs: ["[[(over ?x ?m) [(> ?x ?m)]]]"],
      rows: [[999], [1000]],
      datascript: "clauses are placed by what they need, not by where they are written",
    },
    {
      query: "[:find ?v :in $ % :where (over ?v 999)]",
      inputs: ["[[(over ?x ?m) [(> ?x ?m)]]]"],
      rows: null,
      says: "Insufficient bindings: ?v not bound",
    },
    {
      query: "[:find ?n :in $ % :where [?n :f/est _] (over _ 999)]",
      inputs: ["[[(over ?x ?m) [(> ?x ?m)]]]"],
      rows: null,
      says: "the rule 'over' has to be given its ?x",
    },
    {
      // Itself what it works out, so it is needed first.
      query: "[:find ?v :in $ % :where [_ :f/many ?v] (still ?v 2)]",
      inputs: ["[[(still ?x ?k) (times ?x ?k ?x)] [(times ?x ?k ?y) [(* ?x ?k) ?y]]]"],
      rows: [[0]],
    },
    {
      query: "[:find ?n :in $ % :where [?n :f/est 5] (r)]",
      inputs: ["[[(r) [_ :f/est 99]]]"],
      rows: [],
      datascript:
        "a rule, an or and a not name a variable there; here one that names none is asked whether it holds",
    },
  ],
  aggregates: [
    { query: "[:find (count ?n) :where [?n :f/est _]]", rows: [[5]] },
    { query: "[:find (count ?v) :where [?n :f/est ?v]]", rows: [[4]] },
    { query: "[:find (count ?n) (count ?v) :where [?n :f/est ?v]]", rows: [[5, 5]] },
    {
      query: "[:find ?v (count ?n) :where [?n :f/est ?v]]",
      rows: [
        [-2.5, 1],
        [0, 1],
        [3, 2],
        [5, 1],
      ],
    },
    {
      query: "[:find (count ?n) ?v :where [?n :f/est ?v]]",
      rows: [
        [1, -2.5],
        [1, 0],
        [2, 3],
        [1, 5],
      ],
    },
    {
      query: "[:find ?v (count ?v) :where [?n :f/est ?v]]",
      rows: [
        [-2.5, 1],
        [0, 1],
        [3, 1],
        [5, 1],
      ],
    },
    {
      query: "[:find ?s (count ?n) :where [?n :f/status ?s]]",
      rows: [
        ["Doing", 1],
        ["s.gone", 1],
        ["s.doing", 2],
        ["s.done", 2],
      ],
    },
    {
      query: "[:find ?t (count ?n) :where [?n :node/is ?t]]",
      rows: [
        ["t.item", 3],
        ["t.task", 2],
      ],
    },
    { query: "[:find (count ?n) :where [?n :f/none _]]", rows: [] },
    { query: "[:find ?v (count ?n) :where [?n :f/none ?v]]", rows: [] },
    {
      query: "[:find ?p (count ?c) :where [?p :node/child ?c]]",
      rows: [
        ["a", 3],
        ["a2", 1],
        ["opts", 12],
        ["w1", 1],
        ["w2", 1],
      ],
    },
    {
      query: "[:find (collect ?v) :where [?n :f/est ?v]]",
      rows: [[[-2.5, 0, 3, 5]]],
      datascript: "DataScript has no collect",
    },
    { query: "[:find (sum ?v) :where [?n :f/est ?v]]", rows: [[5.5]] },
    { query: "[:find (min ?v) (max ?v) :where [?n :f/est ?v]]", rows: [[-2.5, 5]] },
    { query: "[:find (min 2 ?v) :where [?n :f/est ?v]]", rows: [[[-2.5, 0]]] },
    { query: "[:find (max 2 ?v) :where [?n :f/est ?v]]", rows: [[[3, 5]]] },
    { query: "[:find (avg ?v) :where [?n :f/est ?v]]", rows: [[1.375]] },
    { query: "[:find (median ?v) :where [?n :f/est ?v]]", rows: [[1.5]] },
    { query: "[:find (distinct ?v) :where [?n :f/est ?v]]", rows: [[[-2.5, 0, 3, 5]]] },
    { query: "[:find (sum ?v) :with ?n :where [?n :f/est ?v]]", rows: [[8.5]] },
    {
      query: "[:find (count-distinct ?v) :with ?n :where [?n :f/est ?v]]",
      rows: [[4]],
      datascript: "a count is a number, whatever node had that number",
    },
    {
      query: "[:find (sum ?v) :where [?n :f/mix ?v]]",
      rows: [[3]],
      datascript: "sum is of numbers",
    },
    {
      query: "[:find (max ?v) :where [?n :f/mix ?v]]",
      rows: [["a"]],
      datascript: "values of two kinds sort by kind",
    },
    { query: "[:find (nope ?v) :where [?n :f/est ?v]]", rows: null },
  ],
  "find-specs": [
    {
      query: "[:find ?id . :where [?n :f/est 3] [?n :node/id ?id]]",
      rows: [["a"]],
      datascript: "one value is one row",
    },
    {
      query: "[:find (count ?n) . :where [?n :f/est _]]",
      rows: [[5]],
      datascript: "one value is one row",
    },
    { query: "[:find [?id ...] :where [?n :f/est 3] [?n :node/id ?id]]", rows: [["a"], ["e"]] },
    {
      query: '[:find [?id ?t] :where [?n :node/id "a"] [?n :node/id ?id] [?n :node/text ?t]]',
      rows: [["a", "Draft plan"]],
      datascript: "one tuple is one row",
    },
    {
      query:
        '[:find ?id ?t :keys id text :where [?n :node/id "a"] [?n :node/id ?id] [?n :node/text ?t]]',
      rows: [[{ id: "a", text: "Draft plan" }]],
    },
    { query: "{:find [?id] :where [[?n :f/est 3] [?n :node/id ?id]]}", rows: [["a"], ["e"]] },
  ],
  "raw-patterns": [
    { query: "[:find ?n :where [?n :f/est]]", rows: [["a"], ["b"], ["c"], ["d"], ["e"]] },
    {
      query: "[:find ?id :where [_ :node/id ?id]]",
      rows: [
        ["a"],
        ["a1"],
        ["a2"],
        ["a21"],
        ["a3"],
        ["b"],
        ["c"],
        ["d"],
        ["e"],
        ["k1"],
        ["k10"],
        ["k11"],
        ["k12"],
        ["k2"],
        ["k3"],
        ["k4"],
        ["k5"],
        ["k6"],
        ["k7"],
        ["k8"],
        ["k9"],
        ["n1"],
        ["opts"],
        ["p0"],
        ["p1"],
        ["p2"],
        ["q0"],
        ["q1"],
        ["q2"],
        ["q3"],
        ["s.doing"],
        ["s.done"],
        ["t.item"],
        ["t.task"],
        ["w1"],
        ["w2"],
        ['x"q'],
        ["x1"],
      ],
    },
    {
      query: '[:find ?a :where [?n :node/id "a"] [?n ?a]]',
      rows: [
        [":f/due"],
        [":f/est"],
        [":f/flag"],
        [":f/status"],
        [":f/sys.f.type"],
        [":node/child"],
        [":node/child-order"],
        [":node/children"],
        [":node/created-at"],
        [":node/id"],
        [":node/is"],
        [":node/mentions"],
        [":node/text"],
        [":node/updated-at"],
      ],
    },
    {
      query: '[:find ?a ?v :where [?n :node/id "a1"] [?n ?a ?v]]',
      rows: [
        [":node/created-at", "2026-01-01T00:00:00.000Z"],
        [":node/id", "a1"],
        [":node/text", "step one"],
        [":node/updated-at", "2026-01-01T00:00:00.000Z"],
      ],
    },
    {
      query: "[:find ?id :where [?n _ 3] [?n :node/id ?id]]",
      rows: [["a"], ["c"], ["e"], ["n1"], ["opts"]],
    },
    { query: '[:find ?t :where [[:node/id "a"] :node/text ?t]]', rows: [["Draft plan"]] },
    { query: '[:find ?n :where [?n :node/child [:node/id "a1"]]]', rows: [["a"], ["w1"]] },
    {
      query: '[:find ?n :where [?n :f/status [:node/id "s.doing"]]]',
      rows: [["a"], ["b"]],
      datascript: "a lookup ref names a node in a field too",
    },
    { query: '[:find ?t :where [$ ?n :node/id "a"] [$ ?n :node/text ?t]]', rows: [["Draft plan"]] },
    {
      query: '[:find ?t :where (and [?n :node/id "a"] [?n :node/text ?t])]',
      rows: [["Draft plan"]],
      datascript: "an and is its clauses",
    },
    { query: "[:find ?t :where [10 :node/text ?t]]", rows: [], datascript: "a number is no node" },
    {
      query: '[:find ?a :where [?n :node/id "a1"] [?n ?a _ _]]',
      rows: null,
      says: "a pattern is [entity attribute value]: [?n ?a _ _]",
      datascript:
        "a pattern has two more places there, the transaction a fact came with and whether it was added",
    },
    {
      query: '[:find ?t :where [?m :node/id "a"] [[:node/id "zz"] :node/text ?t]]',
      rows: [],
      datascript: "a lookup ref that names no node is refused there",
    },
  ],
};
