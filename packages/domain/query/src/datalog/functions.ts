/**
 * What a clause may call: `[(f arg…)]`, a test, and `[(f arg…) ?out]`, a value.
 *
 * Every function here is total over the graph's values. A call given a value
 * it has no answer for (an order between a number and a text, a substring of
 * a number) answers nothing, so the test does not hold and the value binds
 * nothing. That is what lets the planner run clauses in any order: an answer
 * never depends on which clause met a value first.
 */
import { own } from "@kb/model";
import { DatalogError } from "../datalog-error.ts";
import { takes, type Callable, type Callables } from "../ir/call.ts";
import { writeEdn } from "../ir/edn.ts";
import {
  distinct,
  Entity,
  isCollection,
  itemsOf,
  keyIn,
  mapOf,
  sameValue,
  type Facts,
  type Value,
} from "./facts.ts";
import { ONE_ANSWER, unknownName } from "./unknown-name.ts";

/** A function's answer; `undefined` or `null` is none. */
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
function chain(test: (order: number) => boolean): Callable<DatalogFunction> {
  return takes("x more…", (first, ...rest) => {
    let before = first;
    for (const each of rest) {
      const order = orderOf(before, each);
      if (order === undefined || !test(order)) return false;
      before = each;
    }
    return true;
  });
}

/** `(= a b c)`: whether they are all one value `is` what is asked. */
function agree(is: boolean): Callable<DatalogFunction> {
  return takes("x more…", (first, ...rest) => {
    return rest.every((each) => sameValue(first, each)) === is;
  });
}

/** A test of two texts, false when either is not one. */
function texts(test: (s: string, sub: string) => boolean): Callable<DatalogFunction> {
  return takes("s sub", (s, sub) => {
    return typeof s === "string" && typeof sub === "string" && test(s, sub);
  });
}

/** What is made of a text, and no answer of anything else. */
function text(run: (s: string) => Value): Callable<DatalogFunction> {
  return takes("s", (s) => (typeof s === "string" ? run(s) : undefined));
}

/** A test of a number, false when it is not one. */
function number(test: (n: number) => boolean): Callable<DatalogFunction> {
  return takes("n", (n) => typeof n === "number" && test(n));
}

/**
 * Arithmetic over numbers: no answer when one of them is not a number, or
 * when what comes of them is none, as of a division by zero.
 */
function numbers(args: string, run: (...ns: number[]) => number): Callable<DatalogFunction> {
  return takes(args, (...given) => {
    const ns: number[] = [];
    for (const each of given) {
      if (typeof each !== "number") return undefined;
      ns.push(each);
    }
    const answer = run(...ns);
    return Number.isFinite(answer) ? answer : undefined;
  });
}

/** `(- a b c)`: the first, less each of the rest in turn; one alone is taken from `unit`, as `(- n)` is from 0. */
function lessened(step: (a: number, b: number) => number, unit: number): Callable<DatalogFunction> {
  return numbers("n more…", (first, ...rest) =>
    rest.length === 0 ? step(unit, first) : rest.reduce(step, first),
  );
}

/** The extreme of its arguments, by {@link totalOrder}. */
function extreme(sign: 1 | -1): DatalogFunction {
  return (...args) =>
    args.reduce((best, each) => (totalOrder(each, best) * sign > 0 ? each : best), args[0]);
}

/** A value as `str` has it: a text as it is, a node by its id, nothing as the empty text, and any other as EDN writes it. */
export function textOf(v: Value): string {
  if (v === undefined || v === null) return "";
  return written(v, isCollection(v));
}

/** A value as EDN writes it, a node by its id, and every text in it `quoted` or as it is. */
function written(v: Value, quoted: boolean): string {
  const each = (item: Value): string => written(item, quoted);
  if (v instanceof Entity) return each(v.id);
  if (typeof v === "string") return quoted ? writeEdn({ k: "str", v }) : v;
  if (v === undefined || v === null) return "nil";
  if (Array.isArray(v)) return `[${v.map(each).join(" ")}]`;
  if (v instanceof Set) return `#{${Array.from(v, each).join(" ")}}`;
  if (v instanceof Map)
    return `{${Array.from(v, ([key, item]) => `${each(key)} ${each(item)}`).join(", ")}}`;
  if (v instanceof RegExp) return v.flags === "" ? v.source : `(?${v.flags})${v.source}`;
  // Else a number, a boolean, or an object a caller gave as an input.
  return JSON.stringify(v);
}

/** Its arguments as {@link written} has them, a space between. */
function printed(quoted: boolean): Callable<DatalogFunction> {
  return takes("x…", (...args) => args.map((v) => written(v, quoted)).join(" "));
}

/** `(keyword name)` and `(keyword ns name)`; a keyword here is its text, `:ns/name`. */
function keywordOf(...parts: Value[]): string | undefined {
  if (!parts.every((part) => typeof part === "string")) return undefined;
  const name = parts.join("/");
  return name.startsWith(":") ? name : `:${name}`;
}

