/**
 * `(pull ?n […])`: a node as a tree. An attribute a node holds one value of
 * is that value, any other an array in the order the node states it, or
 * read from its other end (`:node/_child`) in the holders' order. A node
 * among the values is followed where the pattern nests, and is its id where
 * it does not, or where a recursion meets it again. Nothing pulled is null.
 */
import type { Ends, Facts } from "./facts.ts";
import type { PullItem } from "./program.ts";
import { Entity, plain, type Value } from "./values.ts";

type Pulled = Record<string, unknown>;

/** Pulls `pattern` from a node of `facts`, read from the end each name says by `ends`. */
export function pullOf(
  pattern: readonly PullItem[],
  { facts, ends }: Pick<Walk, "facts" | "ends">,
): (from: Value) => Pulled | null {
  const start: Walk = { facts, ends, above: new Set() };
  return (from) => (from instanceof Entity ? tree(from, pattern, start) : null);
}

/** Where a walk stands: `above` are the nodes a recursion has come through, so one met again under itself is its id. */
interface Walk {
  readonly facts: Facts;
  readonly ends: Ends;
  readonly above: ReadonlySet<Entity>;
}

function tree(e: Entity, pattern: readonly PullItem[], walk: Walk): Pulled | null {
  const out: Pulled = {};
  const within = { ...walk, above: new Set([...walk.above, e]) };
  for (const item of pattern) {
    for (const each of item.attr === "*" ? othersOf(e, pattern, walk.facts) : [item]) {
      const value = valueOf(e, each, pattern, within);
      const given = value === undefined ? plain(each.otherwise) : value;
      if (given !== null) out[each.as] = given;
    }
  }
  return Object.keys(out).length === 0 ? null : out;
}

/** What `*` stands for: each attribute of the node the pattern does not name itself. */
function othersOf(e: Entity, pattern: readonly PullItem[], facts: Facts): PullItem[] {
  const named = new Set(pattern.map(({ attr }) => attr));
  return facts
    .attributesOf(e)
    .filter((attr) => !named.has(attr))
    .map((attr) => ({ attr, as: attr }));
}

/** What `item` gives of the node: undefined where there is nothing, and null where there is and a recursion has no hop left for it. */
function valueOf(e: Entity, item: PullItem, pattern: readonly PullItem[], walk: Walk): unknown {
  const end = walk.ends(item.attr);
  const held = end.of(e);
  if (item.nested === 0 && held.length > 0) return null;
  const read = item.limit === undefined ? held : held.slice(0, item.limit);
  const values = read.flatMap((v) => shown(v, item, pattern, walk) ?? []);
  if (values.length === 0) return undefined;
  return end.single ? values[0] : values;
}

function shown(v: Value, item: PullItem, pattern: readonly PullItem[], walk: Walk): unknown {
  // The children vector: an array is one value, wrapped so flatMap keeps it whole.
  if (Array.isArray(v)) return [v.map((each) => shown(each, item, pattern, walk))];
  if (!(v instanceof Entity)) return item.nested === undefined ? v : undefined;
  const { nested } = item;
  if (nested === undefined) return v.id;
  // A pattern written out ends by itself, and a recursion in it is one of its own.
  if (typeof nested === "object") return tree(v, nested, { ...walk, above: new Set() });
  if (walk.above.has(v)) return v.id;
  if (nested === "forever") return tree(v, pattern, walk);
  const deeper = { ...item, nested: nested - 1 };
  return tree(
    v,
    pattern.map((each) => (each === item ? deeper : each)),
    walk,
  );
}
