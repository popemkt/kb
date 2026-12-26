/**
 * A query as data — JSON-serialisable, covering the stored-query subset
 * (DESIGN.md → Query layer). Anything outside the subset is `{ kind: "raw" }`.
 */

export type Term =
  | { t: "var"; name: string }
  | { t: "str"; value: string }
  | { t: "num"; value: number }
  | { t: "bool"; value: boolean }
  /** `_`: matches anything, binds nothing. */
  | { t: "blank" };

/** Attribute as an EDN keyword, e.g. `:node/id` or `:f/sys.f.type`. */
type Attr = string;

export type PatternClause = {
  kind: "pattern";
  entity: string;
  attr: Attr;
  value: Term;
};

/**
 * The ordered-children idiom, written as a pattern over each attribute of
 * the dialect's `Listing`, `[?parent :node/child ?child] [?parent
 * :node/child-order ?order]` where those are the two: one row per child, not
 * the cartesian join the two patterns are. `order` is the variable the
 * written form names, kept so the clause prints back as written; the
 * projection does not bind it (in the written form it ranges over every
 * position, not the child's), so a find naming it has no column
 * (`programOf`). It collapses in any conjunction: the top level, an `or`
 * branch, a `not`.
 */
type ChildrenClause = {
  kind: "children";
  parent: string;
  child: string;
  order: string;
};

/**
 * Transitive closure of `edge` from `from` to `to`: 1..∞ hops, or 1..`maxHops`.
 * Surface form and semantics: DESIGN.md → Query layer.
 */
export type ReachClause = {
  kind: "reach";
  from: string;
  to: string;
  edge: Attr;
  maxHops?: number;
};

type RuleCallClause = {
  kind: "rule";
  name: string;
  args: Term[];
};

/**
 * The engine's functions a `[(f arg…)]` clause may call, beside its host's
 * (`Dialect`): a closed set, so the IR is a language of its own and not any
 * Clojure. A call to anything else keeps the query `raw`.
 */
export const PREDICATES = [
  "=",
  "not=",
  "<",
  "<=",
  ">",
  ">=",
  "clojure.string/includes?",
  "clojure.string/starts-with?",
  "clojure.string/ends-with?",
  "missing?",
] as const;

/**
 * A predicate's argument: a term other than `_`, the default source `$`
 * (written `$`, as `missing?` takes it first), or an attribute keyword (as
 * `missing?` takes it last).
 */
export type PredicateArg =
  | Exclude<Term, { t: "blank" }>
  | { t: "src" }
  | { t: "attr"; value: Attr };

/** `[(f arg…)]`, a test, or `[(f arg…) ?out]`, a function whose value binds `?out`. */
export type PredicateClause = {
  kind: "predicate";
  fn: string;
  args: PredicateArg[];
  bind?: string;
};

/**
 * `(or …)` / `(or-join [?v…] …)`: any of its branches holds. Each branch is a
 * conjunction, written `(and …)` when it is more than one form and bare when
 * it is one.
 */
type OrClause = { kind: "or"; join?: string[]; branches: Clause[][] };

/** `(not …)` / `(not-join [?v…] …)`: its clauses, together, do not hold. */
type NotClause = { kind: "not"; join?: string[]; clauses: Clause[] };

export type Clause =
  | PatternClause
  | ChildrenClause
  | ReachClause
  | RuleCallClause
  | PredicateClause
  | OrClause
  | NotClause;

export type PullSpec = Array<string | { [attr: string]: PullSpec }>;

export type FindPos =
  | { kind: "var"; name: string }
  | { kind: "aggregate"; op: "count" | "collect"; of: string }
  | { kind: "pull"; of: string; pattern: PullSpec };

export type IrQuery = {
  kind: "query";
  /** The `:find` spec as written, in order. */
  find: FindPos[];
  /** Extra `:in` slots after `$` (`%` and `?vars`). */
  in?: string[];
  where: Clause[];
};

type IrRaw = {
  kind: "raw";
  edn: string;
};

export type Ir = IrQuery | IrRaw;