function sizeOf(v: Value): number | undefined {
  if (typeof v === "string" || Array.isArray(v)) return v.length;
  if (v instanceof Map || v instanceof Set) return v.size;
  return v === undefined || v === null ? 0 : undefined;
}

/** What `from` holds at `key`, alone in a list, or an empty one: at a place in a text or a vector, as itself in a set, under a key of a map. */
function heldAt(from: Value, key: Value): readonly Value[] {
  if (from instanceof Set || from instanceof Map) {
    const kept = keyIn(from, key);
    if (!from.has(kept)) return [];
    return [from instanceof Map ? from.get(kept) : kept];
  }
  if (typeof from !== "string" && !Array.isArray(from)) return [];
  const held = Number.isInteger(key) && isPlace(key) && key < from.length;
  return held ? [from[key]] : [];
}

/** A place in a text, or one past its end; none is before its start. */
function isPlace(v: Value): v is number {
  return typeof v === "number" && v >= 0;
}

function range(from: Value, to?: Value, by: Value = 1): Value {
  const [start, end] = to === undefined ? [0, from] : [from, to];
  if (typeof start !== "number" || typeof end !== "number" || typeof by !== "number" || by === 0) {
    throw new DatalogError("range is over numbers, by a step that is not 0");
  }
  const length = Math.max(0, Math.ceil((end - start) / by));
  if (length > MAX_RANGE) throw new DatalogError(`range is over ${MAX_RANGE} numbers`);
  return Array.from({ length }, (_, i) => start + i * by);
}

/** The most numbers one `range` answers: an infinite one would never end a run. */
const MAX_RANGE = 100_000;

/** The first of `args` that settles it, as `and` and `or` read them, or else the last. */
function settled(args: readonly Value[], settles: (v: Value) => boolean): Value {
  return args.at(args.findIndex(settles));
}

