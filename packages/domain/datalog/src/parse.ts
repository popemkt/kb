import { DatalogError } from "./datalog-error.ts";
import { mayCall, type Dialect, type Listing } from "./dialect.ts";
import { readEdn, type Edn } from "./edn.ts";
import type {
  Clause,
  FindPos,
  Ir,
  IrQuery,
  PatternClause,
  PredicateArg,
  PredicateClause,
  PullSpec,
  ReachClause,
  Term,
} from "./ir.ts";

/**
 * Parse stored-form EDN into the IR. The subset is `:find` / `:in` / `:where`
 * over pattern clauses (`_` as a value), rule calls, `(reach …)`, calls to
 * what `dialect` allows (`mayCall`), `or`/`or-join`/`not`/`not-join` over the same clauses,
 * `count`/`collect`/`pull`, and the child cartesian which collapses to
 * `children` (DESIGN.md → Query layer). Anything else is
 * `{ kind: "raw" }`. A malformed `reach` in a query that is otherwise in the
 * subset throws `DatalogError`.
 */
export function parseEdn(edn: string, dialect: Dialect): Ir {
  const value = readEdn(edn);
  return (value === null ? null : queryFromEdn(value, dialect)) ?? { kind: "raw", edn };
}

/** The sections that name a row's values: three spellings of one thing. */
export const KEYS = [":keys", ":strs", ":syms"];

/**
 * The names of a query's `:find` columns, in order: `?status` is `status`,
 * an aggregate or a pull is its function and its variable (`(count ?n)` is
 * `count_n`), and a name taken already gets `_2`, `_3`, …. Unlike
 * {@link parseEdn} this reads the `:find` section only, so a query outside the
 * IR subset (`or`, predicates) is still named. Null when the query is not one
 * EDN vector, or its result is not rows (a scalar `?x .` or a collection
 * `[?x ...]`), or `:keys` or its like already names them.
 */
export function findColumns(edn: string): readonly string[] | null {
  const value = readEdn(edn);
  if (value?.k !== "vec") return null;
  const start = value.v.findIndex((item) => item.k === "kw" && item.v === ":find");
  if (start < 0 || value.v.some((item) => item.k === "kw" && KEYS.includes(item.v))) return null;
  const end = value.v.findIndex((item, i) => i > start && item.k === "kw");
  const find = value.v.slice(start + 1, end < 0 ? undefined : end);
  const names = find.map(columnName);
  if (names.length === 0 || names.some((name) => name === null)) return null;
  const taken = new Map<string, number>();
  return names.map((name) => {
    const base = name ?? "";
    const seen = (taken.get(base) ?? 0) + 1;
    taken.set(base, seen);
    return seen === 1 ? base : `${base}_${seen}`;
  });
}

/**
 * The variable a `:find` element is of, written with its `?`, or null when it
 * has none (`.`, `...`): a pull is of its first, an aggregate of its last, as
 * the other of either may be an input.
 */
export function foundVariable(item: Edn): string | null {
  const forms = item.k === "list" ? item.v : [item];
  const [op] = forms;
  const isPull = op?.k === "sym" && op.v === "pull";
  const variables = forms.flatMap((form) =>
    form.k === "sym" && form.v.startsWith("?") && form.v.length > 1 ? [form.v] : [],
  );
  return (isPull ? variables[0] : variables.at(-1)) ?? null;
}

/** One `:find` element's column name, or null when it is no column (`.`, `...`, a tuple). */
function columnName(item: Edn): string | null {
  const variable = foundVariable(item)?.slice(1);
  if (variable === undefined || item.k !== "list") return variable ?? null;
  const [op] = item.v;
  return op?.k === "sym" ? `${op.v}_${variable}` : null;
}

type Sections = { find: Edn[]; in?: string[]; where: Edn[] };

function sectionMode(kw: string): "find" | "in" | "where" | null {
  if (kw === ":find") return "find";
  if (kw === ":in") return "in";
  if (kw === ":where") return "where";
  return null;
}

