/**
 * `(pull ?n […])`: a node as a tree. An attribute a node holds one value of
 * is that value, any other an array in the order the node states it, or
 * read from its other end (`:node/_child`) in the holders' order. A node
 * among the values is followed where the pattern nests, and is its id where
 * it does not. Nothing pulled is null.
 */
import type { Facts } from "./facts.ts";
import type { PullItem } from "./program.ts";
import { Entity, totalOrder, type Value } from "./values.ts";

type Pulled = Record<string, unknown>;

export function pulled(from: Value, pattern: readonly PullItem[], facts: Facts): Pulled | null {
  return from instanceof Entity ? tree(from, pattern, { facts, above: new Set() }) : null;
}

/** Where a walk stands: the nodes above, so one met again under itself is its id. */
interface Walk {
  readonly facts: Facts;
  readonly above: ReadonlySet<Entity>;
}

function tree(e: Entity, pattern: readonly PullItem[], walk: Walk): Pulled | null {
  const out: Pulled = {};
  const within = { ...walk, above: new Set([...walk.above, e]) };
  for (const item of pattern) {
    for (const each of item.attr === "*" ? everythingOf(e, walk.facts) : [item]) {
      const value = valueOf(e, each, pattern, within) ?? each.otherwise;
      if (value !== undefined) out[typeof each.as === "string" ? each.as : each.attr] = value;
    }
  }
  return Object.keys(out).length === 0 ? null : out;
}

function everythingOf(e: Entity, facts: Facts): PullItem[] {
  return e.node === undefined ? [] : facts.attributesOf(e.node).map((attr) => ({ attr }));
}

/** `:node/_child` reads `:node/child` from its other end. */
export function reversed(attr: string): string | null {
  const name = attr.lastIndexOf("/") + 1;
  return attr[name] === "_" ? attr.slice(0, name) + attr.slice(name + 1) : null;
}

function valueOf(e: Entity, item: PullItem, pattern: readonly PullItem[], walk: Walk): unknown {
  const reverse = reversed(item.attr);
  const relation = walk.facts.relation(reverse ?? item.attr);
  const held = reverse === null ? relation.of(e) : [...relation.holding(e)].toSorted(totalOrder);
  const read = typeof item.limit === "number" ? held.slice(0, item.limit) : held;
  const values = read.flatMap((v) => shown(v, item, pattern, walk) ?? []);
  if (values.length === 0) return undefined;
  return reverse === null && walk.facts.holdsOne(item.attr) ? values[0] : values;
}

function shown(v: Value, item: PullItem, pattern: readonly PullItem[], walk: Walk): unknown {
  // The children vector: an array is one value, wrapped so flatMap keeps it whole.
  if (Array.isArray(v)) return [v.map((each) => shown(each, item, pattern, walk))];
  if (!(v instanceof Entity)) return item.nested === undefined ? v : undefined;
  const { nested } = item;
  if (nested === undefined || walk.above.has(v)) return v.id;
  if (nested === "forever") return tree(v, pattern, walk);
  if (typeof nested !== "number") return tree(v, nested, walk);
  return tree(
    v,
    nested > 1 ? deeper(pattern, item, nested - 1) : pattern.filter((i) => i !== item),
    walk,
  );
}

/** `pattern` with `item`'s hops left counted down. */
function deeper(pattern: readonly PullItem[], item: PullItem, nested: number): PullItem[] {
  return pattern.map((each) => (each === item ? { ...item, nested } : each));
}
