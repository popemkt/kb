/**
 * What a query's variable can be bound to, and what is said of two of them
 * whatever they are: whether they are one value, and which stands first.
 * Also a value as a text, and as a caller gets it.
 */
import type { KbNode, NodeId } from "@kb/model";
import { writeEdn } from "../ir/edn.ts";

/**
 * A node as a value of the engine. It is an object and not a number or a
 * string, so a scalar a field stores is never equal to a node, whatever it
 * reads as. A reference whose target does not exist is its id, a string
 * (DESIGN.md → Data model).
 */
export class Entity {
  readonly id: NodeId;
  /** The node as it stands; undefined once it is deleted. */
  node: KbNode | undefined;
  /** Where its id stands among those of all nodes (`facts.ts` numbers them): the less, the sooner. */
  standing = 0;

  constructor(node: KbNode) {
    this.id = node.id;
    this.node = node;
  }

  toString(): string {
    return this.id;
  }
}

/** What a variable can be bound to: a node, a scalar, or what a function answered. */
export type Value = unknown;

/** The id a lookup ref, `[:node/id "x"]`, names its node by; undefined for any other value. */
export function idLookedUp(value: Value): string | undefined {
  if (!Array.isArray(value) || value.length !== 2 || value[0] !== ":node/id") return undefined;
  const id: unknown = value[1];
  return typeof id === "string" ? id : undefined;
}

/**
 * A value made of others: a vector, or a set or a map, each kept in the order
 * of what it holds ({@link setOf}, {@link mapOf}). So two that hold the same
 * read the same, whatever they were made from.
 */
type Collection = readonly Value[] | ReadonlySet<Value> | ReadonlyMap<Value, Value>;

export function isCollection(v: Value): v is Collection {
  return Array.isArray(v) || v instanceof Set || v instanceof Map;
}

/** One value or another: the same scalar, the same node, or two collections of a kind that hold the same. */
export function sameValue(a: Value, b: Value): boolean {
  if (a === b) return true;
  if (!isCollection(a) || !isCollection(b) || kindOf(a) !== kindOf(b)) return false;
  const [items, others] = [itemsOf(a), itemsOf(b)];
  return items.length === others.length && items.every((v, i) => sameValue(v, others[i]));
}

/** `key` as `from` holds it, whose object for the same collection may be another; itself where `from` does not. */
export function keyIn(from: ReadonlySet<Value> | ReadonlyMap<Value, Value>, key: Value): Value {
  if (!isCollection(key)) return key;
  return [...from.keys()].find((each) => sameValue(each, key)) ?? key;
}

/** The set of `values`. */
export function setOf(values: readonly Value[]): ReadonlySet<Value> {
  return new Set(distinct(values).toSorted(totalOrder));
}

/** A map of `pairs`; a key written again keeps its last value. */
export function mapOf(pairs: Iterable<readonly [Value, Value]>): ReadonlyMap<Value, Value> {
  const map = new Map<Value, Value>();
  for (const [key, value] of pairs) map.set(keyIn(map, key), value);
  return new Map([...map].toSorted(([a], [b]) => totalOrder(a, b)));
}

/** What a collection holds, in its order, a map its pairs; nothing for any other value. */
export function itemsOf(v: Value): readonly Value[] {
  if (Array.isArray(v)) return v;
  return isCollection(v) ? [...v] : [];
}

export function includes(values: readonly Value[], v: Value): boolean {
  return values.some((each) => sameValue(each, v));
}

/** `values`, each once, in the order they are first met. */
export function distinct<V extends Value>(values: readonly V[]): readonly V[] {
  if (values.length < 2) return values;
  const met = [...new Set(values)];
  return met.some(isCollection)
    ? met.filter((v, i) => met.findIndex((each) => sameValue(each, v)) === i)
    : met;
}

/** `items` in order. They mostly come so, which is sooner seen than sorted. */
export function sorted<T>(items: T[], order: (a: T, b: T) => number): T[] {
  return items.some((item, i) => i > 0 && order(items[i - 1] ?? item, item) > 0)
    ? items.toSorted(order)
    : items;
}