function splitSections(items: Edn[]): Sections | null {
  let mode: "find" | "in" | "where" | null = null;
  const find: Edn[] = [];
  const inSlots: string[] = [];
  const where: Edn[] = [];
  for (const item of items) {
    if (item.k === "kw") {
      const next = sectionMode(item.v);
      if (next !== null) {
        mode = next;
        continue;
      }
      return null;
    }
    if (mode === "find") find.push(item);
    else if (mode === "in") {
      const slot = inSlot(item);
      if (slot === null || inSlots.includes(slot)) return null;
      inSlots.push(slot);
    } else if (mode === "where") where.push(item);
    else return null;
  }
  if (find.length === 0 || where.length === 0) return null;
  const inputs = inSlots.filter((slot) => slot !== "$");
  return { find, in: inputs.length > 0 ? inputs : undefined, where };
}

function inSlot(item: Edn): string | null {
  if (item.k === "sym" && item.v === "$") return "$";
  if (item.k === "sym" && item.v === "%") return "%";
  if (item.k === "sym" && item.v.startsWith("?")) return item.v.slice(1);
  return null;
}

function findPosFromEdn(item: Edn): FindPos | null {
  if (item.k === "sym" && item.v.startsWith("?")) {
    return { kind: "var", name: item.v.slice(1) };
  }
  if (item.k !== "list" || item.v.length < 2) return null;
  const [op, of, pattern] = item.v;
  if (op?.k !== "sym" || of?.k !== "sym" || !of.v.startsWith("?")) return null;
  const name = of.v.slice(1);
  if (op.v === "count" || op.v === "collect") {
    return { kind: "aggregate", op: op.v, of: name };
  }
  if (op.v === "pull" && pattern !== undefined) {
    const pull = pullFromEdn(pattern);
    if (pull === null) return null;
    return { kind: "pull", of: name, pattern: pull };
  }
  return null;
}

function pullFromEdn(item: Edn): PullSpec | null {
  if (item.k === "vec") {
    const out: PullSpec = [];
    for (const el of item.v) {
      const one = pullElem(el);
      if (one === null) return null;
      out.push(one);
    }
    return out;
  }
  return null;
}

function pullElem(el: Edn): PullSpec[number] | null {
  if (el.k === "kw") return el.v;
  if (el.k !== "map") return null;
  const rec: { [attr: string]: PullSpec } = {};
  for (const [k, v] of el.v) {
    if (k.k !== "kw") return null;
    const nested = pullFromEdn(v);
    if (nested === null) return null;
    rec[k.v] = nested;
  }
  return rec;
}

function queryFromEdn(value: Edn, dialect: Dialect): IrQuery | null {
  if (value.k !== "vec") return null;
  const sections = splitSections(value.v);
  if (sections === null) return null;
  const find = sections.find.map(findPosFromEdn);
  if (find.some((p) => p === null)) return null;
  const reading: Reading = { dialect, misuses: [] };
  const where = conjunctionFromEdn(sections.where, reading);
  if (where === null) return null;
  const [misused] = reading.misuses;
  if (misused !== undefined) throw new DatalogError(misused);
  return {
    kind: "query",
    find: find.filter((p): p is FindPos => p !== null),
    ...(sections.in !== undefined && sections.in.length > 0 ? { in: sections.in } : {}),
    where,
  };
}

/** What a query's clauses are read by. */
interface Reading {
  readonly dialect: Dialect;
  /**
   * What is wrong in each `reach` form that is one but malformed, raised as a
   * `DatalogError` only once the rest of the query is known to be in the
   * subset: a query that goes raw anyway is raw, malformed reach included.
   */
  readonly misuses: string[];
}

/** A clause recorded in {@link Reading.misuses}. */
const MISUSED = { kind: "misused" } as const;

type Parsed = Clause | typeof MISUSED | null;

/**
 * One conjunction's clauses (the top level, an `or` branch, a `not`), with
 * the child cartesian collapsed to `children` within it; null when they are
 * outside the subset.
 */
