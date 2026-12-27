/**
 * The IR's canonical domain: the `IrQuery` values `parseEdn` can produce.
 * A value outside it is a well-typed IR no EDN text reads as (a `children`
 * clause beside the patterns it collapses from, a number the reader cannot
 * read back), so no printer could round-trip it. The round-trip properties range over this
 * domain, and their generator produces only values in it.
 */
import { mayCall, type Dialect } from "./dialect.ts";
import { isKeywordText, isReadableNumber, isSymbolText } from "./edn.ts";
import type {
  Clause,
  PredicateClause,
  ReachClause,
  FindPos,
  IrQuery,
  PredicateArg,
  PullSpec,
  Term,
} from "./ir.ts";

/** Whether `ir` is a value `parseEdn` produces of `dialect` (above). */
export function isCanonicalIr(ir: IrQuery, dialect: Dialect): boolean {
  return (
    ir.find.length > 0 &&
    ir.find.every(isCanonicalFindPos) &&
    (ir.in === undefined || (ir.in.length > 0 && ir.in.every(isInSlot))) &&
    ir.where.length > 0 &&
    isCanonicalConjunction(ir.where, dialect)
  );
}

/** `?name` reads back as the variable `name`. */
function isVarName(name: string): boolean {
  return isSymbolText(`?${name}`);
}

function isInSlot(slot: string): boolean {
  return slot === "%" || isVarName(slot);
}

function isCanonicalFindPos(pos: FindPos): boolean {
  if (pos.kind === "pull") return isVarName(pos.of) && isCanonicalPull(pos.pattern);
  if (pos.kind === "aggregate") return isVarName(pos.of);
  return isVarName(pos.name);
}

function isCanonicalPull(pattern: PullSpec): boolean {
  return pattern.every((el) =>
    typeof el === "string"
      ? isKeywordText(el)
      : Object.entries(el).every(
          ([attr, nested]) => isKeywordText(attr) && isCanonicalPull(nested),
        ),
  );
}

function isCanonicalTerm(term: Term): boolean {
  if (term.t === "var") return isVarName(term.name);
  if (term.t === "num") return isReadableNumber(term.value);
  return true;
}

/** The list heads that are clauses of their own, so no rule call can be named one. */
const CLAUSE_HEADS = new Set(["and", "or", "or-join", "not", "not-join"]);

/** A rule name the reader reads as a symbol, and not a variable or a clause head. */
function isRuleName(name: string): boolean {
  return isSymbolText(name) && !name.startsWith("?") && !CLAUSE_HEADS.has(name);
}

function isCanonicalArg(arg: PredicateArg): boolean {
  if (arg.t === "src") return true;
  if (arg.t === "attr") return isKeywordText(arg.value);
  return isCanonicalTerm(arg);
}

const isJoin = (join: readonly string[] | undefined) => join === undefined || join.every(isVarName);

function isCanonicalReach(clause: ReachClause): boolean {
  return (
    isVarName(clause.from) &&
    isVarName(clause.to) &&
    isKeywordText(clause.edge) &&
    (clause.maxHops === undefined || (Number.isSafeInteger(clause.maxHops) && clause.maxHops >= 1))
  );
}

function isCanonicalPredicate(clause: PredicateClause, dialect: Dialect): boolean {
  return (
    mayCall(clause.fn, dialect) &&
    clause.args.every(isCanonicalArg) &&
    (clause.bind === undefined || isVarName(clause.bind))
  );
}

function isCanonicalClause(clause: Clause, dialect: Dialect): boolean {
  switch (clause.kind) {
    case "pattern":
      return (
        isVarName(clause.entity) && isKeywordText(clause.attr) && isCanonicalTerm(clause.value)
      );
    case "children":
      return isVarName(clause.parent) && isVarName(clause.child) && isVarName(clause.order);
    case "reach":
      return isCanonicalReach(clause);
    case "rule":
      return isRuleName(clause.name) && clause.args.every(isCanonicalTerm);
    case "predicate":
      return isCanonicalPredicate(clause, dialect);
    case "or":
      return (
        isJoin(clause.join) &&
        clause.branches.length > 0 &&
        clause.branches.every((b) => b.length > 0 && isCanonicalConjunction(b, dialect))
      );
    case "not":
      return (
        isJoin(clause.join) &&
        clause.clauses.length > 0 &&
        isCanonicalConjunction(clause.clauses, dialect)
      );
    default: {
      const _exhaustive: never = clause;
      return _exhaustive;
    }
  }
}

/**
 * One conjunction's clauses. The written form of `children` is two patterns
 * the parser collapses, so a conjunction holding `children` for a parent
 * holds no pattern of that parent over a variable by either attribute of the
 * dialect's listing, and at most one `children` per parent; and no entity has
 * a pattern over a variable by both, which would have collapsed.
 */
function isCanonicalConjunction(clauses: readonly Clause[], dialect: Dialect): boolean {
  if (!clauses.every((clause) => isCanonicalClause(clause, dialect))) return false;
  const parents = clauses.flatMap((c) => (c.kind === "children" ? [c.parent] : []));
  if (new Set(parents).size !== parents.length) return false;
  const over = (attr: string) =>
    new Set(
      clauses.flatMap((c) =>
        c.kind === "pattern" && c.value.t === "var" && c.attr === attr ? [c.entity] : [],
      ),
    );
  const child = over(dialect.listing.member);
  const order = over(dialect.listing.place);
  return (
    parents.every((p) => !child.has(p) && !order.has(p)) && [...child].every((e) => !order.has(e))
  );
}
