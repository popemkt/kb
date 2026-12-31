/** A program run over a graph: its inputs bound, and its bindings found, each once (`rows.ts` makes them the answer); and what it read. */
import { own } from "./own.ts";
import type { Host } from "./functions.ts";
import { endsIn, entityOf, resolved, type Facts } from "./facts.ts";
import { boundBy, canRepeat, chainOf, once, Scope, type Step, type World } from "./plan.ts";
import { bindsMany, callsOf, namesIn, type Binding, type Program } from "./program.ts";
import { KeptWalks, Walks } from "./reach.ts";
import { readSetOf, type ReadSet } from "./read-set.ts";
import { rowsOf } from "./rows.ts";
import { RuleTables } from "./rules.ts";
import { TupleSet } from "./tuples.ts";
import { itemsOf, type Entity, type Value } from "./values.ts";

/** A query's rows, and until when (epoch ms) they hold; null until the graph moves. */
export interface DatalogAnswer {
  readonly rows: Array<Array<unknown>>;
  readonly holdsUntilMs: number | null;
}

/** A run: its answer, and what a change has to touch for it to be another (`touches`). */
export interface Run {
  readonly answer: DatalogAnswer;
  readonly reads: ReadSet;
}

export function runProgram(program: Program, host: Host): Run {
  const { rules } = program;
  const called = new Set([
    ...callsOf(program.where),
    ...[...rules.values()].flatMap(({ branches }) => branches.flatMap(({ body }) => callsOf(body))),
  ]);
  // Asked before the run, so a function that cannot tell its time is what the query is refused for.
  const soonest = heldUntil(called, host);
  const walks = new Walks(host.facts, host.keptWalks ?? new KeptWalks());
  const leftOut = leftOutOf(program, host.facts, walks);
  const asked = { ...host, rules, walks, leftOut, ends: endsIn(host.facts, leftOut) };
  const { whole } = new RuleTables(asked);
  const world: World = { ...asked, rule: whole, whole };
  const answer = {
    rows: rowsFound(program, world),
    holdsUntilMs: soonest === Infinity ? null : soonest,
  };
  return { answer, reads: readSetOf(program, world) };
}

/** The nodes `program` leaves out: what is met from each root. */
function leftOutOf({ leftOut }: Program, facts: Facts, walks: Walks): ReadonlySet<Entity> {
  const skipped = new Set<Entity>();
  if (leftOut !== null)
    for (const id of leftOut.tops) {
      const top = entityOf(id, facts);
      if (top !== undefined)
        for (const node of walks.named(leftOut.member, Infinity, "from", top)) skipped.add(node);
    }
  return skipped;
}

/** Until when every answer of the functions `called` holds: for good, where none of them says. */
function heldUntil(called: ReadonlySet<string>, { functions }: Host): number {
  let ms = Infinity;
  for (const name of called) ms = Math.min(ms, own(functions, name)?.until?.() ?? Infinity);
  return ms;
}

/** What an input is taken as: the constant a query could have written there, a lookup ref the node it names. */
function asWritten(slot: Binding, value: Value, facts: Facts): Value {
  if (slot.k === "var") return resolved(value, facts);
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
  const { wanted, take, rows } = rowsOf(program, scope, world, repeats);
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
