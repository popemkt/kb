/** The dialect these tests write their queries in, and a run of one: what a host puts together from the package. */
import {
  parseEdn,
  printEdn,
  programOf,
  runProgram,
  takes,
  type DatalogAnswer,
  type DatalogFunction,
  type Dialect,
  type Facts,
  type HostFunction,
  type Ir,
  type IrQuery,
} from "@kb/datalog";

/** When it is, to the functions that read a clock. */
export const NOW = Date.UTC(2026, 0, 5);
const DAY_MS = 86_400_000;
const isoAt = (ms: number): string => new Date(ms).toISOString();

/** The functions these tests lend the engine. An answer of the first holds for good, of the others for a while. */
export const FUNCTIONS: Readonly<Record<string, HostFunction>> = {
  "my/includes-ci?": takes<DatalogFunction>(
    "s sub",
    (s, sub) =>
      typeof s === "string" &&
      typeof sub === "string" &&
      s.toLowerCase().includes(sub.toLowerCase()),
  ),
  "my/now": { ...takes<DatalogFunction>("", () => isoAt(NOW)), until: () => NOW + 1000 },
  "my/days-ago": {
    ...takes<DatalogFunction>("n", (n) =>
      typeof n === "number" ? isoAt(NOW - n * DAY_MS) : undefined,
    ),
    until: () => NOW + DAY_MS,
  },
};

export const DIALECT: Dialect = {
  functions: Object.keys(FUNCTIONS),
  listing: { member: ":node/child", place: ":node/child-order" },
};

export const parse = (edn: string): Ir => parseEdn(edn, DIALECT);
export const print = (ir: IrQuery): string => printEdn(ir, DIALECT);

/** What `ir` answers over `facts`. */
export const answered = (facts: Facts, ir: Ir, ...inputs: readonly unknown[]): DatalogAnswer =>
  runProgram(programOf(ir, DIALECT, inputs), { facts, functions: FUNCTIONS }).answer;

/** The rows a query answers over `facts`. */
export const rowsOf = (facts: Facts, edn: string, ...inputs: readonly unknown[]): unknown[][] =>
  answered(facts, parse(edn), ...inputs).rows;
