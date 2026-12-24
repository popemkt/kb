/**
 * What a clause may call: `[(f arg…)]`, a test, and `[(f arg…) ?out]`, a value.
 *
 * Every function here is total over the graph's values. A call given a value
 * it has no answer for (an order between a number and a text, a substring of
 * a number) answers nothing, so the test does not hold and the value binds
 * nothing. That is what lets the planner run clauses in any order: an answer
 * never depends on which clause met a value first.
 */
import { DatalogError } from "../datalog-error.ts";
import { Entity, sameValue, type Facts, type Value } from "./facts.ts";

/**
 * A function's answer; `undefined` or `null` is none. The parameters it
 * declares are the arguments it cannot do without; one it can is optional
 * by a default or gathered by a rest.
 */
export type DatalogFunction = (...args: Value[]) => Value;

/** Only `false` and no answer are false, as in Clojure: `0` and `""` hold. */
export function holds(v: Value): boolean {
  return v !== false && v !== undefined && v !== null;
}

/**
 * The order of two values: numbers by size, texts and nodes (by id) in code
 * unit order, `false` before `true`, vectors by length and then item by item.
 * Undefined between values of two kinds, which have no order.
 */
function orderOf(a: Value, b: Value): number | undefined {
  if (typeof a === "number" && typeof b === "number")
    return a < b ? -1 : a > b ? 1 : a === b ? 0 : undefined;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  if (a instanceof Entity && b instanceof Entity) return orderOf(a.id, b.id);
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return a.length - b.length;
    for (const [i, item] of a.entries()) {
      const order = orderOf(item, b[i]);
      if (order !== 0) return order;
    }
    return 0;
  }
  return undefined;
}

/** Kinds in the order {@link totalOrder} puts them, so values of two kinds still sort. */
function kindOf(v: Value): number {
  if (typeof v === "boolean") return 0;
  if (typeof v === "number") return 1;
  if (typeof v === "string") return 2;
  return v instanceof Entity ? 3 : 4;
}

/** {@link orderOf}, with values of two kinds ordered by kind: for `min`, `max` and `median`. */
export function totalOrder(a: Value, b: Value): number {
  return orderOf(a, b) ?? kindOf(a) - kindOf(b);
}

/** `(< a b c)`: every neighbouring pair is ordered so. */
function chain(test: (order: number) => boolean): DatalogFunction {
  return (first, ...rest) => {
    let before = first;
    for (const each of rest) {
      const order = orderOf(before, each);
      if (order === undefined || !test(order)) return false;
      before = each;
    }
    return true;
  };
}

const equal: DatalogFunction = (first, ...rest) => rest.every((each) => sameValue(first, each));
const differs: DatalogFunction = (first, ...rest) => !rest.every((each) => sameValue(first, each));

/** A test of two texts, false when either is not one. */
function texts(test: (s: string, sub: string) => boolean): DatalogFunction {
  return (s, sub) => typeof s === "string" && typeof sub === "string" && test(s, sub);
}

/** Arithmetic over numbers, no answer when one of them is not a number. */
function numbers(run: (...ns: number[]) => number | undefined): DatalogFunction {
  return (...args) => {
    const ns: number[] = [];
    for (const arg of args) {
      if (typeof arg !== "number") return undefined;
      ns.push(arg);
    }
    const answer = run(...ns);
    return answer === undefined || Number.isNaN(answer) ? undefined : answer;
  };
}

/** A fold of one or more numbers, as Clojure's variadic `+` or `-`: `alone` is what one number is. */
function folded(
  step: (a: number, b: number) => number,
  alone: (n: number) => number,
): DatalogFunction {
  return numbers((first, ...rest) => {
    return rest.length === 0 ? alone(first) : rest.reduce(step, first);
  });
}

/** A division by zero has no answer. */
function divided(run: (a: number, b: number) => number): DatalogFunction {
  return numbers((a, b) => (b === 0 ? undefined : run(a, b)));
}

