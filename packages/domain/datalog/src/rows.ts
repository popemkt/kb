/**
 * A run's bindings as the rows of its answer, in the one order an answer has
 * (DESIGN.md → Query layer → One order).
 *
 * A binding is kept as what each find position is of, then what else its
 * place hangs on. One sort then puts the bindings in order, whatever order
 * the run met them in; what an aggregate is of follows it; and a binding is
 * made its row where it stands.
 */
import { DatalogError } from "./datalog-error.ts";
import { callForm, checkArguments } from "./call.ts";
import { aggregateNamed, readsOrder } from "./aggregates.ts";
import type { Ends, Facts, Relation } from "./facts.ts";
import type { Scope, Step } from "./plan.ts";
import type { FindItem, Program, ProgramClause } from "./program.ts";
import { pullOf } from "./pull.ts";
import { TupleMap, TupleSet } from "./tuples.ts";
import { Entity, plain, sorted, totalOrder, type Value } from "./values.ts";

/** What a run makes of its bindings: the slots it wants bound, one binding taken at a time, then the rows. */
interface Rows {
  readonly wanted: ReadonlySet<number>;
  readonly take: Step;
  readonly rows: () => unknown[][];
}

type Kept = Value[];

/** `repeats` says whether a run can meet one binding of some slots twice. */
export function rowsOf(
  program: Program,
  scope: Scope,
  world: { readonly facts: Facts; readonly ends: Ends },
  repeats: (wanted: ReadonlySet<number>) => boolean,
): Rows {
  const { frame } = scope;
  const { facts } = world;
  const nodes = nodesIn(program.where, facts);
  const found = program.find.map((item) => {
    const name = variableOf(item);
    const node = nodes.get(name);
    return {
      // An id found is its node to a caller, and nodes are put in order without reading their ids.
      slot: scope.slot(item.kind === "pull" ? name : (node ?? name)),
      isNode: node !== undefined,
      totalled: item.kind === "aggregate",
    };
  });
  const slots = [
    ...found.map(({ slot }) => slot),
    ...program.apart.map((name) => scope.slot(name)),
  ];
  const listed = program.listed.map(({ parent, child, member }) => ({
    parent: scope.slot(parent),
    child: scope.slot(child),
    placeOf: placesIn(facts.relation(member)),
  }));
  const positionsOf = (totalled: boolean, isNode: boolean): number[] =>
    found.flatMap((each, i) => (each.totalled === totalled && each.isNode === isNode ? [i] : []));
  // What a group agrees on comes first, so what it totals stands in order within it.
  const inOrder = byColumns([
    ...listed.flatMap((_, i) => [slots.length + 2 * i, slots.length + 2 * i + 1]),
    ...[false, true].flatMap((totalled) => [
      ...positionsOf(totalled, true),
      ...positionsOf(totalled, false),
    ]),
  ]);
  const rowsFrom = rowsIn(program, world, inOrder);
  const bindings: Kept[] = [];
  return {
    wanted: new Set([...slots, ...listed.flatMap(({ parent, child }) => [parent, child])]),
    take: () => {
      const kept: Kept = [];
      for (const slot of slots) kept.push(frame[slot]);
      for (const { parent, child, placeOf } of listed)
        kept.push(frame[parent], placeOf(frame[parent], frame[child]));
      bindings.push(kept);
      return false;
    },
    rows: () => {
      if (listed.length === 0) return rowsFrom(bindings);
      const all = sorted(bindings, inOrder);
      if (!repeats(new Set(slots))) return rowsFrom(all);
      // Two parents may list what is found once: it stands where the first of them has it.
      const met = new TupleSet();
      const own = [...slots.keys()];
      return rowsFrom(all.filter((kept) => met.add(kept, own)));
    },
  };
}

type Order = (a: Kept, b: Kept) => number;

/** The order of two bindings by the values at `positions`, the first that differ. */
function byColumns(positions: readonly number[]): Order {
  return (a, b) => {
    for (const i of positions) {
      const order = totalOrder(a[i], b[i]);
      if (order !== 0) return order;
    }
    return 0;
  };
}

/** The nodes a pattern of `where` itself reads a fact of, by their name, and by the name it gives their id. */
function nodesIn(where: readonly ProgramClause[], { id }: Facts): ReadonlyMap<string, string> {
  const nodes = new Map<string, string>();
  for (const c of where) {
    if (c.kind !== "pattern" || c.entity.t !== "var") continue;
    const { name } = c.entity;
    nodes.set(name, name);
    if (c.attr.t === "const" && c.attr.value === id && c.value.t === "var")
      nodes.set(c.value.name, name);
  }
  return nodes;
}

