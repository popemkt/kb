/** A program run over the facts: its inputs bound, and its bindings found, each once (`rows.ts` makes them the answer). */
import type { ClockSample } from "@kb/model";
import { DatalogError } from "../datalog-error.ts";
import { holdsUntil, isKbFunction, kbFunctions, readsClock } from "../ir/kb-functions.ts";
import type { KbFunctionName } from "../ir/ir.ts";
import type { Facts } from "./facts.ts";
import { boundBy, canRepeat, chainOf, once, Scope, type Step, type World } from "./plan.ts";
import { bindsMany, callsOf, namesIn, type Binding, type Program } from "./program.ts";
import { rowsOf } from "./rows.ts";
import { RuleTables } from "./rules.ts";
import { TupleSet } from "./tuples.ts";
import { itemsOf, type Value } from "./values.ts";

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
  clock: ClockSampler | undefined,
): DatalogAnswer {
  const { rules } = program;
  const called = [
    ...callsOf(program.where),
    ...[...rules.values()].flatMap(({ branches }) => branches.flatMap(({ body }) => callsOf(body))),
  ].filter(isKbFunction);
  const sample = clockSample(called, clock);
  const functions = kbFunctions(sample);
  const asked = { facts, functions, rules };
  const { whole } = new RuleTables(asked);
  const world: World = { ...asked, rule: whole, whole };
  return {
    rows: rowsFound(program, world),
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

/** What an input is taken as: the constant a query could have written there, a lookup ref the node it names. */
function asWritten(slot: Binding, value: Value, facts: Facts): Value {
  if (slot.k === "var") return facts.resolved(value);
  if (slot.k === "blank") return value;
  const items = itemsOf(value);
  if (slot.k === "each") return items.map((item) => asWritten(slot.item, item, facts));
  return slot.items.map((item, i) => asWritten(item, items[i], facts));
}

function rowsFound(program: Program, world: World): unknown[][] {
  const scope = new Scope();
  const { inputs } = program;
  const names = inputs.flatMap(({ binding }) => namesIn(binding));
  const given = new Set(names.map((name) => scope.slot(name)));
  // An answer is a set of what it finds.
  const repeats = (wanted: ReadonlySet<number>): boolean =>
    inputs.some(({ binding }) => bindsMany(binding)) ||
    canRepeat(program.where, scope, world, { bound: given, wanted });
  const { wanted, take, rows } = rowsOf(program, scope, world.facts, repeats);
  let next: Step = chainOf(program.where, scope, world, {
    bound: given,
    wanted,
    next: repeats(wanted) ? once(take, scope.frame, [...wanted], new TupleSet()) : take,
  });
  for (const { binding, value } of inputs) {
    const hand = boundBy(binding, scope, { bound: new Set(), next });
    next = () => hand(asWritten(binding, value, world.facts));
  }
  next();
  return rows();
}
