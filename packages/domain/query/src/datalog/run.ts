/** A program run over the facts: its inputs bound, and its bindings found, each once (`rows.ts` makes them the answer). */
import type { ClockSample } from "@kb/model";
import { DatalogError } from "../datalog-error.ts";
import { holdsUntil, isKbFunction, kbFunctions, readsClock } from "../ir/kb-functions.ts";
import type { KbFunctionName } from "../ir/ir.ts";
import type { Facts } from "./facts.ts";
import { boundBy, canRepeat, chainOf, once, Scope, type Step, type World } from "./plan.ts";
import { callsOf, namesIn, rulesFrom, type Binding, type Program, type Rules } from "./program.ts";
import { rowsOf } from "./rows.ts";
import { RuleTables } from "./rules.ts";
import { TupleSet } from "./tuples.ts";
import type { Value } from "./values.ts";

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
    rows: rowsFound(program, world, given.values),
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

function rowsFound(program: Program, world: World, inputs: readonly Value[]): unknown[][] {
  const scope = new Scope();
  const slots = program.inputs.filter((slot) => slot !== "%");
  const given = new Set(slots.flatMap(namesIn).map((name) => scope.slot(name)));
  // An answer is a set of what it finds.
  const repeats = (wanted: ReadonlySet<number>): boolean =>
    slots.some((slot) => slot.k === "each") ||
    canRepeat(program.where, scope, world, { bound: given, wanted });
  const { wanted, take, rows } = rowsOf(program, scope, world.facts, repeats);
  let next: Step = chainOf(program.where, scope, world, {
    bound: given,
    wanted,
    next: repeats(wanted) ? once(take, scope.frame, [...wanted], new TupleSet()) : take,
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
  return rows();
}