/** The functions of values alone. */
export const PURE: Callables<DatalogFunction> = {
  "=": agree(true),
  "==": agree(true),
  "not=": agree(false),
  "!=": agree(false),
  "<": chain((order) => order < 0),
  "<=": chain((order) => order <= 0),
  ">": chain((order) => order > 0),
  ">=": chain((order) => order >= 0),
  compare: takes("a b", orderOf),
  "identical?": takes("a b", sameValue),
  "+": numbers("n…", (...ns) => ns.reduce((a, b) => a + b, 0)),
  "-": lessened((a, b) => a - b, 0),
  "*": numbers("n…", (...ns) => ns.reduce((a, b) => a * b, 1)),
  "/": lessened((a, b) => a / b, 1),
  quot: numbers("n by", (n, by) => Math.trunc(n / by)),
  rem: numbers("n by", (n, by) => n % by),
  mod: numbers("n by", (n, by) => ((n % by) + by) % by),
  inc: numbers("n", (n) => n + 1),
  dec: numbers("n", (n) => n - 1),
  max: takes("x more…", extreme(1)),
  min: takes("x more…", extreme(-1)),
  range: takes("[start] end [step]", range),
  "zero?": number((n) => n === 0),
  "pos?": number((n) => n > 0),
  "neg?": number((n) => n < 0),
  "even?": number((n) => n % 2 === 0),
  "odd?": number((n) => Math.abs(n % 2) === 1),
  "true?": takes("x", (v) => v === true),
  "false?": takes("x", (v) => v === false),
  "nil?": takes("x", (v) => v === undefined || v === null),
  "some?": takes("x", (v) => v !== undefined && v !== null),
  not: takes("x", (v) => !holds(v)),
  and: takes("x…", (...args) => args.length === 0 || settled(args, (v) => !holds(v))),
  or: takes("x…", (...args) => settled(args, holds)),
  identity: takes("x", (v) => v),
  ground: takes("x", (v) => v),
  untuple: takes("xs", (v) => v),
  keyword: takes("[ns] name", keywordOf),
  // A keyword's name is what follows its first slash, or its colon when it has none.
  name: text((s) => (s.startsWith(":") ? s.slice(s.indexOf("/") + 1 || 1) : s)),
  namespace: text((s) => /^:([^/]+)\//.exec(s)?.[1]),
  tuple: takes("x…", (...args) => args),
  vector: takes("x…", (...args) => args),
  list: takes("x…", (...args) => args),
  set: takes("xs", (v) => {
    if (sizeOf(v) === undefined) return undefined;
    return new Set(typeof v === "string" ? v : distinct(itemsOf(v)));
  }),
  "hash-map": takes("[key value]…", (...args) =>
    mapOf(Array.from({ length: args.length / 2 }, (_, i) => [args[2 * i], args[2 * i + 1]])),
  ),
  count: takes("xs", sizeOf),
  "not-empty": takes("xs", (v) => ((sizeOf(v) ?? 0) > 0 ? v : undefined)),
  "empty?": takes("xs", (v) => sizeOf(v) === 0),
  "contains?": takes("xs key", (from, key) => heldAt(from, key).length > 0),
  get: takes("xs key [otherwise]", (from, key, otherwise) => {
    const held = heldAt(from, key);
    return held.length > 0 ? held[0] : otherwise;
  }),
  str: takes("x…", (...args) => args.map(textOf).join("")),
  "pr-str": printed(true),
  "print-str": printed(false),
  subs: takes("s start [end]", (s, start, end = Infinity) =>
    typeof s === "string" && isPlace(start) && isPlace(end) ? s.slice(start, end) : undefined,
  ),
  "clojure.string/blank?": takes("s", (s) => typeof s === "string" && s.trim() === ""),
  "clojure.string/includes?": texts((s, sub) => s.includes(sub)),
  "clojure.string/starts-with?": texts((s, sub) => s.startsWith(sub)),
  "clojure.string/ends-with?": texts((s, sub) => s.endsWith(sub)),
  "clojure.string/lower-case": text((s) => s.toLowerCase()),
  "clojure.string/upper-case": text((s) => s.toUpperCase()),
  "clojure.string/trim": text((s) => s.trim()),
  "re-pattern": takes("pattern", (pattern) => regexOf(pattern)),
  "re-find": takes("pattern s", (pattern, s) => matched(regexOf(pattern), s)),
  "re-matches": takes("pattern s", (pattern, s) => {
    const { source, flags } = partsOf(pattern);
    // Nothing before it and nothing after it, which `^` and `$` do not say of a text of several lines.
    return matched(compiled(`(?<![^])(?:${source})(?![^])`, flags), s);
  }),
  "re-seq": takes("pattern s", (pattern, s) => {
    if (typeof s !== "string") return undefined;
    const { source, flags } = partsOf(pattern);
    const found = Array.from(s.matchAll(compiled(source, `${flags}g`)), groupsOf);
    return found.length === 0 ? undefined : found;
  }),
};

/** The functions of either dialect kb has not, and why. */
export const LEFT_OUT: Readonly<Record<string, string>> = {
  rand: ONE_ANSWER,
  "rand-int": ONE_ANSWER,
  complement: "a function is no value here; write [(f x) ?y] [(not ?y)]",
  type: "it is a class of the host's, which is no value here",
  meta: "a value here has none",
  "array-map": "a map is in no order; write hash-map",
  "prn-str": "it is pr-str and a line's end",
  "println-str": "it is print-str and a line's end",
  "-differ?": "it is DataScript's own; write not=",
};

/** A pattern's source and its flags, which are written in front of it as in Clojure: `(?i)step`. */
function partsOf(pattern: Value): { readonly source: string; readonly flags: string } {
  if (pattern instanceof RegExp) return pattern;
  if (typeof pattern !== "string") throw new DatalogError('a pattern is a text: (re-pattern "…")');
  const [, flags = "", source = ""] = /^(?:\(\?([imsu]+)\))?([\s\S]*)$/.exec(pattern) ?? [];
  return { source, flags };
}

function regexOf(pattern: Value): RegExp {
  if (pattern instanceof RegExp) return pattern;
  const { source, flags } = partsOf(pattern);
  return compiled(source, flags);
}

function compiled(source: string, flags: string): RegExp {
  try {
    return new RegExp(source, flags);
  } catch (error) {
    throw new DatalogError(error instanceof Error ? error.message : String(error));
  }
}

/** The first match in `s`, or none. */
function matched(pattern: RegExp, s: Value): Value {
  const found = typeof s === "string" ? pattern.exec(s) : null;
  return found === null ? undefined : groupsOf(found);
}

/** A match, or the vector of it and its groups when the pattern has groups. */
function groupsOf(found: RegExpExecArray): Value {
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
export const READING: Callables<(facts: Facts) => DatalogFunction> = {
  "missing?": takes("$ node attr", (facts) => (_graph, e, attr) => {
    return valuesOf(facts, e, attr).length === 0;
  }),
  "get-else": takes("$ node attr otherwise", (facts) => (_graph, e, attr, otherwise) => {
    return oneOf(valuesOf(facts, e, attr)) ?? otherwise;
  }),
  "get-some": takes("$ node attr more…", (facts) => (_graph, e, ...attrs) => {
    for (const attr of attrs) {
      const value = oneOf(valuesOf(facts, e, attr));
      if (value !== undefined) return [attr, value];
    }
    return undefined;
  }),
};

/** Whether `name` reads the graph, of the node it is given second. */
export function readsGraph(name: string): boolean {
  return Object.hasOwn(READING, name);
}

/** The function of values alone named `name`, or undefined when there is none. */
export function pureFunction(name: string): Callable<DatalogFunction> | undefined {
  return own(PURE, name);
}

/** The function a clause calls `name`: of values alone, of the graph over `facts`, or one of the run's own `functions`. */
export function functionNamed(
  name: string,
  { facts, functions }: { readonly facts: Facts; readonly functions: Callables<DatalogFunction> },
): Callable<DatalogFunction> {
  const reading = own(READING, name);
  if (reading !== undefined) return takes(reading.args, reading.run(facts));
  const found = own(functions, name) ?? pureFunction(name);
  if (found !== undefined) return found;
  throw unknownName("function", name, [PURE, READING, functions].flatMap(Object.keys), LEFT_OUT);
}