function conjunctionFromEdn(items: readonly Edn[], reading: Reading): Clause[] | null {
  const out: Clause[] = [];
  for (const item of items) {
    const clause = clauseFromEdn(item, reading);
    if (clause === null) return null;
    if (clause.kind !== "misused") out.push(clause);
  }
  return collapseChildOrder(out, reading.dialect.listing);
}

/** One clause of the subset; null for any other, which leaves the whole query raw, and the engine runs a raw query as it is. */
function clauseFromEdn(item: Edn, reading: Reading): Parsed {
  if (item.k === "vec") {
    return item.v[0]?.k === "list"
      ? predicateFromEdn(item.v, reading.dialect)
      : patternFromEdn(item.v);
  }
  if (item.k !== "list") return null;
  const [head, ...rest] = item.v;
  if (head?.k !== "sym") return null;
  if (head.v === "or" || head.v === "or-join") return orFromEdn(head.v, rest, reading);
  if (head.v === "not" || head.v === "not-join") return notFromEdn(head.v, rest, reading);
  if (head.v === "and") return null;
  const reach = reachFromEdn(item.v);
  if (typeof reach === "string") {
    reading.misuses.push(reach);
    return MISUSED;
  }
  return reach ?? ruleFromEdn(item.v);
}

/** `[?a ?b]` of a `-join` form as variable names; null when it is anything else. */
function joinFromEdn(item: Edn | undefined): string[] | null {
  if (item?.k !== "vec") return null;
  const names = item.v.map((v) => (v.k === "sym" && v.v.startsWith("?") ? v.v.slice(1) : null));
  return names.every((n) => n !== null) ? names : null;
}

/** The join vector a `-join` head takes, and the forms after it; a plain head has neither. */
function joined(
  joinHead: boolean,
  rest: readonly Edn[],
): { join?: string[]; forms: readonly Edn[] } | null {
  if (!joinHead) return { forms: rest };
  const join = joinFromEdn(rest[0]);
  return join === null ? null : { join, forms: rest.slice(1) };
}

function orFromEdn(head: string, rest: readonly Edn[], reading: Reading): Clause | null {
  const split = joined(head === "or-join", rest);
  if (split === null || split.forms.length === 0) return null;
  const branches: Clause[][] = [];
  for (const form of split.forms) {
    const isAnd = form.k === "list" && form.v[0]?.k === "sym" && form.v[0].v === "and";
    const items = isAnd ? form.v.slice(1) : [form];
    if (items.length === 0) return null;
    const branch = conjunctionFromEdn(items, reading);
    if (branch === null) return null;
    branches.push(branch);
  }
  return { kind: "or", ...(split.join === undefined ? {} : { join: split.join }), branches };
}

function notFromEdn(head: string, rest: readonly Edn[], reading: Reading): Clause | null {
  const split = joined(head === "not-join", rest);
  if (split === null || split.forms.length === 0) return null;
  const clauses = conjunctionFromEdn(split.forms, reading);
  if (clauses === null) return null;
  return { kind: "not", ...(split.join === undefined ? {} : { join: split.join }), clauses };
}

/** `[(f arg…)]` or `[(f arg…) ?out]` over a function `dialect` allows; null for any other. */
function predicateFromEdn(parts: Edn[], dialect: Dialect): PredicateClause | null {
  const [call, out, ...rest] = parts;
  if (call?.k !== "list" || rest.length > 0) return null;
  const [fn, ...argForms] = call.v;
  if (fn?.k !== "sym" || !mayCall(fn.v, dialect)) return null;
  const args = argForms.map(predicateArgFromEdn);
  if (!args.every((a) => a !== null)) return null;
  if (out === undefined) return { kind: "predicate", fn: fn.v, args };
  if (out.k !== "sym" || !out.v.startsWith("?")) return null;
  return { kind: "predicate", fn: fn.v, args, bind: out.v.slice(1) };
}

function predicateArgFromEdn(item: Edn): PredicateArg | null {
  if (item.k === "sym" && item.v === "$") return { t: "src" };
  if (item.k === "kw") return { t: "attr", value: item.v };
  const term = termFromEdn(item);
  return term === null || term.t === "blank" ? null : term;
}