/** The extreme of its arguments, by {@link totalOrder}. */
function extreme(sign: 1 | -1): DatalogFunction {
  return (...args) =>
    args.reduce((best, each) => (totalOrder(each, best) * sign > 0 ? each : best), args[0]);
}

/** A value as text: a text as it is, a node by its id, nothing as the empty text. */
function textOf(v: Value): string {
  if (typeof v === "string") return v;
  if (v === undefined || v === null) return "";
  if (Array.isArray(v)) return `[${v.map(textOf).join(" ")}]`;
  if (v instanceof Entity) return v.id;
  return typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v);
}

function sizeOf(v: Value): number | undefined {
  if (typeof v === "string" || Array.isArray(v)) return v.length;
  if (v instanceof Map || v instanceof Set) return v.size;
  return v === undefined || v === null ? 0 : undefined;
}

function itemAt(from: Value, key: Value, otherwise: Value): Value {
  if (Array.isArray(from) || typeof from === "string") {
    return typeof key === "number" ? (from[key] ?? otherwise) : otherwise;
  }
  return from instanceof Map ? (from.get(key) ?? otherwise) : otherwise;
}

function range(from: Value, to?: Value, by: Value = 1): Value {
  const [start, end] = to === undefined ? [0, from] : [from, to];
  if (typeof start !== "number" || typeof end !== "number" || typeof by !== "number" || by === 0) {
    throw new DatalogError("range takes an end: (range n), (range from to) or (range from to by)");
  }
  const length = Math.max(0, Math.ceil((end - start) / by));
  if (length > MAX_RANGE) throw new DatalogError(`range is over ${MAX_RANGE} numbers`);
  return Array.from({ length }, (_, i) => start + i * by);
}

/** The most numbers one `range` answers: an infinite one would never end a run. */
const MAX_RANGE = 100_000;

const integer =
  (test: (n: number) => boolean): DatalogFunction =>
  (n) =>
    typeof n === "number" && Number.isInteger(n) && test(n);

const PURE: Readonly<Record<string, DatalogFunction>> = {
  "=": equal,
  "==": equal,
  "not=": differs,
  "!=": differs,
  "<": chain((order) => order < 0),
  "<=": chain((order) => order <= 0),
  ">": chain((order) => order > 0),
  ">=": chain((order) => order >= 0),
  "+": folded(
    (a, b) => a + b,
    (n) => n,
  ),
  "-": folded(
    (a, b) => a - b,
    (n) => -n,
  ),
  "*": folded(
    (a, b) => a * b,
    (n) => n,
  ),
  "/": divided((a, b) => a / b),
  quot: divided((a, b) => Math.trunc(a / b)),
  rem: divided((a, b) => a % b),
  mod: divided((a, b) => ((a % b) + b) % b),
  inc: numbers((n) => n + 1),
  dec: numbers((n) => n - 1),
  max: extreme(1),
  min: extreme(-1),
  "zero?": (n) => n === 0,
  "pos?": (n) => typeof n === "number" && n > 0,
  "neg?": (n) => typeof n === "number" && n < 0,
  "even?": integer((n) => n % 2 === 0),
  "odd?": integer((n) => n % 2 !== 0),
  compare: orderOf,
  "true?": (v) => v === true,
  "false?": (v) => v === false,
  "nil?": (v) => v === undefined || v === null,
  "some?": (v) => v !== undefined && v !== null,
  not: (v) => !holds(v),
  and: (...args) => args.find((v) => !holds(v)) ?? (args.length === 0 ? true : args.at(-1)),
  or: (...args) => args.find(holds) ?? args.at(-1),
  "identical?": (a, b) => a === b,
  identity: (v) => v,
  ground: (v) => v,
  untuple: (v) => v,
  tuple: (...args) => args,
  vector: (...args) => args,
  list: (...args) => args,
  count: sizeOf,
  range,
  "not-empty": (v) => ((sizeOf(v) ?? 0) > 0 ? v : undefined),
  "empty?": (v) => sizeOf(v) === 0,
  "contains?": (from, key) =>
    from instanceof Map || from instanceof Set
      ? from.has(key)
      : Array.isArray(from) && typeof key === "number" && key >= 0 && key < from.length,
  get: itemAt,
  str: (...args) => args.map(textOf).join(""),
  subs: (s, start, end) =>
    typeof s === "string" && typeof start === "number"
      ? s.slice(start, typeof end === "number" ? end : undefined)
      : undefined,
  "clojure.string/blank?": (s) => typeof s === "string" && s.trim() === "",
  "clojure.string/includes?": texts((s, sub) => s.includes(sub)),
  "clojure.string/starts-with?": texts((s, sub) => s.startsWith(sub)),
  "clojure.string/ends-with?": texts((s, sub) => s.endsWith(sub)),
  "clojure.string/lower-case": (s) => (typeof s === "string" ? s.toLowerCase() : undefined),
  "clojure.string/upper-case": (s) => (typeof s === "string" ? s.toUpperCase() : undefined),
  "clojure.string/trim": (s) => (typeof s === "string" ? s.trim() : undefined),
  "re-pattern": (pattern) => regexOf(pattern),
  "re-find": (pattern, s) => matched(pattern, s, false),
  "re-matches": (pattern, s) => matched(pattern, s, true),
};

