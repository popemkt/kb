// The language: a query as text, as the IR a host stores and edits, and as the program a run takes.
export { DatalogError } from "./datalog-error.ts";
export { ednFault, readEdn, type Edn } from "./edn.ts";
export { comparisonsWith, formsIn, queryForm } from "./named.ts";
export type { Dialect, Listing } from "./dialect.ts";
export {
  PREDICATES,
  type Clause,
  type Ir,
  type IrQuery,
  type PatternClause,
  type PredicateArg,
  type PredicateClause,
  type Term,
} from "./ir.ts";
export { findColumns, parseEdn } from "./parse.ts";
export { printEdn } from "./print.ts";
export { isCanonicalIr } from "./canonical.ts";
export { alphaEquivalent } from "./alpha.ts";
export { programOf, type Program } from "./program.ts";
export { leavingOut } from "./leaving-out.ts";

// What a host gives a run: the facts of a graph, and functions of its own.
export type { AnyEach, ChangedFact, Facts, OneEach, Relation } from "./facts.ts";
export { distinct, Entity, includes, sameValue, totalOrder, type Value } from "./values.ts";
export { Standing } from "./standing.ts";
export { callForm, takes, type Callables } from "./call.ts";
export type { DatalogFunction, Host, HostFunction } from "./functions.ts";
export { KeptWalks } from "./reach.ts";
export { brokenPromises, type StatedFact } from "./contract.ts";

// A run: its answer, and what a change has to touch for it to be another.
export { runProgram, type DatalogAnswer, type Run } from "./run.ts";
export { touches } from "./read-set.ts";