/**
 * `(reach ?from <edge> ?to)` / `(reach ?from <edge> ?to <max>)` — DESIGN.md →
 * Query layer. A list headed `reach` with a keyword in the edge slot is this
 * form, so a malformed one is the message naming what is wrong rather than
 * null; the caller records it (`MISUSED`). Without the keyword the list is an
 * ordinary rule call.
 */
export function reachFromEdn(parts: readonly Edn[]): ReachClause | string | null {
  const [name, from, edge, to, max, ...rest] = parts;
  if (name?.k !== "sym" || name.v !== "reach" || edge?.k !== "kw") return null;
  const form = "(reach ?from <edge> ?to [max])";
  if (from?.k !== "sym" || !from.v.startsWith("?")) {
    return `reach: ?from must be a variable in ${form}`;
  }
  if (to?.k !== "sym" || !to.v.startsWith("?")) {
    return `reach: ?to must be a variable in ${form}`;
  }
  if (rest.length > 0) return `reach takes at most 4 arguments: ${form}`;
  const clause: ReachClause = {
    kind: "reach",
    from: from.v.slice(1),
    to: to.v.slice(1),
    edge: edge.v,
  };
  if (max === undefined) return clause;
  if (max.k !== "num" || !Number.isInteger(max.v) || max.v < 1) {
    return `reach: max must be a positive integer in ${form}`;
  }
  return { ...clause, maxHops: max.v };
}

function patternFromEdn(parts: Edn[]): PatternClause | null {
  if (parts.length !== 3) return null;
  const [e, a, v] = parts;
  if (e?.k !== "sym" || !e.v.startsWith("?")) return null;
  if (a?.k !== "kw") return null;
  const value = termFromEdn(v);
  if (value === null) return null;
  return { kind: "pattern", entity: e.v.slice(1), attr: a.v, value };
}

function ruleFromEdn(parts: Edn[]): Clause | null {
  const [name, ...args] = parts;
  if (name?.k !== "sym" || name.v.startsWith("?")) return null;
  const terms: Term[] = [];
  for (const a of args) {
    const t = termFromEdn(a);
    if (t === null) return null;
    terms.push(t);
  }
  return { kind: "rule", name: name.v, args: terms };
}

function termFromEdn(item: Edn | undefined): Term | null {
  if (item === undefined) return null;
  if (item.k === "sym" && item.v === "_") return { t: "blank" };
  if (item.k === "sym" && item.v.startsWith("?")) return { t: "var", name: item.v.slice(1) };
  if (item.k === "str") return { t: "str", value: item.v };
  if (item.k === "num") return { t: "num", value: item.v };
  if (item.k === "bool") return { t: "bool", value: item.v };
  return null;
}

/** The variables `where` reads `attr` of each node into, by the node's. */
function readInto(where: readonly Clause[], attr: string): ReadonlyMap<string, readonly string[]> {
  const found = new Map<string, readonly string[]>();
  for (const c of where) {
    if (c.kind !== "pattern" || c.attr !== attr || c.value.t !== "var") continue;
    found.set(c.entity, [...(found.get(c.entity) ?? []), c.value.name]);
  }
  return found;
}

/**
 * `[?p <member> ?c]` beside `[?p <place> ?o]` as the one `children` clause
 * they are; null where a parent's children, or its order, go into two
 * variables, which is more than that clause can say.
 */
function collapseChildOrder(where: readonly Clause[], { member, place }: Listing): Clause[] | null {
  const children = readInto(where, member);
  const orders = readInto(where, place);
  const out: Clause[] = [];
  for (const c of where) {
    const read =
      c.kind === "pattern" && c.value.t === "var" && (c.attr === member || c.attr === place);
    const [child, ...others] = read ? (children.get(c.entity) ?? []) : [];
    const [order, ...more] = read ? (orders.get(c.entity) ?? []) : [];
    if (!read || child === undefined || order === undefined) out.push(c);
    else if (others.length + more.length > 0) return null;
    else if (c.attr === member) out.push({ kind: "children", parent: c.entity, child, order });
  }
  return out;
}