/** Where a child stands among its parent's `members`, as the parent lists them. */
function placesIn(members: Relation): (parent: Value, child: Value) => Value {
  const known = new Map<Value, ReadonlyMap<Value, number>>();
  // A run mostly meets a parent's children as listed: the one after the last is looked at first.
  let [of, children, at]: [Value, readonly Value[], number] = [undefined, [], -1];
  return (parent, child) => {
    if (parent !== of) {
      of = parent;
      children = parent instanceof Entity ? members.of(parent) : [];
      at = -1;
    }
    if (children[at + 1] === child) {
      at += 1;
      return at;
    }
    let places = known.get(parent);
    if (places === undefined) {
      places = new Map(children.map((each, place) => [each, place]));
      known.set(parent, places);
    }
    return places.get(child);
  };
}

/** What a find position is of. */
function variableOf(item: FindItem): string {
  if (item.kind === "aggregate") return totalOf(item).of;
  return item.kind === "var" ? item.name : item.of;
}

/** An aggregate's one variable, and what it answers of a group's values of it. */
function totalOf(item: Extract<FindItem, { kind: "aggregate" }>): {
  readonly of: string;
  readonly total: (values: readonly Value[]) => Value;
} {
  const aggregate = aggregateNamed(item.fn);
  checkArguments(item.fn, aggregate, item.args.length);
  const of = item.args.at(-1);
  const count = item.args.length > 1 ? item.args[0] : undefined;
  const most = count?.t === "const" && isCount(count.value) ? count.value : undefined;
  if (of?.t !== "var" || (count !== undefined && most === undefined)) {
    const n = count === undefined ? "" : " and n a whole number, or an input that is one";
    throw new DatalogError(
      `'${item.fn}' is written ${callForm(item.fn, aggregate)}, where ?x is a variable${n}`,
    );
  }
  return { of: of.name, total: (values) => aggregate.run(values, most) };
}

/** Distinct bindings as the rows they are, in order: one each, or with an aggregate one for all that agree on the rest. */
function rowsIn(
  { find, keys, shape }: Program,
  world: { readonly facts: Facts; readonly ends: Ends },
  inOrder: Order,
): (bindings: Kept[]) => unknown[][] {
  const cells = find.map((item, at) => ({
    at,
    shown: item.kind === "pull" ? pullOf(item.pattern, world) : plain,
  }));
  /** `kept` itself, turned into its row: an answer is most of what a run allocates, so it is made once. */
  const rowOf = (kept: Kept): unknown[] => {
    for (const { at, shown } of cells) kept[at] = shown(kept[at]);
    if (kept.length > cells.length) kept.length = cells.length;
    return keys === null ? kept : [Object.fromEntries(keys.map((key, i) => [key, kept[i]]))];
  };
  const grouped = groupsOf(find);
  const totals = find.flatMap((item, at) =>
    item.kind === "aggregate" ? [{ at, total: totalOf(item).total }] : [],
  );
  const listsInOrder = find.some((item) => item.kind === "aggregate" && readsOrder(item.fn));
  const totalled = (group: Kept[]): Kept => {
    const all = listsInOrder ? sorted(group, inOrder) : group;
    const row = [...(all[0] ?? [])];
    for (const { at, total } of totals) row[at] = total(all.map((kept) => kept[at]));
    return row;
  };
  return (bindings) => {
    const found = totals.length === 0 ? bindings : grouped(bindings).map(totalled);
    const rows = sorted(found, inOrder);
    return (shape === "row" || shape === "value" ? rows.slice(0, 1) : rows).map(rowOf);
  };
}

/** Bindings that agree on every position outside an aggregate, together. */
function groupsOf(find: readonly FindItem[]): (bindings: readonly Kept[]) => Kept[][] {
  const by = find.flatMap((item, at) => (item.kind === "aggregate" ? [] : [at]));
  return (bindings) => {
    const groups = new TupleMap<Kept[]>();
    const all: Kept[][] = [];
    for (const kept of bindings) {
      const group = groups.get(kept, by, () => {
        const made: Kept[] = [];
        all.push(made);
        return made;
      });
      group.push(kept);
    }
    return all;
  };
}

function isCount(v: Value): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}
