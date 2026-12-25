/** A program run over the facts: its inputs bound, its bindings found, and each made a row once. */
import type { ClockSample } from "@kb/model";
import { DatalogError } from "../datalog-error.ts";
import { callForm, checkArguments } from "../ir/call.ts";
import { holdsUntil, isKbFunction, kbFunctions, readsClock } from "../ir/kb-functions.ts";
import type { KbFunctionName } from "../ir/ir.ts";
import { aggregateNamed } from "./aggregates.ts";
import { Entity, type Facts, type Value } from "./facts.ts";
import { textOf } from "./functions.ts";
import { boundBy, canRepeat, chainOf, once, Scope, type Step, type World } from "./plan.ts";
import {
  callsOf,
  namesIn,
  rulesFrom,
  type Binding,
  type FindItem,
  type Program,
  type Rules,
} from "./program.ts";
import { pulled } from "./pull.ts";
import { RuleTables } from "./rules.ts";
import { TupleMap, TupleSet } from "./tuples.ts";

/**
 * Where a run's one clock sample comes from (`ClockSample`): called at most
 * once per run, and only by a run that calls a clocked kb function. A host
 * binds it to Effect's `Clock` (`clockSampler` in `@kb/model`); the query
 * layer never reads a wall clock of its own.
 */
export type ClockSampler = () => ClockSample;

/** A query's rows, and until when (epoch ms) they hold; null until the graph moves. */
export interface DatalogAnswer {
  readonly rows: Array<Array<unknown>>;
  readonly holdsUntilMs: number | null;
}

export function answerProgram(
  program: Program,
  facts: Facts,
  inputs: readonly unknown[],
  clock: ClockSampler | undefined,
): DatalogAnswer {
  const given = inputsOf(program, inputs);
  const called = [
    ...callsOf(program.where),
    ...[...given.rules.values()].flat().flatMap(({ body }) => callsOf(body)),
  ].filter(isKbFunction);
  const sample = clockSample(called, clock);
  const functions = kbFunctions(sample);
  const { whole } = new RuleTables(given.rules, { facts, functions });
  const world: World = { facts, functions, rule: whole, whole };
  return {
    rows: rowsOf(program, world, given.values),
    holdsUntilMs: holdsUntil(called, sample),
  };
}

/** The one clock sample of a run that calls `names`, taken now, or none when none of them reads the clock. */
function clockSample(
  names: readonly KbFunctionName[],
  clock: ClockSampler | undefined,
): ClockSample | undefined {
  const clocked = names.find(readsClock);
  if (clocked === undefined) return undefined;
  if (clock === undefined) {
    throw new DatalogError(`${clocked} reads the clock, and this index was built without one`);
  }
  return clock();
}

/** The caller's inputs, one for each slot of `:in`: its rules apart from the values. */
function inputsOf(
  { inputs: slots }: Program,
  inputs: readonly unknown[],
): { readonly rules: Rules; readonly values: readonly Value[] } {
  if (inputs.length !== slots.length) {
    const taken = slots.length === 0 ? "no input" : slots.map(inputText).join(" ");
    throw new DatalogError(`:in takes ${taken}, and the query was given ${inputs.length}`);
  }
  const at = slots.indexOf("%");
  if (at === -1) return { rules: new Map(), values: inputs };
  const rules = inputs[at];
  if (typeof rules !== "string") {
    throw new DatalogError("the % input must be an EDN rules vector string");
  }
  return { rules: rulesFrom(rules), values: inputs.toSpliced(at, 1) };
}

/**
 * An input as the constant a query could have written where a variable takes
 * it: a lookup ref is the node it names. One that `slot` cannot take apart is
 * refused.
 */
function asWritten(slot: Binding, input: Value, facts: Facts): Value {
  if (slot.k === "var") return facts.resolved(input);
  if (slot.k === "blank") return input;
  const least = slot.k === "tuple" ? slot.items.length : 0;
  if (!Array.isArray(input) || input.length < least) {
    const list = least === 0 ? "a list" : `a list of ${least}`;
    throw new DatalogError(
      `:in ${inputText(slot)} takes ${list}, and was given ${JSON.stringify(input)}`,
    );
  }
  if (slot.k === "each") return input.map((item) => asWritten(slot.item, item, facts));
  return slot.items.map((item, i) => asWritten(item, input[i], facts));
}

/** An input as `:in` writes it. */
function inputText(slot: "%" | Binding): string {
  if (slot === "%") return slot;
  if (slot.k === "var") return `?${slot.name}`;
  if (slot.k === "blank") return "_";
  if (slot.k === "tuple") return `[${slot.items.map(inputText).join(" ")}]`;
  return slot.item.k === "tuple" ? `[${inputText(slot.item)}]` : `[${inputText(slot.item)} ...]`;
}

