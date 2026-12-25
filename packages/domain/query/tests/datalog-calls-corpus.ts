/** What a call answers over `FIXTURE`, and how one written wrong is refused: `datalog-corpus.ts`'s cases of the functions. */
import type { DatalogCase } from "./datalog-corpus.ts";

export const CALL_CASES: Readonly<Record<string, readonly DatalogCase[]>> = {
  "raw-functions": [
    {
      query: '[:find ?s :where [?n :node/id "a"] [?n :node/text ?t] [(str ?t "!") ?s]]',
      rows: [["Draft plan!"]],
    },
    {
      query: "[:find ?s :where [?n :f/est ?v] [(* ?v 2) ?s]]",
      rows: [[6], [10], [-5], [0]],
      datascript: "a computed number is a number",
    },
    {
      query: '[:find ?r :where [?n :f/est _] [(get-else $ ?n :f/due "none") ?r]]',
      rows: [["2026-10-21"], ["2026-11-04"], ["none"]],
    },
    {
      query: '[:find ?n :where [?n :node/text ?t] [(re-pattern "^step") ?re] [(re-find ?re ?t)]]',
      rows: [["a1"], ["a2"], ["x1"]],
    },
    {
      query: '[:find ?id :where [?n :node/id ?id] [(contains? #{"a" "b"} ?id)]]',
      rows: [["a"], ["b"]],
    },
    {
      query:
        '[:find ?pid :where [?n :node/text "leaf"] [?p :node/children ?cs] [(identity ?cs) [?c ...]] [(= ?c ?n)] [?p :node/id ?pid]]',
      rows: [["a2"], ["w2"]],
    },
    { query: '[:find ?n :where [?n :node/id "a"] [(nope ?n)]]', rows: null },
  ],
  "argument-counts": [
    { query: '[:find ?x :where [(subs "Draft" 1) ?x]]', rows: [["raft"]] },
    { query: '[:find ?x :where [(subs "Draft" 1 3) ?x]]', rows: [["ra"]] },
    {
      query: '[:find ?x :where [(subs "Draft" -2) ?x]]',
      rows: [],
      datascript: "a start before the text reads as 0 there, and is refused in Clojure",
    },
    { query: '[:find ?x :where [(subs "Draft" 1 99) ?x]]', rows: [["raft"]] },
    {
      query: '[:find ?x :where [(subs "Draft" 1 -1) ?x]]',
      rows: [],
      datascript: "an end before the text reads as 0 there, and is refused in Clojure",
    },
    {
      query: '[:find ?x :where [(subs "Draft" 1 "3") ?x]]',
      rows: [],
      datascript: "what is no number reads as 0 there",
    },
    { query: "[:find ?x :where [(get [5 6] 1) ?x]]", rows: [[6]] },
    { query: "[:find ?x :where [(get [5 6] 9) ?x]]", rows: [] },
    { query: "[:find ?x :where [(get [5 6] 9 7) ?x]]", rows: [[7]] },
    { query: "[:find ?x :where [(range 3) [?x ...]]]", rows: [[0], [1], [2]] },
    { query: "[:find ?x :where [(range 1 3) ?x]]", rows: [[[1, 2]]] },
    { query: "[:find ?x :where [(range 0 9 4) ?x]]", rows: [[[0, 4, 8]]] },
    { query: "[:find ?x :where [(+) ?x]]", rows: [[0]] },
    { query: "[:find ?x :where [(+ 1 2 3) ?x]]", rows: [[6]] },
    { query: "[:find ?x :where [(*) ?x]]", rows: [[1]] },
    { query: "[:find ?x :where [(* 5) ?x]]", rows: [[5]] },
    { query: "[:find ?x :where [(- 5) ?x]]", rows: [[-5]] },
    { query: "[:find ?x :where [(- 9 2 3) ?x]]", rows: [[4]] },
    { query: "[:find ?x :where [(/ 2) ?x]]", rows: [[0.5]] },
    { query: "[:find ?x :where [(/ 12 2 3) ?x]]", rows: [[2]] },
    {
      query: "[:find ?x :where [(/ 12 0 3) ?x]]",
      rows: [],
      datascript: "a division by zero answers Infinity there",
    },
    { query: "[:find ?x :where [(and) ?x]]", rows: [[true]] },
    { query: "[:find ?x :where [(and 1 2) ?x]]", rows: [[2]] },
    { query: "[:find ?x :where [(and nil 2) ?x]]", rows: [] },
    { query: "[:find ?x :where [(or false 2) ?x]]", rows: [[2]] },
    {
      query: "[:find ?x :where [(-) ?x]]",
      rows: null,
      says: "'-' is written (- n more…), and got no arguments",
      datascript: "too few arguments are read as no value there",
    },
    {
      query: '[:find ?x :where [(subs "Draft") ?x]]',
      rows: null,
      says: "'subs' is written (subs s start [end]), and got 1 argument",
      datascript: "too few arguments are read as no value there",
    },
    {
      query: "[:find ?x :where [(quot 7 2 3) ?x]]",
      rows: null,
      says: "'quot' is written (quot n by), and got 3 arguments",
      datascript: "an argument too many is dropped there",
    },
    {
      query: '[:find ?n :where [?n :node/text ?t] [(kb/includes? ?t "step" "one")]]',
      rows: null,
      says: "'kb/includes?' is written (kb/includes? s sub), and got 3 arguments",
      datascript: "an argument too many is dropped there",
    },
    {
      query: "[:find ?n :where [?n :node/id _] [(missing? $ ?n)]]",
      rows: null,
      says: "'missing?' is written (missing? $ node attr), and got 2 arguments",
      datascript: "too few arguments are read as no value there",
    },
    {
      query: "[:find (sum 2 ?v) :where [?n :f/est ?v]]",
      rows: null,
      says: "'sum' is written (sum ?x), and got 2 arguments",
      datascript: "an argument too many is dropped there",
    },
  ],
  names: [
    {
      query: "[:find ?x :where [(name :f/status) ?x]]",
      rows: [["status"]],
      datascript: "a keyword's name is the whole of it there",
    },
    { query: "[:find ?x :where [(name :done) ?x]]", rows: [["done"]], datascript: "as above" },
    { query: '[:find ?x :where [(name "plain") ?x]]', rows: [["plain"]] },
    { query: "[:find ?x :where [(name 3) ?x]]", rows: [], datascript: "refused there" },
    {
      query: "[:find ?x :where [(namespace :f/status) ?x]]",
      rows: [["f"]],
      datascript: "refused there",
    },
    { query: "[:find ?x :where [(namespace :done) ?x]]", rows: [], datascript: "refused there" },
    {
      query:
        '[:find ?v :where [(keyword "f" "status") ?a] [?n ?a ?v] [?n :node/id "d"] [(= ?a :f/status)]]',
      rows: [["Doing"]],
      datascript: "a computed attribute is refused there",
    },
    {
      query: '[:find ?x ?y :where [(keyword "f/status") ?x] [(keyword ":done") ?y]]',
      rows: [[":f/status", ":done"]],
      datascript: "a keyword answers its name there",
    },
    { query: "[:find ?x :where [(keyword 1) ?x]]", rows: [], datascript: "refused there" },
  ],
  collections: [
    { query: "[:find ?x :where [(set [1 1 2]) ?x]]", rows: [[[1, 2]]] },
    { query: '[:find ?x :where [(set "hello") [?x ...]]]', rows: [["h"], ["e"], ["l"], ["o"]] },
    { query: "[:find ?x :where [(set nil) ?x]]", rows: [[[]]] },
    { query: "[:find ?x :where [(set 3) ?x]]", rows: [], datascript: "refused there" },
    { query: "[:find ?x :where [(set [[1 2] [1 2]]) ?s] [(count ?s) ?x]]", rows: [[1]] },
    {
      query: '[:find ?x :where [?n :node/id "a"] [(hash-map "a" 1 [1 2] ?n "a" 2) ?x]]',
      rows: [[{ a: 2, "[1 2]": "a" }]],
      datascript: "a node is its own number there",
    },
    { query: "[:find ?x :where [(hash-map) ?x]]", rows: [[{}]] },
    {
      query: '[:find ?x :where [(hash-map "a") ?x]]',
      rows: null,
      says: "'hash-map' is written (hash-map [key value]…), and got 1 argument",
      datascript: "the last key has no value there",
    },
    {
      query: '[:find ?x :where [(ground {"high" 1 :low [2 #{3}]}) ?x]]',
      rows: [[{ high: 1, ":low": [2, [3]] }]],
    },
    { query: "[:find ?x :where [(= #{1 2} #{2 1}) ?x]]", rows: [[true]] },
    { query: "[:find ?x :where [(= #{1 2} [1 2]) ?x]]", rows: [[false]] },
    { query: '[:find ?x :where [(= {"a" [1]} {"a" [1]}) ?x]]', rows: [[true]] },
    { query: '[:find ?x :where [(= {"a" 1} {"a" 2}) ?x]]', rows: [[false]] },
    { query: "[:find ?x :where [(contains? #{[1 2]} [1 2]) ?x]]", rows: [[true]] },
    { query: "[:find ?x :where [(= #{nil [1]} #{nil [2]}) ?x]]", rows: [[false]] },
    { query: "[:find ?x :where [(= {[1] nil} {[2] nil}) ?x]]", rows: [[false]] },
    {
      query: "[:find ?x :where [(identical? [1 2] [1 2]) ?x]]",
      rows: [[true]],
      datascript: "two objects are two there, whatever they hold",
    },
    { query: '[:find ?x :where [(get {[1 2] "v"} [1 2]) ?x]]', rows: [["v"]] },
    { query: '[:find ?x :where [(get {"a" nil} "a" 7) ?x]]', rows: [] },
    { query: "[:find ?x :where [(get #{1 [2]} [2]) ?x]]", rows: [[[2]]] },
    { query: "[:find ?x :where [(get #{1 2} 3 7) ?x]]", rows: [[7]] },
    { query: '[:find ?x :where [(get "abc" 1) ?x]]', rows: [["b"]] },
    { query: '[:find ?x :where [(contains? "abc" 2) ?x]]', rows: [[true]] },
    { query: "[:find ?x :where [(contains? [5 6] 2) ?x]]", rows: [[false]] },
    { query: "[:find ?x :where [(contains? [5 6] 0.5) ?x]]", rows: [[false]] },
    { query: '[:find ?x :where [(set {"a" 1}) ?x]]', rows: [[[["a", 1]]]] },
    {
      query: "[:find ?x :where [(ground {[1] 2 [1] 3}) ?x]]",
      rows: [[{ "[1]": 3 }]],
      datascript: "a key written twice is refused there",
    },
    { query: "[:find ?x :where [?n :f/est _] [(set [1 2]) ?x]]", rows: [[[1, 2]]] },
    { query: "[:find ?x :where [(set [1 2]) ?s] [(set [2 1]) ?s] [(count ?s) ?x]]", rows: [[2]] },
    {
      query: "[:find (count-distinct ?x) :with ?n :where [?n :f/est _] [(set [1 2]) ?x]]",
      rows: [[1]],
    },
    {
      query: "[:find ?x :where [?n :f/est 0] [(set [?n]) ?x]]",
      rows: null,
      says: "a variable is an argument of its own, as in (vector ?a ?b), and not part of a value: ?n",
      datascript: "it is the text ?n there",
    },
    {
      query: '[:find ?x :where [(str (name :f/status) "!") ?x]]',
      rows: null,
      says: "a call is a clause of its own, as in [(name ?a) ?b], and no value: (name :f/status)",
      datascript: "it is the text of the call there",
    },
  ],
  printed: [
    {
      query: '[:find ?x :where [(pr-str "a \\"b\\"" 1 [1 "b" nil true]) ?x]]',
      rows: [['"a \\"b\\"" 1 [1 "b" nil true]']],
    },
    { query: '[:find ?x :where [(pr-str #{"a"} {"b" 1}) ?x]]', rows: [['#{"a"} {"b" 1}']] },
    { query: '[:find ?x :where [(print-str "a" 1 [1 "b" nil]) ?x]]', rows: [["a 1 [1 b nil]"]] },
    { query: "[:find ?x :where [(pr-str) ?x]]", rows: [[""]] },
    { query: '[:find ?x :where [(str [1 "b"] nil "c" true) ?x]]', rows: [['[1 "b"]ctrue']] },
    {
      query: '[:find ?x ?y :where [?n :node/id "a"] [(str ?n) ?x] [(pr-str ?n) ?y]]',
      rows: [["a", '"a"']],
      datascript: "a node is its own number there",
    },
  ],
  patterns: [
    {
      query: '[:find ?x ?y :where [(re-pattern "(?i)step") ?x] [(str ?x "!") ?y]]',
      rows: [["(?i)step", "(?i)step!"]],
      datascript: "an answer that holds a pattern is an empty object there",
    },
    {
      query: '[:find ?x :where [(re-matches "a|(a)b" "ab") ?x]]',
      rows: [[["ab", "a"]]],
      datascript: "a pattern whose first match is not the whole text matches none of it there",
    },
    { query: '[:find ?x :where [(re-matches "(?m)a$" "a\nb") ?x]]', rows: [] },
    { query: '[:find ?x :where [(re-matches "a" "ab") ?x]]', rows: [] },
  ],
  "every-match": [
    {
      query: '[:find ?x :where [(re-pattern "[aeiou]") ?p] [(re-seq ?p "retro notes") ?x]]',
      rows: [[["e", "o", "o", "e"]]],
    },
    {
      query:
        '[:find ?x ?y :where [(re-pattern "(t)(e|r)") ?p] [(re-seq ?p "retro notes") [[?x _ ?y]]]]',
      rows: [
        ["tr", "r"],
        ["te", "e"],
      ],
    },
    { query: '[:find ?x :where [(re-pattern "z") ?p] [(re-seq ?p "retro notes") ?x]]', rows: [] },
    {
      query: '[:find ?n :where [?n :node/text ?t] [(re-seq "(?i)STEP" ?t)]]',
      rows: [["a1"], ["a2"], ["a3"], ["x1"]],
      datascript: "a pattern written as a text is refused there",
    },
  ],
  aggregates: [
    { query: "[:find (min 2 ?v) :where [?n :f/est ?v]]", rows: [[[-2.5, 0]]] },
    { query: "[:find (max 2 ?v) :where [?n :f/est ?v]]", rows: [[[3, 5]]] },
    {
      query: "[:find (min ?v 2) :where [?n :f/est ?v]]",
      rows: null,
      says: "'min' is written (min [n] ?x), where ?x is a variable and n a whole number",
    },
    {
      query: "[:find (max -1 ?v) :where [?n :f/est ?v]]",
      rows: null,
      says: "n a whole number",
      datascript: "fewer than none are none there",
    },
    {
      query: "[:find (sum 3) :where [?n :f/est ?v]]",
      rows: null,
      says: "'sum' is written (sum ?x), where ?x is a variable",
    },
    {
      query: "[:find (sample 2 ?v) :where [?n :f/est ?v]]",
      rows: null,
      says: "kb leaves out the aggregate 'sample': a question has one answer here",
      datascript: "any two of them there",
    },
    {
      query: "[:find (cuont ?v) :where [?n :f/est ?v]]",
      rows: null,
      says: "did you mean 'count'?",
    },
  ],
  "unknown-names": [
    {
      query: "[:find ?x :where [(rand) ?x]]",
      rows: null,
      says: "kb leaves out the function 'rand': a question has one answer here, and is given it again until the graph moves",
      datascript: "a number no one can ask for twice",
    },
    {
      query: "[:find ?x :where [(-differ? 1 2) ?x]]",
      rows: null,
      says: "write not=",
      datascript: "DataScript's own",
    },
    {
      query: '[:find ?x :where [(includes? "ab" "a") ?x]]',
      rows: null,
      says: "Unknown function 'includes?': did you mean 'clojure.string/includes?'?",
    },
    {
      query: "[:find ?x :where [(nmae :a/b) ?x]]",
      rows: null,
      says: "Unknown function 'nmae': did you mean 'name'?",
    },
    {
      query: '[:find ?x :where [(kb/include? "ab" "a") ?x]]',
      rows: null,
      says: "did you mean 'kb/includes?'?",
    },
    {
      query: '[:find ?x :where [(clojure.string/join ["a"]) ?x]]',
      rows: null,
      says: /^Unknown function 'clojure.string\/join'$/,
    },
    { query: "[:find ?x :where [(f 1) ?x]]", rows: null, says: /^Unknown function 'f'$/ },
    {
      query: "[:find ?x :where [(randint 1) ?x]]",
      rows: null,
      says: /^Unknown function 'randint'$/,
    },
    {
      query: "[:find ?x :where [(constructor 1) ?x]]",
      rows: null,
      says: "Unknown function 'constructor'",
    },
    {
      query: "[:find (constructor ?x) :where [_ :f/est ?x]]",
      rows: null,
      says: "Unknown aggregate",
    },
  ],
};