function regexOf(pattern: Value): RegExp {
  if (pattern instanceof RegExp) return pattern;
  if (typeof pattern !== "string") throw new DatalogError('a pattern is a text: (re-pattern "…")');
  try {
    // Flags may be written in the pattern, as in Clojure: `(?i)step`.
    const [, flags = "", source = ""] = /^(?:\(\?([a-z]+)\))?([\s\S]*)$/.exec(pattern) ?? [];
    return new RegExp(source, flags);
  } catch (error) {
    throw new DatalogError(error instanceof Error ? error.message : String(error));
  }
}

/** The match, or the vector of the match and its groups when the pattern has groups. */
function matched(pattern: Value, s: Value, whole: boolean): Value {
  if (typeof s !== "string") return undefined;
  const found = regexOf(pattern).exec(s);
  if (found === null || (whole && found[0].length !== s.length)) return undefined;
  return found.length === 1 ? found[0] : [...found];
}

/** One value of an attribute that may hold several: the least, so the answer is one answer. */
function oneOf(values: readonly Value[]): Value {
  return values.length < 2 ? values[0] : values.reduce((a, b) => (totalOrder(b, a) < 0 ? b : a));
}

/** The values of `attr` that `e` holds; none for what is no node. */
function valuesOf(facts: Facts, e: Value, attr: Value): readonly Value[] {
  return e instanceof Entity && typeof attr === "string" ? facts.relation(attr).of(e) : [];
}

/** The functions that read the graph: written with `$` first, then a node, then attributes. */
const READING: Readonly<Record<string, (facts: Facts) => DatalogFunction>> = {
  "missing?": (facts) => (_graph, e, attr) => valuesOf(facts, e, attr).length === 0,
  "get-else": (facts) => (_graph, e, attr, otherwise) =>
    oneOf(valuesOf(facts, e, attr)) ?? otherwise,
  "get-some":
    (facts) =>
    (_graph, e, ...attrs) => {
      for (const attr of attrs) {
        const value = oneOf(valuesOf(facts, e, attr));
        if (value !== undefined) return [attr, value];
      }
      return undefined;
    },
};

/** Whether `name` reads the graph, of the node it is given second. */
export function readsGraph(name: string): boolean {
  return Object.hasOwn(READING, name);
}

/** The function of values alone named `name`, or undefined when there is none. */
export function pureFunction(name: string): DatalogFunction | undefined {
  return Object.hasOwn(PURE, name) ? PURE[name] : undefined;
}

/** The function named `name` over `facts`, or undefined when there is none. `kb/` names are the run's (`kbFunctions`). */
export function functionNamed(name: string, facts: Facts): DatalogFunction | undefined {
  return readsGraph(name) ? READING[name]?.(facts) : pureFunction(name);
}