function rowsOf(program: Program, world: World, inputs: readonly Value[]): unknown[][] {
  const scope = new Scope();
  const slots = program.inputs.filter((slot) => slot !== "%");
  const given = new Set(slots.flatMap(namesIn).map((name) => scope.slot(name)));
  const found = program.find.flatMap(variablesIn).map((name) => scope.slot(name));
  const wanted = new Set([...found, ...program.apart.map((name) => scope.slot(name))]);
  const site = { bound: given, wanted };
  const result = resultOf(program, scope, world.facts);
  // An answer is a set of what it finds.
  const repeats =
    slots.some((slot) => slot.k === "each") || canRepeat(program.where, scope, world, site);
  let next: Step = chainOf(program.where, scope, world, {
    ...site,
    next: repeats ? once(result.take, scope.frame, [...wanted], new TupleSet()) : result.take,
  });
  // Bound in written order, so a variable two inputs name must be given one value.
  for (const [i, slot] of [...slots.entries()].toReversed()) {
    const bound = new Set(
      slots
        .slice(0, i)
        .flatMap(namesIn)
        .map((name) => scope.slot(name)),
    );
    const hand = boundBy(slot, scope, { bound, next });
    next = () => hand(asWritten(slot, inputs[i], world.facts));
  }
  next();
  return result.rows();
}

function variablesIn(item: FindItem): string[] {
  if (item.kind === "var") return [item.name];
  if (item.kind === "pull") return [item.of];
  return item.args.flatMap((arg) => (arg.t === "var" ? [arg.name] : []));
}

/** What a run makes of its bindings: taken one at a time, then the rows. */
interface Result {
  readonly take: Step;
  readonly rows: () => unknown[][];
}

/** The bindings that agree on every variable found outside an aggregate: their row, and what each aggregate is of. */
interface Group {
  readonly row: unknown[];
  readonly values: readonly Value[][];
}

function resultOf(program: Program, scope: Scope, facts: Facts): Result {
  const rows: unknown[][] = [];
  const { keys, find } = program;
  const one = program.shape === "row" || program.shape === "value";
  const named = (row: unknown[]): unknown[] =>
    keys === null ? row : [Object.fromEntries(keys.map((key, i) => [key, row[i]]))];
  const cells = find.map((item) => cellOf(item, scope, facts));
  const rowOf = (): unknown[] => cells.map((cell) => cell(scope.frame));
  const totals = find.flatMap((item, at) =>
    item.kind === "aggregate" ? [{ at, ...totalOf(item, scope) }] : [],
  );
  if (totals.length === 0) {
    return {
      take: () => {
        rows.push(named(rowOf()));
        return one;
      },
      rows: () => rows,
    };
  }
  const by = find.flatMap((item) =>
    item.kind === "aggregate" ? [] : variablesIn(item).map((name) => scope.slot(name)),
  );
  const groups = new TupleMap<Group>();
  const all: Group[] = [];
  return {
    take: () => {
      const { values } = groups.get(scope.frame, by, () => {
        const group = { row: rowOf(), values: totals.map(() => []) };
        all.push(group);
        return group;
      });
      for (const [i, { slot }] of totals.entries()) values[i]?.push(scope.frame[slot]);
      return false;
    },
    rows: () => {
      for (const { row, values } of all) {
        for (const [i, { at, total }] of totals.entries()) row[at] = plain(total(values[i] ?? []));
        rows.push(named(row));
      }
      return one ? rows.slice(0, 1) : rows;
    },
  };
}

/** What a find position is for one binding; an aggregate is of many, and is filled in once they are all met. */
function cellOf(item: FindItem, scope: Scope, facts: Facts): (frame: readonly Value[]) => unknown {
  if (item.kind === "aggregate") return () => null;
  const slot = scope.slot(item.kind === "var" ? item.name : item.of);
  return item.kind === "var"
    ? (frame) => plain(frame[slot])
    : (frame) => pulled(frame[slot], item.pattern, facts);
}

function totalOf(
  item: Extract<FindItem, { kind: "aggregate" }>,
  scope: Scope,
): { readonly slot: number; readonly total: (values: readonly Value[]) => Value } {
  const aggregate = aggregateNamed(item.fn);
  checkArguments(item.fn, aggregate, item.args.length);
  const of = item.args.at(-1);
  const count = item.args.length > 1 ? item.args[0] : undefined;
  const most = count?.t === "const" && isCount(count.value) ? count.value : undefined;
  if (of?.t !== "var" || (count !== undefined && most === undefined)) {
    const n = count === undefined ? "" : " and n a whole number";
    throw new DatalogError(
      `'${item.fn}' is written ${callForm(item.fn, aggregate)}, where ?x is a variable${n}`,
    );
  }
  return { slot: scope.slot(of.name), total: (values) => aggregate.run(values, most) };
}

function isCount(v: Value): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0;
}

/** A value as a caller gets it, which is JSON: a node is its id, a set a list of what it holds, a map an object, a pattern its text, and no value null. */
function plain(v: Value): unknown {
  if (v instanceof Entity) return v.id;
  if (Array.isArray(v)) return v.map(plain);
  if (v instanceof Set) return Array.from(v, plain);
  if (v instanceof Map)
    return Object.fromEntries(Array.from(v, ([key, item]) => [textOf(key), plain(item)]));
  if (v instanceof RegExp) return textOf(v);
  return v ?? null;
}