/**
 * The order of two values: numbers by size, texts and nodes (by id) in code
 * unit order, `false` before `true`, vectors by length and then item by item.
 * Undefined between values of two kinds, which have no order, and between two
 * of any other kind.
 */
export function orderOf(a: Value, b: Value): number | undefined {
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : a > b ? 1 : 0;
  if (typeof a === "number" && typeof b === "number")
    return a < b ? -1 : a > b ? 1 : a === b ? 0 : undefined;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  if (a instanceof Entity && b instanceof Entity) return Math.sign(a.standing - b.standing);
  if (Array.isArray(a) && Array.isArray(b)) return listOrder(a, b, orderOf);
  return undefined;
}

/** Two lists by length, then by the first items `itemOrder` tells apart. */
function listOrder<T extends number | undefined>(
  a: readonly Value[],
  b: readonly Value[],
  itemOrder: (x: Value, y: Value) => T,
): T | number {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i += 1) {
    const order = itemOrder(a[i], b[i]);
    if (order !== 0) return order;
  }
  return 0;
}

/** Kinds in the order {@link totalOrder} puts them, so values of two kinds still sort. */
export function kindOf(v: Value): number {
  if (v === undefined || v === null) return 0;
  if (typeof v === "boolean") return 1;
  if (typeof v === "number") return 2;
  if (typeof v === "string") return 3;
  if (v instanceof Entity) return 4;
  if (Array.isArray(v)) return 5;
  if (v instanceof Set) return 6;
  return v instanceof Map ? 7 : 8;
}

/**
 * {@link orderOf}, with values of two kinds ordered by kind, two sets or two
 * maps as the lists of what they hold, and two patterns as they are written:
 * the order of an answer's rows, and of `min`, `max` and `median`. No two
 * values that differ are level in it.
 */
export function totalOrder(a: Value, b: Value): number {
  if (a === b) return 0;
  const order = orderOf(a, b) ?? kindOf(a) - kindOf(b);
  if (order !== 0) return order;
  if (isCollection(a) && isCollection(b)) return listOrder(itemsOf(a), itemsOf(b), totalOrder);
  return orderOf(textOf(a), textOf(b)) ?? 0;
}

/** A value as `str` has it: a text as it is, a node by its id, nothing as the empty text, and any other as EDN writes it. */
export function textOf(v: Value): string {
  if (v === undefined || v === null) return "";
  return written(v, isCollection(v));
}

/** A value as EDN writes it, a node by its id, and every text in it `quoted` or as it is. */
export function written(v: Value, quoted: boolean): string {
  const each = (item: Value): string => written(item, quoted);
  if (v instanceof Entity) return each(v.id);
  if (typeof v === "string") return quoted ? writeEdn({ k: "str", v }) : v;
  if (v === undefined || v === null) return "nil";
  if (Array.isArray(v)) return `[${v.map(each).join(" ")}]`;
  if (v instanceof Set) return `#{${Array.from(v, each).join(" ")}}`;
  if (v instanceof Map)
    return `{${Array.from(v, ([key, item]) => `${each(key)} ${each(item)}`).join(", ")}}`;
  if (v instanceof RegExp) return v.flags === "" ? v.source : `(?${v.flags})${v.source}`;
  // Else a number or a boolean.
  return JSON.stringify(v);
}

/** A value as a caller gives it, which is JSON: an object is a map, and null is no value. */
export function fromJson(v: unknown): Value {
  if (Array.isArray(v)) return v.map(fromJson);
  if (v === null) return undefined;
  if (typeof v !== "object") return v;
  return mapOf(Object.entries(v).map(([key, item]) => [key, fromJson(item)]));
}

/** A value as a caller gets it, which is JSON: a node is its id, a set a list of what it holds, a map an object, a pattern its text, and no value null. */
export function plain(v: Value): unknown {
  if (v instanceof Entity) return v.id;
  if (Array.isArray(v)) return v.map(plain);
  if (v instanceof Set) return Array.from(v, plain);
  if (v instanceof Map)
    return Object.fromEntries(Array.from(v, ([key, item]) => [textOf(key), plain(item)]));
  if (v instanceof RegExp) return textOf(v);
  return v ?? null;
}
