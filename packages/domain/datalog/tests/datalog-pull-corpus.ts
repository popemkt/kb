/** What `(pull ?n […])` answers over `FIXTURE`, and how one written wrong is refused: `datalog-corpus.ts`'s cases of a pull. */
import type { DatalogCase } from "./datalog-corpus.ts";
import { MANY } from "./datalog-fixture.ts";

export const PULL_CASES: Readonly<Record<string, readonly DatalogCase[]>> = {
  pull: [
    {
      query: '[:find (pull ?n [:node/id :node/text]) :where [?n :node/id "a"]]',
      rows: [[{ ":node/id": "a", ":node/text": "Draft plan" }]],
    },
    { query: '[:find (pull ?n [:f/none]) :where [?n :node/id "a"]]', rows: [[null]] },
    {
      query: "[:find ?id (pull ?n [:f/due]) :where [?n :f/est _] [?n :node/id ?id]]",
      rows: [
        ["a", { ":f/due": ["2026-10-21"] }],
        ["b", { ":f/due": ["2026-11-04"] }],
        ["c", null],
        ["d", null],
        ["e", null],
      ],
    },
    {
      query: '[:find (pull ?n [:node/id {:node/_child [:node/id]}]) :where [?n :node/id "a21"]]',
      rows: [[{ ":node/id": "a21", ":node/_child": [{ ":node/id": "a2" }, { ":node/id": "w2" }] }]],
    },
    {
      query: '[:find (pull ?n [:node/id {:node/child [:node/id]}]) :where [?n :node/id "a"]]',
      rows: [
        [
          {
            ":node/id": "a",
            ":node/child": [{ ":node/id": "a2" }, { ":node/id": "a1" }, { ":node/id": "a3" }],
          },
        ],
      ],
      datascript: "children in the order the node lists them",
    },
    {
      query: '[:find (pull ?n [:node/id :node/child]) :where [?n :node/id "a2"]]',
      rows: [[{ ":node/id": "a2", ":node/child": ["a21"] }]],
      datascript: "a node not followed is its id",
    },
    {
      query: '[:find (pull ?n [:f/status]) :where [?n :node/id "a"]]',
      rows: [[{ ":f/status": ["s.doing"] }]],
      datascript: "a node not followed is its id",
    },
    {
      query: '[:find (pull ?n [:f/est :f/flag :f/due]) :where [?n :node/id "a"]]',
      rows: [[{ ":f/est": [3], ":f/flag": [true], ":f/due": ["2026-10-21"] }]],
    },
    {
      query: '[:find (pull ?n [{:f/status [:node/id]}]) :where [?n :node/id "a"]]',
      rows: [[{ ":f/status": [{ ":node/id": "s.doing" }] }]],
      datascript: "a field that holds nodes is followed",
    },
    {
      query: '[:find (pull ?v [:node/id]) :where [?n :node/id "c"] [?n :f/status ?v]]',
      rows: [[null], [{ ":node/id": "s.done" }]],
      datascript: "a value that is no node pulls nothing",
    },
    {
      query: '[:find (pull ?n [*]) :where [?n :node/id "a1"]]',
      rows: [
        [
          {
            ":node/id": "a1",
            ":node/text": "step one",
            ":node/created-at": "2026-01-01T00:00:00.000Z",
            ":node/updated-at": "2026-01-01T00:00:00.000Z",
          },
        ],
      ],
      datascript: "a node has no number of its own",
    },
    {
      query: '[:find (pull ?n [(limit :node/child 1)]) :where [?n :node/id "a"]]',
      rows: [[{ ":node/child": ["a2"] }]],
      datascript: "a node not followed is its id, and children keep their order",
    },
    {
      query: '[:find (pull ?n [(default :f/none "x")]) :where [?n :node/id "a"]]',
      rows: [[{ ":f/none": "x" }]],
    },
    {
      query: '[:find (pull ?n [(:f/none :default {"least" #{2 1}})]) :where [?n :node/id "a"]]',
      rows: [[{ ":f/none": { least: [1, 2] } }]],
    },
    {
      query: '[:find (pull ?n [:node/text {:node/child 2}]) :where [?n :node/id "a"]]',
      rows: [
        [
          {
            ":node/text": "Draft plan",
            ":node/child": [
              { ":node/text": "step two", ":node/child": [{ ":node/text": "leaf" }] },
              { ":node/text": "step one" },
              { ":node/text": "Step three" },
            ],
          },
        ],
      ],
      datascript: "children in the order the node lists them",
    },
    {
      query:
        '[:find (pull ?n [:node/text {:node/child [:node/text {:node/_child [:node/text]}]}]) :where [?n :node/id "a2"]]',
      rows: [
        [
          {
            ":node/text": "step two",
            ":node/child": [
              {
                ":node/text": "leaf",
                ":node/_child": [{ ":node/text": "step two" }, { ":node/text": "same list" }],
              },
            ],
          },
        ],
      ],
    },
    {
      query: '[:find (pull ?n [:node/id {:f/parent ...}]) :where [?n :node/id "p0"]]',
      rows: [
        [
          {
            ":node/id": "p0",
            ":f/parent": [
              { ":node/id": "p1", ":f/parent": [{ ":node/id": "p2", ":f/parent": ["p0", "p2"] }] },
            ],
          },
        ],
      ],
      datascript:
        "a recursion that meets a node again goes round once more there; here it stops at the node's id",
    },
    {
      query: '[:find (pull ?n [:node/id {:f/up 2}]) :where [?n :node/id "q0"]]',
      rows: [
        [{ ":node/id": "q0", ":f/up": [{ ":node/id": "q1", ":f/up": [{ ":node/id": "q2" }] }] }],
      ],
      datascript: "a field that holds nodes is followed, and a node not followed is its id",
    },
    {
      // Its last hop leaves out what it does not follow, and says where there is nothing to follow.
      query:
        '[:find (pull ?n [:node/id {(:node/child :default "leaf") 1}]) :where [?n :node/id "a"]]',
      rows: [
        [
          {
            ":node/id": "a",
            ":node/child": [
              { ":node/id": "a2" },
              { ":node/id": "a1", ":node/child": "leaf" },
              { ":node/id": "a3", ":node/child": "leaf" },
            ],
          },
        ],
      ],
      datascript: "children in the order the node lists them",
    },
    {
      query: '[:find (pull ?n [* {:f/up 1}]) :where [?n :node/id "q0"]]',
      rows: [
        [
          {
            ":node/id": "q0",
            ":node/text": "q0",
            ":node/created-at": "2026-01-01T00:00:00.000Z",
            ":node/updated-at": "2026-01-01T00:00:00.000Z",
            ":node/mentions": ["q1"],
            ":f/up": [
              {
                ":node/id": "q1",
                ":node/text": "q1",
                ":node/created-at": "2026-01-01T00:00:00.000Z",
                ":node/updated-at": "2026-01-01T00:00:00.000Z",
                ":node/mentions": ["q2"],
              },
            ],
          },
        ],
      ],
      datascript: "a node has no number of its own, and says when it was created and last edited",
    },
    {
      query:
        '[:find (pull ?n [:node/id {:node/_child [:node/id {:node/child ...}]}]) :where [?n :node/id "a21"]]',
      rows: [
        [
          {
            ":node/id": "a21",
            ":node/_child": [
              { ":node/id": "a2", ":node/child": [{ ":node/id": "a21" }] },
              { ":node/id": "w2", ":node/child": [{ ":node/id": "a21" }] },
            ],
          },
        ],
      ],
    },
    {
      query:
        '[:find (pull ?n [(:node/text :as "title") (:f/due :as :due)]) :where [?n :node/id "a"]]',
      rows: [[{ title: "Draft plan", ":due": ["2026-10-21"] }]],
      datascript: "a keyword is its text here, its colon included",
    },
    {
      query: '[:find (pull ?n [(:node/text :as "title") *]) :where [?n :node/id "a1"]]',
      rows: [
        [
          {
            title: "step one",
            ":node/id": "a1",
            ":node/created-at": "2026-01-01T00:00:00.000Z",
            ":node/updated-at": "2026-01-01T00:00:00.000Z",
          },
        ],
      ],
      datascript: "a node has no number of its own, and says when it was created and last edited",
    },
    {
      query: '[:find (pull ?n [{:node/child [:node/id]} *]) :where [?n :node/id "a2"]]',
      rows: [
        [
          {
            ":node/child": [{ ":node/id": "a21" }],
            ":node/id": "a2",
            ":node/text": "step two",
            ":node/created-at": "2026-01-01T00:00:00.000Z",
            ":node/updated-at": "2026-01-01T00:00:00.000Z",
            ":node/child-order": [0],
            ":node/children": ["a21"],
          },
        ],
      ],
      datascript: "a node has no number of its own, and says when it was created and last edited",
    },
    {
      query:
        '[:find (pull ?n [(:node/child :default "none") :node/child]) :where [?n :node/id "a1"]]',
      rows: [[null]],
    },
    {
      query:
        '[:find (pull ?n [(:f/due :as "when") (:f/none :as "when")]) :where [?n :node/id "a"]]',
      rows: [[{ when: ["2026-10-21"] }]],
    },
    {
      query: '[:find (pull ?n [(:f/due :as "x") (:node/text :as "x")]) :where [?n :node/id "a"]]',
      rows: [[{ x: "Draft plan" }]],
    },
    {
      query:
        '[:find (pull ?n [(:node/child :limit 1) {:node/child [:node/id]}]) :where [?n :node/id "a"]]',
      rows: [
        [{ ":node/child": [{ ":node/id": "a2" }, { ":node/id": "a1" }, { ":node/id": "a3" }] }],
      ],
      datascript: "children in the order the node lists them",
    },
    {
      query:
        '[:find (pull ?n [(:node/text :as "title") (:node/text :as "name")]) :where [?n :node/id "a"]]',
      rows: [[{ title: "Draft plan", name: "Draft plan" }]],
      datascript: "two aliases of one attribute are two values here; there only the first is given",
    },
    {
      query:
        '[:find (pull ?n [(:f/count :limit 2) (:f/est :limit nil)]) :where [?n :node/id "n1"]]',
      rows: [[{ ":f/count": [1, 2] }]],
    },
    {
      query: '[:find (pull ?n [(:f/count :limit 2 :default 0)]) :where [?n :node/id "n1"]]',
      rows: [[{ ":f/count": [1, 2] }]],
    },
    {
      query: '[:find (pull ?n [(:f/none :default 0 :as "none")]) :where [?n :node/id "n1"]]',
      rows: [[{ none: 0 }]],
    },
    {
      query: '[:find (pull ?n [:f/many]) :where [?n :node/id "n1"]]',
      rows: [[{ ":f/many": MANY }]],
      datascript: "without a limit the first 1000 values are pulled there, and here all of them",
    },
    {
      query: '[:find (pull ?n [(:f/count :limit 0)]) :where [?n :node/id "n1"]]',
      rows: null,
      says: "a limit is a whole number from 1, or nil for every value: (:f/count :limit 0)",
    },
    {
      query: '[:find (pull ?n [(limit :f/count "2")]) :where [?n :node/id "n1"]]',
      rows: null,
      says: "a limit is a whole number from 1",
    },
    {
      query: '[:find (pull ?n [(limit :f/count 1.5)]) :where [?n :node/id "n1"]]',
      rows: null,
      says: "a limit is a whole number from 1",
      datascript: "a limit of one and a half is read as two there",
    },
    {
      query: '[:find (pull ?n [(default :f/none 1 2)]) :where [?n :node/id "n1"]]',
      rows: null,
      says: "cannot pull: (default :f/none 1 2)",
    },
    {
      query: '[:find (pull ?n [(as :node/text "title")]) :where [?n :node/id "n1"]]',
      rows: null,
      says: 'cannot pull: (as :node/text "title")',
    },
    {
      query: '[:find (pull ?n [{:node/child 0}]) :where [?n :node/id "n1"]]',
      rows: null,
      says: "a pull follows a node by a pattern, a whole number of times, or ...: 0",
    },
    {
      query: '[:find (pull ?n [{:node/child "..."}]) :where [?n :node/id "n1"]]',
      rows: null,
      says: "a pull follows a node by a pattern",
      datascript: "a text may stand for a name in a pull there",
    },
    {
      query: '[:find (pull ?n ["*"]) :where [?n :node/id "n1"]]',
      rows: null,
      says: 'cannot pull: "*"',
      datascript: "a text may stand for a name in a pull there",
    },
    {
      query: '[:find (pull ?n [(:node/text :as 1)]) :where [?n :node/id "n1"]]',
      rows: null,
      says: "an alias is a text or a keyword: (:node/text :as 1)",
      datascript:
        "any value may be an alias there, as a key of a map; an answer's keys are texts here",
    },
    {
      query: '[:find (pull ?n [(:node/text :xform count)]) :where [?n :node/id "n1"]]',
      rows: null,
      says: "a pull's options are :as, :limit and :default: (:node/text :xform count)",
      datascript: "a function is no value here, so a pull cannot be handed one",
    },
    {
      query: '[:find (pull ?n [((:f/count :limit 2) :default 0)]) :where [?n :node/id "n1"]]',
      rows: null,
      says: "cannot pull: ((:f/count :limit 2) :default 0)",
      datascript: "an option may be written around another there; here they stand side by side",
    },
    {
      query: '[:find (pull ?n [* (:node/id :as "id")]) :where [?n :node/id "a1"]]',
      rows: [
        [
          {
            ":node/text": "step one",
            ":node/created-at": "2026-01-01T00:00:00.000Z",
            ":node/updated-at": "2026-01-01T00:00:00.000Z",
            id: "a1",
          },
        ],
      ],
      datascript:
        "a node's number is given under its own name too there; here its id is an attribute like any other",
    },
    {
      query: '[:find (pull ?n [:f/_est (:node/text :limit 1)]) :where [?n :node/id "a1"]]',
      rows: [[{ ":node/text": "step one" }]],
      datascript:
        "an attribute that holds no nodes is not read from its other end there, and one of one value takes no limit",
    },
    {
      query: "[:find (pull ?n [:node/text]) :in $ ?n]",
      inputs: ["a"],
      rows: [[null]],
      datascript:
        'a number given is a node there; here a text is a text, and [:node/id "a"] the node',
    },
  ],
};
