/** The dialect kb's queries are written in: the engine's, with kb's functions and its outline. */
import type { Dialect } from "./dialect.ts";
import type { Ir } from "./ir.ts";
import { parseEdn as parse } from "./parse.ts";

/**
 * The functions kb adds to datalog, namespaced `kb/` and written as ordinary
 * calls. Only this registry names them, so a stored query cannot name one kb
 * did not register. What each answers: `kbFunctions` (`kb-functions.ts`).
 */
const KB_FUNCTIONS = [
  "kb/includes?",
  "kb/includes-ci?",
  "kb/today",
  "kb/date-in-days",
  "kb/instant-now",
  "kb/instant-days-ago",
] as const;

export type KbFunctionName = (typeof KB_FUNCTIONS)[number];

export const KB_DIALECT: Dialect = {
  functions: KB_FUNCTIONS,
  listing: { member: ":node/child", place: ":node/child-order" },
};

/** A stored query of kb's as the IR; `raw` where it is outside what the IR covers. */
export const parseEdn = (edn: string): Ir => parse(edn, KB_DIALECT);
