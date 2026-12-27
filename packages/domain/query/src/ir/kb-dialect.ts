/** The dialect kb's queries are written in: the engine's, with kb's functions and its outline. */
import { parseEdn as parse, type Dialect, type Ir } from "@kb/datalog";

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

/** The attribute a query reads a field's values by: `:f/<field id>`. */
export const fieldAttr = (field: string): `:f/${string}` => `:f/${field}`;

/** The field whose values `attr` reads, or undefined for an attribute of no field. */
export const fieldOf = (attr: string): string | undefined =>
  attr.startsWith(":f/") ? attr.slice(":f/".length) : undefined;

/** A stored query of kb's as the IR; `raw` where it is outside what the IR covers. */
export const parseEdn = (edn: string): Ir => parse(edn, KB_DIALECT);
