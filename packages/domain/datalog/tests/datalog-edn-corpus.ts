/** What the text of a query may be over `FIXTURE`, and what one that does not read is told: `datalog-corpus.ts`'s cases of the reader. */
import type { DatalogCase } from "./datalog-corpus.ts";

export const EDN_CASES: Readonly<Record<string, readonly DatalogCase[]>> = {
  literals: [
    {
      query: '[:find ?n :where #_[?n :f/est 9] [?n :node/id #_ #_ "x" "y" "a"]] #_ done',
      rows: [["a"]],
    },
    { query: '[:find ?n ; the node\n :where [?n :node/id "a"]] ; done', rows: [["a"]] },
    {
      query: '\ufeff[:find\u00a0?n :where [?n :node/id "a"]]',
      rows: [["a"]],
      datascript: "a no-break space is part of a name there",
    },
    { query: "[:find ?n :where [?n :node/id \\a]]", rows: [["a"]] },
    {
      query: '[:find ?x :where [(vector \\newline \\space \\tab \\u00e9 \\( \\") ?x]]',
      rows: [[["\n", " ", "\t", "é", "(", '"']]],
    },
    {
      query: "[:find ?x :where [(vector 12N -3N 1.5M 2M 1e3M) ?x]]",
      rows: [[[12, -3, 1.5, 2, 1000]]],
    },
    {
      query: "[:find ?x :where [(vector 3/2 -1/4 0x1F -0x10 1. +5) ?x]]",
      rows: [[[1.5, -0.25, 31, -16, 1, 5]]],
    },
    { query: "[:find ?n ?v :where [?n :f/done? ?v]]", rows: [] },
    {
      query: "[:find ?x :where [(name :été/fini?) ?x]]",
      rows: [["fini?"]],
      datascript: "a keyword's name is the whole of it there",
    },
  ],
  malformed: [
    { query: "[:find ?id]", rows: null },
    { query: "[:find :where [?n :node/id ?id]]", rows: null },
    { query: "[:where [?n :node/id ?id]]", rows: null },
    { query: "[:find ?id :where]", rows: null },
    { query: "nonsense", rows: null },
    {
      query: "",
      rows: null,
      says: "the query, line 1, column 1: the text ends where a value is wanted",
    },
    {
      query: "not [valid",
      rows: null,
      says: "the query, line 1, column 5: more follows the one value read",
    },
    {
      query: "[:find ?id :where",
      rows: null,
      says: "the query, line 1, column 1: this '[' is never closed",
    },
    {
      query: "[:find ?id :where [?n :node/id ?id]] trailing",
      rows: null,
      says: "line 1, column 38: more follows the one value read",
      datascript: "text after the query, which DataScript's reader ignores",
    },
    {
      query: "[:find ?n :where [?n :f/est 3] :limit 1]",
      rows: null,
      datascript: "an unknown key, which DataScript drops",
    },
  ],
  unread: [
    {
      query: '[:find ?n\n :where [?n :f/est 3]\n        [?n :node/id "a"]',
      rows: null,
      says: "the query, line 1, column 1: this '[' is never closed",
    },
    {
      query: '[:find ?n\n :where [?n :f/est 3\n        [?n :node/id "a"]]',
      rows: null,
      says: "the query, line 1, column 1: this '[' is never closed",
    },
    {
      query: "[:find ?n :where (or [?n :f/est 3] [?n :f/est 5])",
      rows: null,
      says: "line 1, column 1: this '['",
    },
    {
      query: '[:find ?n\n :where [?n :node/text "a]]',
      rows: null,
      says: "the query, line 2, column 24: this text is never closed",
    },
    {
      query: "[:find ?n\n :where [?n :f/est 3)]",
      rows: null,
      says: "line 2, column 21: ')' where the '[' of line 2, column 9 is open",
    },
    {
      query: "[:find ?n :where [?n :f/est 3]]]",
      rows: null,
      says: "line 1, column 32: this ']' closes nothing",
      datascript: "DataScript's reader ignores what follows",
    },
    {
      query: "[:find ?n #_]",
      rows: null,
      says: "line 1, column 13: a value is wanted before this ']'",
    },
    {
      query: '[:find ?x :where [(vector {"a" 1 "b"}) ?x]]',
      rows: null,
      says: "line 1, column 27: the last key of this map has no value",
    },
    {
      query: '[:find ?x :where [(vector "\\d+") ?x]]',
      rows: null,
      says: "line 1, column 28: '\\d' is no escape: a backslash in a text is written \\\\",
    },
    { query: '[:find ?x :where [(vector "\\u12") ?x]]', rows: null, says: "is no escape" },
    {
      query: "[:find ?x :where [(vector \\foo) ?x]]",
      rows: null,
      says: "line 1, column 27: '\\foo' is no character: write a text, \"foo\"",
    },
    {
      query: "[:find ?x :where [(vector \\ ) ?x]]",
      rows: null,
      says: "line 1, column 27: '\\' is no character: a space is \\space",
      datascript: "a space there",
    },
    {
      query: "[:find ?x :where [(vector .5) ?x]]",
      rows: null,
      says: "line 1, column 27: '.5' is no number here",
      datascript: "a name there, which is nothing",
    },
    {
      query: "[:find ?x :where [(vector 010) ?x]]",
      rows: null,
      says: "line 1, column 27: '010' is no number here",
      datascript: "octal there",
    },
    {
      query: "[:find ?x :where [(vector 1/0) ?x]]",
      rows: null,
      says: "line 1, column 27: '1/0' is no number here",
      datascript: "Infinity there",
    },
    {
      query: "[:find ?x :where [(vector 1e400) ?x]]",
      rows: null,
      says: "line 1, column 27: '1e400' is no number here",
      datascript: "Infinity there",
    },
    {
      query: "[:find ?x :where [(vector 2r101) ?x]]",
      rows: null,
      says: "line 1, column 27: '2r101' is no number here",
      datascript: "a number in base 2 there",
    },
    {
      query: "[:find ?x :where [(vector 1-2) ?x]]",
      rows: null,
      says: "line 1, column 27: '1-2' is no number here",
    },
    {
      query: "[:find ?x :where [(vector ##Inf) ?x]]",
      rows: null,
      says: "there is no number '##Inf' here",
      datascript: "Infinity there",
    },
    {
      query: '[:find ?x :where [(vector #inst "2026-10-20") ?x]]',
      rows: null,
      says: "a tag is not read here: leave out the #inst",
      datascript: "the instant as a text there",
    },
    {
      query: '[:find ?x :where [(re-find #"a" "ab") ?x]]',
      rows: null,
      says: 'a pattern is written as a text: (re-pattern "…")',
    },
    {
      query: "[:find ?x :where [(#(inc %) 1) ?x]]",
      rows: null,
      says: "line 1, column 20: a '#' goes before a '{' or a '_' here",
    },
    {
      query: "'[:find ?n :where [?n :f/est 3]]",
      rows: null,
      says: "line 1, column 1: a quote is not read here",
    },
    {
      query: "[:find ?n :where [?n ::est 3]]",
      rows: null,
      says: "'::est' has no namespace to be in: write :est",
    },
    { query: "[:find ?n :where [?n : 3]]", rows: null, says: "a ':' with no name after it" },
    { query: "[:find ?n :where [?n @est 3]]", rows: null, says: "'@' is no part of a name: @est" },
    {
      query: "[:find ?n :in $ % :where (r ?n)]",
      inputs: ["[[(r ?n) [?n :f/est 3]"],
      rows: null,
      says: "the rules, line 1, column 2: this '[' is never closed",
    },
    {
      query: "[:find ?n :in $ % :where (r ?n)]",
      inputs: ["(r ?n)"],
      rows: null,
      says: "rules are a vector, [[(name ?a …) clause …] …]: (r ?n)",
    },
  ],
};
