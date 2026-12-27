/** Every case of what a query answers, by its area: `datalog-corpus.ts` says what one is. */
import { CALL_CASES } from "./datalog-calls-corpus.ts";
import { DATALOG_CASES } from "./datalog-corpus.ts";
import { EDN_CASES } from "./datalog-edn-corpus.ts";
import { INPUT_CASES } from "./datalog-inputs-corpus.ts";
import { PULL_CASES } from "./datalog-pull-corpus.ts";

export const AREAS = [DATALOG_CASES, CALL_CASES, EDN_CASES, INPUT_CASES, PULL_CASES].flatMap(
  (corpus) => Object.entries(corpus),
);
