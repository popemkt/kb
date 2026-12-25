/** What a query over `FIXTURE` answers for the inputs it is given, and how wrong ones are refused: `datalog-corpus.ts`'s cases of `:in`. */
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
      datascript: "a lookup ref given as an input is refused there",
    },
    {
      query: "[:find ?t :in $ ?e :where [?e :node/text ?t]]",
      inputs: [[":node/id", "zz"]],
      rows: [],
      datascript: "a lookup ref given as an input is refused there",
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
      datascript: "a lookup ref is read in an entity's place only there",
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
      datascript: "a lookup ref given as an input is refused there",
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
  ],
};
