/** What a query over `FIXTURE` answers for the inputs it is given, and what its sections beside `:where` may say: `datalog-corpus.ts`'s cases of `:in`, `:with` and `:keys`. */
import type { DatalogCase } from "./datalog-corpus.ts";

export const INPUT_CASES: Readonly<Record<string, readonly DatalogCase[]>> = {
  inputs: [
    {
      query: "[:find ?t :in $ ?id :where [?n :node/id ?id] [?n :node/text ?t]]",
      inputs: ["a"],
      rows: [["Draft plan"]],
    },
    {
      query: "[:find ?t :in $ ?id :where [?n :node/id ?id] [?n :node/text ?t]]",
      inputs: ["zz"],
      rows: [],
    },
    { query: "[:find ?n :in $ ?v :where [?n :f/est ?v]]", inputs: [3], rows: [["a"], ["e"]] },
    {
      query: "[:find ?e ?t :in $ ?e :where [?e :node/text ?t]]",
      inputs: [[":node/id", "a"]],
      rows: [["a", "Draft plan"]],
      datascript:
        "a lookup ref given as an input is answered as it was given there, and here as the node it names",
    },
    {
      query: "[:find ?t :in $ ?e :where [?e :node/text ?t]]",
      inputs: [[":node/id", "zz"]],
      rows: [],
      datascript: "a lookup ref that names no node is refused there, and here matches nothing",
    },
    {
      query: "[:find ?n :in $ [?s ...] :where [?n :f/status ?s]]",
      inputs: [
        [
          [":node/id", "s.doing"],
          [":node/id", "s.done"],
        ],
      ],
      rows: [["a"], ["b"], ["c"]],
    },
    {
      query: "[:find ?e ?s :in $ [[?e ?s]] :where [?e :f/status ?s]]",
      inputs: [
        [
          [
            [":node/id", "a"],
            [":node/id", "s.doing"],
          ],
          [
            [":node/id", "a"],
            [":node/id", "s.done"],
          ],
        ],
      ],
      rows: [["a", "s.doing"]],
      datascript:
        "a lookup ref given as an input is answered as it was given there, and here as the node it names",
    },
    {
      query: '[:find ?a ?v :in $ [?a ?v] :where [?n :node/id "a"]]',
      inputs: [[":node/id", "a"]],
      rows: [[":node/id", "a"]],
      datascript: "normalizeQueryInput (datascript.ts) quotes keywords inside every text input",
    },
    {
      query: "[:find ?n :in $ [?v ...] :where [?n :f/est ?v]]",
      inputs: [3],
      rows: null,
      says: ":in [?v ...] takes a list, and was given 3",
    },
    {
      query: "[:find ?n :in $ [[?n ?v]] :where [?n :f/est ?v]]",
      inputs: [[["a", 3], ["b"]]],
      rows: null,
      says: ':in [?n ?v] takes a list of 2, and was given ["b"]',
    },
    { query: "[:find ?n :in $ ?v :where [?n :f/est ?v]]", inputs: ["3"], rows: [] },
    { query: "[:find ?n :in $ ?v :where [?n :f/flag ?v]]", inputs: [false], rows: [["b"]] },
    { query: "[:find ?n :in $ ?v :where [?n :f/flag ?v]]", inputs: [null], rows: [] },
    { query: "[:find ?n :in $ ?v :where [?n :f/status ?v]]", inputs: ["s.gone"], rows: [["c"]] },
    { query: "[:find ?n :in $ ?v :where [?n :f/status ?v]]", inputs: ["s.doing"], rows: [] },
    {
      query: "[:find ?t :in $ ?id :where [?n :node/id ?id] [?n :node/text ?t]]",
      inputs: [],
      rows: null,
      says: ":in takes ?id, and the query was given 0",
    },
    {
      query: "[:find ?n :in $ ?v [?a ...] [?b _] [[?c]] % :where [?n :f/est ?v]]",
      inputs: [3],
      rows: null,
      says: ":in takes ?v [?a ...] [?b _] [[?c]] %, and the query was given 1",
    },
    {
      query: "[:find ?n :where [?n :f/est 3]]",
      inputs: [3],
      rows: null,
      says: ":in takes no input, and the query was given 1",
    },
    {
      query: "[:find ?t :in $ ?id :where [?n :node/id ?id] [?n :node/text ?t]]",
      inputs: ["a", "b"],
      rows: null,
      says: ":in takes ?id, and the query was given 2",
    },
    {
      query: "[:find ?t :in ?id $ :where [?n :node/id ?id] [?n :node/text ?t]]",
      inputs: ["a"],
      rows: [["Draft plan"]],
    },
    {
      query: '[:find ?x :in $ ?x :where [?n :node/id "a"]]',
      inputs: ["see :foo/bar and x:baz"],
      rows: [["see :foo/bar and x:baz"]],
      datascript:
        "normalizeQueryInput (datascript.ts) quotes keywords inside every text input, a rule set or not",
    },
    {
      query: "[:find ?t :in $ ?n :where [?n :node/text ?t]]",
      inputs: [6],
      rows: [],
      datascript: "an entity id is DataScript's own number and must never be seen or matched",
    },
    {
      query: "[:find ?t :in $ [?id ...] :where [?n :node/id ?id] [?n :node/text ?t]]",
      inputs: [["a", "b", "zz"]],
      rows: [["Draft plan"], ["retro notes"]],
    },
    {
      query: "[:find ?t :in $ [?id ...] :where [?n :node/id ?id] [?n :node/text ?t]]",
      inputs: [[]],
      rows: [],
    },
    {
      query: "[:find ?t ?w :in $ [?id ?w] :where [?n :node/id ?id] [?n :node/text ?t]]",
      inputs: [["a", "w"]],
      rows: [["Draft plan", "w"]],
    },
    {
      query: "[:find ?t ?w :in $ [[?id ?w]] :where [?n :node/id ?id] [?n :node/text ?t]]",
      inputs: [
        [
          ["a", "w"],
          ["b", "x"],
        ],
      ],
      rows: [
        ["Draft plan", "w"],
        ["retro notes", "x"],
      ],
    },
    {
      query: "[:find ?n :in $ [?v ...] :where [?n :f/est ?v]]",
      inputs: [null],
      rows: [],
    },
    {
      query: "[:find ?n :in $ [?v ?w] :where [?n :f/est ?v]]",
      inputs: [null],
      rows: null,
      says: ":in [?v ?w] takes a list of 2, and was given null",
    },
    {
      query: "[:find ?n :in $ [[?v]] :where [?n :f/est ?v]]",
      inputs: [[[3], 5]],
      rows: null,
      says: ":in [?v] takes a list of 1, and was given 5",
    },
    {
      query: "[:find ?n :in $ [?v] :where [?n :f/est ?v]]",
      inputs: [[5, "and more"]],
      rows: [["b"]],
    },
    {
      query: "[:find ?m :in $ ?m :where [?n :f/est 5] [(= ?m nil)]]",
      inputs: [null],
      rows: [[null]],
    },
    {
      query: "[:find ?m :in $ ?m :where [(vector 1 nil) ?v] [(= ?v ?m)]]",
      inputs: [[1, null]],
      rows: [[[1, null]]],
    },
  ],
  "a-map": [
    {
      query: '[:find ?v :in $ ?m :where [(get ?m "least") ?v]]',
      inputs: [{ least: 3, most: 5 }],
      rows: [[3]],
    },
    {
      query: "[:find ?n ?k :in $ [[?k ?v]] :where [?n :f/est ?v]]",
      inputs: [{ least: 3, most: 5 }],
      rows: [
        ["a", "least"],
        ["b", "most"],
        ["e", "least"],
      ],
    },
    {
      query: "[:find ?m ?c :in $ ?m :where [(count ?m) ?c]]",
      inputs: [{ b: 2, a: { deep: [1] } }],
      rows: [[{ a: { deep: [1] }, b: 2 }, 2]],
    },
    {
      query: "[:find ?n :in $ [?k ?v] :where [?n :f/est ?v]]",
      inputs: [{ least: 3, most: 5 }],
      rows: null,
      says: ':in [?k ?v] takes a list of 2, and was given {"least":3,"most":5}',
      datascript:
        "a map is taken for the list of its pairs there, though it has no first and second",
    },
  ],
  "where-in-says-it-all": [
    {
      query: "[:find ?a ?b :in [?a ?b]]",
      inputs: [[1, 2]],
      rows: [[1, 2]],
    },
    {
      query: "[:find (sum ?a) :in [?a ...]]",
      inputs: [[1, 2]],
      rows: [[3]],
    },
    {
      query: "[:find ?a ?c :in ?a ?b]",
      inputs: [1, 2],
      rows: null,
      says: "Query for unknown vars: [?c]",
    },
    {
      query: "[:find ?a :in $ _]",
      inputs: [1],
      rows: null,
      says: "a query says where it looks",
    },
    {
      query: "[:find ?a]",
      rows: null,
      says: "a query says where it looks",
    },
  ],
  "the-one-graph": [
    {
      query: '[:find ?n ?t :in $g :where [$g ?n :f/est 5] [(get-else $g ?n :node/text "") ?t]]',
      rows: [["b", "retro notes"]],
    },
    {
      query: "[:find (pull $g ?n [:node/id]) :in $g ?v :where [$g ?n :f/est ?v]]",
      inputs: [5],
      rows: [[{ ":node/id": "b" }]],
    },
    {
      query: "[:find ?n :in % $g :where [$g ?n :f/est _] ($g low ?n)]",
      inputs: ["[[(low ?a) [?a :f/est -2.5]]]"],
      rows: [["c"]],
    },
    {
      query: "[:find ?n :in % $g :where (low ?n)]",
      inputs: ["[[(low ?a) [$g ?a :f/est _] [(missing? $g ?a :f/due)]]]"],
      rows: [["c"], ["d"], ["e"]],
    },
    {
      query: "[:find ?n :in $ % :where (low ?n)]",
      inputs: ["[[(low ?a) [$g ?a :f/est _]]]"],
      rows: null,
      says: "the graph is $ in this query, which has no other source: $g",
      datascript: "a source the query was not given holds nothing there",
    },
    {
      query: "[:find ?n :in $g :where [?n :f/est 5]]",
      rows: [["b"]],
      datascript:
        "a clause that names no graph reads $ there, which this query was not given, and finds nothing; here there is the one graph",
    },
    {
      query: "[:find ?n :in $ :where [$g ?n :f/est 5]]",
      rows: null,
      says: "the graph is $ in this query, which has no other source: $g",
    },
    {
      query: "[:find ?n :in $g :where [(missing? $ ?n :f/est)] [$g ?n :node/id _]]",
      rows: null,
      says: "the graph is $g in this query, which has no other source: $",
    },
    {
      query: "[:find ?n :in $ $old :where [$old ?n :f/est 5]]",
      rows: null,
      says: "a query reads one graph, and this is a second: $old",
      datascript: "a query may read several databases there; kb has the one graph",
    },
    {
      query: "[:find ?n :in $ $ :where [?n :f/est ?v]]",
      rows: null,
      says: "a query reads one graph, and this is a second: $",
    },
  ],
  "named-once": [
    {
      query: "[:find ?n :in $ ?v ?v :where [?n :f/est ?v]]",
      inputs: [3, 3],
      rows: null,
      says: ":in names ?v twice",
    },
    {
      query: "[:find ?n :in $ ?v [[?v _]] :where [?n :f/est ?v]]",
      inputs: [3, [[3, 3]]],
      rows: null,
      says: ":in names ?v twice",
    },
    {
      query: "[:find ?n :in $ [_ _ ?v] :where [?n :f/est ?v]]",
      inputs: [[1, 2, 5]],
      rows: [["b"]],
    },
    {
      query: "[:find ?n :in $ % % :where [?n :f/est ?v]]",
      inputs: ["[]", "[]"],
      rows: null,
      says: ":in names % twice",
    },
    {
      query: "[:find ?n :with ?v ?v :where [?n :f/est ?v]]",
      rows: null,
      says: ":with names ?v twice",
    },
    {
      query: "[:find ?v :with ?n ?v :where [?n :f/est ?v]]",
      rows: null,
      says: ":with names what :find does not, and both name ?v",
    },
    {
      query: "[:find (count ?v) :with ?v :where [?n :f/est ?v]]",
      rows: null,
      says: ":with names what :find does not, and both name ?v",
    },
  ],
  keys: [
    {
      query: "[:find [?n ?v] :strs node est :where [?n :f/est ?v] [?n :f/est 5]]",
      rows: [[{ node: "b", est: 5 }]],
    },
    {
      query: "[:find ?v :strs $est :where [?n :f/est ?v] [?n :f/est 5]]",
      rows: [[{ $est: 5 }]],
    },
    {
      query: "[:find [?v ...] :keys est :where [?n :f/est ?v]]",
      rows: null,
      says: ":keys names the values of a row, which [?x ...] and ?x . do not answer",
    },
    {
      query: "[:find ?v . :syms est :where [?n :f/est ?v]]",
      rows: null,
      says: ":syms names the values of a row",
    },
    {
      query: "[:find ?n ?v :keys n v :strs n v :where [?n :f/est ?v]]",
      rows: null,
      says: ":keys and :strs name the same values: a query writes one of them",
    },
    {
      query: "[:find ?n ?v :strs n :where [?n :f/est ?v]]",
      rows: null,
      says: ":strs names each value :find answers",
    },
  ],
  "a-list-in-a-row": [
    {
      query: "[:find ?n ?k :in $ [[?k [?v ...]]] :where [?n :f/est ?v]]",
      inputs: [
        [
          ["few", [0, 3]],
          ["many", [5]],
        ],
      ],
      rows: [
        ["a", "few"],
        ["b", "many"],
        ["d", "few"],
        ["e", "few"],
      ],
    },
    {
      query: "[:find ?a ?b ?c :in [[?a ...] ?b [?c ...]]]",
      inputs: [[[1, 2], 3, [4, 5]]],
      rows: [
        [1, 3, 4],
        [1, 3, 5],
        [2, 3, 4],
        [2, 3, 5],
      ],
    },
    {
      query: "[:find ?a :in [[?a ...] ...]]",
      inputs: [[[1, 2], [4]]],
      rows: [[1], [2], [4]],
    },
    {
      query: "[:find ?a :in [[?a ...]]]",
      inputs: [[[1, 2], [4]]],
      rows: [[1], [2], [4]],
      datascript: "a collection of collections is written [[?a ...] ...] only there",
    },
    {
      query: '[:find ?n ?w :where [?n :f/due ?d] [(vector ?d ["x" "y"]) [_ [?w ...]]]]',
      rows: [
        ["a", "x"],
        ["a", "y"],
        ["b", "x"],
        ["b", "y"],
      ],
    },
    {
      query: "[:find ?a :where [(vector [1 2 3] 2) [[?a ...] ?a]]]",
      rows: [[2]],
    },
    {
      query: "[:find ?a :where [(vector 2 [1 2 3]) [?a [?a ...]]]]",
      rows: [[2]],
      datascript: "the later place of one variable in a binding overwrites the earlier there",
    },
    {
      query: "[:find ?a :in [?a [?b ...]]]",
      inputs: [[1, 2]],
      rows: null,
      says: ":in [?b ...] takes a list, and was given 2",
    },
  ],
  "what-is-found-by-an-input": [
    {
      query: "[:find (min ?k ?v) (max ?k ?v) :in $ ?k :where [_ :f/est ?v]]",
      inputs: [2],
      rows: [
        [
          [-2.5, 0],
          [3, 5],
        ],
      ],
    },
    {
      query: "[:find (max ?k ?v) :in $ ?k :where [_ :f/est ?v]]",
      inputs: ["two"],
      rows: null,
      says: "n a whole number, or an input that is one",
      datascript: "a text is taken for a number there",
    },
    {
      query: "[:find (max ?k ?v) :in $ [?k ...] :where [_ :f/est ?v]]",
      inputs: [[2, 3]],
      rows: null,
      says: "n a whole number, or an input that is one",
      datascript: "one of the numbers is taken there",
    },
    {
      query: "[:find ?n (pull ?n ?p) :in $ ?p :where [?n :f/est 5]]",
      inputs: [[":node/id", ":node/text"]],
      rows: [["b", { ":node/id": "b", ":node/text": "retro notes" }]],
    },
    {
      query: "[:find (pull ?n fields) :in $ fields ?v :where [?n :f/est ?v]]",
      inputs: [[":node/id"], 5],
      rows: [[{ ":node/id": "b" }]],
    },
    {
      query: '[:find (pull ?n ?p) :in $ ?p :where [?n :node/id "a2"]]',
      inputs: [[[":node/text", ":as", "title"], { ":node/child": "..." }]],
      rows: [[{ title: "step two", ":node/child": [{ title: "leaf" }] }]],
      datascript:
        "an input is a value of the host there, and here JSON: a text in a pattern is the attribute or the name it says, or a pattern is a text whole",
    },
    {
      query: '[:find (pull ?n ?p) :in $ ?p :where [?n :node/id "a2"]]',
      inputs: ['[(:node/text :as "title") {:node/child ...}]'],
      rows: [[{ title: "step two", ":node/child": [{ title: "leaf" }] }]],
      datascript:
        "an input is a value of the host there, and here JSON: a text in a pattern is the attribute or the name it says, or a pattern is a text whole",
    },
    {
      query: '[:find (pull ?n ?p) :in $ ?p :where [?n :node/id "a2"]]',
      inputs: [[":node/text", 3]],
      rows: null,
      says: "cannot pull: 3",
    },
    {
      query: "[:find (pull ?n ?p) :where [?n :f/est 5] [?p :f/est 3]]",
      rows: null,
      says: "a pull's pattern is a vector, or an input that is one: ?p",
    },
    {
      query: "[:find (pull ?n fields) :in $ ?fields :where [?n :f/est 5]]",
      inputs: [[":node/id"]],
      rows: null,
      says: "a pull's pattern is a vector, or an input that is one: fields",
    },
    {
      query: "[:find (pull ?n fields) :in $ fields :where [?n :f/est 5]]",
      rows: null,
      says: ":in takes fields, and the query was given 0",
    },
    {
      query: '[:find (pull ?n ?p) :in $ ?p :where [?n :node/id "a2"]]',
      inputs: [[[":f/none", ":as", "*", ":default", "..."], { ":node/child": ["*"] }]],
      rows: [
        [
          {
            "*": "...",
            ":node/child": [
              {
                ":node/id": "a21",
                ":node/text": "leaf",
                ":node/created-at": "2026-01-01T00:00:00.000Z",
                ":node/updated-at": "2026-01-01T00:00:00.000Z",
              },
            ],
          },
        ],
      ],
      datascript:
        "an input is a value of the host there, and here JSON: a text in a pattern is the attribute or the name it says, or a pattern is a text whole",
    },
    {
      query: "[:find ?n :in $ v :where [?n :f/est ?v]]",
      inputs: [3],
      rows: null,
      says: "not a binding: v",
      datascript: "a name :in gives and nothing reads is passed over there",
    },
  ],
};
