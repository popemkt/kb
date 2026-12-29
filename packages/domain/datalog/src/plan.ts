/**
 * A conjunction as a chain of steps, each enumerating what it can bind and
 * handing on to the next.
 *
 * Variables live in slots of one frame. Which slots are bound at each step is
 * known when the chain is built, so a step is the one lookup its bound slots
 * allow: a node's values, a value's holders, or a scan. The planner runs the
 * most selective clause it can next, whatever order they were written in;
 * asks clauses that bind nothing wanted only whether they hold; and hands on
 * a binding once where a variable nothing reads any more would repeat it.
 */
import { DatalogError } from "./datalog-error.ts";
import { callForm, checkArguments, type Callable } from "./call.ts";
import { functionNamed, holds, readsGraph, type DatalogFunction, type Host } from "./functions.ts";
import { resolved, type Ends, type Facts, type Relation } from "./facts.ts";
import {
  bindable,
  misfit,
  type Arg,
  type Binding,
  type ProgramClause,
  type Rules,
} from "./program.ts";
import type { End, Walks } from "./reach.ts";
import { TupleMap, TupleSet } from "./tuples.ts";
import { Entity, includes, itemsOf, sameValue, type Value } from "./values.ts";

/** Go on from here. True tells every step before it to stop: what was asked is settled. */
export type Step = () => boolean;

type Slots = ReadonlySet<number>;

/** What a run evaluates against. */
export interface World extends Host {
  /** The caller's rules, as written. */
  readonly rules: Rules;
  readonly rule: RuleReader;
  /** {@link rule} where only every row will do: what a `not` asks. */
  readonly whole: RuleReader;
  readonly walks: Walks;
  readonly ends: Ends;
  /** The nodes the program leaves out, none for most. */
  readonly leftOut: ReadonlySet<Value>;
}

/** The rule `name`, asked with the arguments `given` says are known: its rows that agree with them. */
export type RuleReader = (
  name: string,
  given: readonly boolean[],
) => (args: readonly Value[]) => Iterable<readonly Value[]>;

/** Which slot each variable a conjunction can see has, in the one frame of a chain. */
export class Scope {
  readonly frame: Value[];
  readonly #slots: Map<string, number>;
  readonly #memos: { clear: () => void }[];

  constructor(outer?: Scope, slots: Iterable<readonly [string, number]> = []) {
    this.frame = outer === undefined ? [] : outer.frame;
    this.#memos = outer === undefined ? [] : outer.#memos;
    this.#slots = new Map(slots);
  }

  /** Something the chain's steps remember by the frame's values, for one run of it. */
  memo<T>(): TupleMap<T> {
    const memo = new TupleMap<T>();
    this.#memos.push(memo);
    return memo;
  }

  /** Forget every {@link memo}: the chain is about to run over facts that have moved. */
  forget(): void {
    for (const memo of this.#memos) memo.clear();
  }

  /** `name`'s slot, a new one the first time it is named. */
  slot(name: string): number {
    const known = this.#slots.get(name);
    if (known !== undefined) return known;
    const slot = this.unnamed();
    this.#slots.set(name, slot);
    return slot;
  }

  /** A slot for a value no variable names. */
  unnamed(): number {
    return this.frame.push(undefined) - 1;
  }

  /** The scope inside a clause that shares only `names` with this one: its other variables are its own. */
  sharing(names: Iterable<string>): Scope {
    return new Scope(
      this,
      [...names].map((name) => [name, this.slot(name)] as const),
    );
  }

  nameOf(slot: number): string {
    for (const [name, at] of this.#slots) if (at === slot) return `?${name}`;
    return "_";
  }
}

/** An argument where the frame has it, or the constant it is. */
type Place = { readonly slot: number } | { readonly value: Value };

/** What a step is built with: the slots bound before it, those read after it, and what follows. */
interface Site {
  readonly bound: Slots;
  readonly wanted: Slots;
  readonly next: Step;
}

/** A clause ready to be placed. */
interface Planned {
  /** Every slot of the scope it reads or binds. */
  readonly slots: Slots;
  /** Those it can bind. */
  readonly binds: Slots;
  /** Those it cannot run without. */
  readonly needs: Slots;
  /** Once every slot of `from` is known, `to` can be one value only. */
  readonly settles: readonly { readonly from: readonly number[]; readonly to: number }[];
  /** Whether it can hand on one binding twice, as two branches of an `or` do when they agree. */
  readonly repeats: boolean;
  /** About how many times it hands on, given what is bound: what the order is chosen by. */
  readonly cost: (bound: Slots) => number;
  readonly step: (site: Site) => Step;
}

/** Costs beside a count of rows: a check, a value only one thing can be, and a question asked of a conjunction. */
const CHECK = 0.01;
const LOOKUP = 0.4;
const QUESTION = 0.6;

const NOTHING: Slots = new Set();
const FOUND: Step = () => true;

/** The chain of `clauses` in `scope`, handing on every binding of the wanted slots that satisfies them. */
export function chainOf(
  clauses: readonly ProgramClause[],
  scope: Scope,
  world: World,
  site: Site,
): Step {
  const plans = planned(clauses, scope, world);
  const bound = plans.reduce((all, { binds }) => union(all, binds), site.bound);
  const open = [...site.wanted].filter((slot) => !bound.has(slot));
  if (open.length > 0) {
    throw new DatalogError(
      `Query for unknown vars: [${open.map((slot) => scope.nameOf(slot)).join(" ")}]`,
    );
  }
  return ordered(plans, scope, site);
}

/**
 * Whether the chain of `clauses` can hand on one binding of `wanted` twice:
 * not when `wanted` settles everything else they bind.
 */
export function canRepeat(
  clauses: readonly ProgramClause[],
  scope: Scope,
  world: World,
  { bound, wanted }: Pick<Site, "bound" | "wanted">,
): boolean {
  const all = planned(clauses, scope, world);
  return !settled(all, union(bound, wanted), NOTHING);
}

function planned(clauses: readonly ProgramClause[], scope: Scope, world: World): Planned[] {
  return clauses.map((clause) => planOf(clause, scope, world));
}

function union(a: Slots, b: Iterable<number>): Slots {
  return new Set([...a, ...b]);
}

/** Whether `clause` binds nothing once `bound` is: it only says yes or no. */
function isCheck(clause: Planned, bound: Slots): boolean {
  return [...clause.binds].every((slot) => bound.has(slot));
}

/** Everything `from` settles through `clauses`: what they determine of it, and of that. */
function closure(clauses: readonly Planned[], from: Slots): Slots {
  const known = new Set(from);
  for (let grown = true; grown;) {
    grown = false;
    for (const { settles } of clauses) {
      for (const each of settles) {
        if (known.has(each.to) || !each.from.every((slot) => known.has(slot))) continue;
        known.add(each.to);
        grown = true;
      }
    }
  }
  return known;
}

/** Whether `known` settles every slot `clauses` touch, so one binding of it is met once. */
function settled(clauses: readonly Planned[], known: Slots, before: Slots): boolean {
  if (clauses.some((clause) => clause.repeats && !isCheck(clause, before))) return false;
  const all = closure(clauses, known);
  return clauses.every(({ slots }) => [...slots].every((slot) => all.has(slot)));
}

/** Whether `clause` can hand on more than once for one binding of `bound`. */
function fansOut(clause: Planned, bound: Slots): boolean {
  if (isCheck(clause, bound)) return false;
  const all = closure([clause], bound);
  return clause.repeats || [...clause.binds].some((slot) => !all.has(slot));
}

/** The clauses, cheapest next first; those of one cost in written order. */
function inOrder(clauses: readonly Planned[], scope: Scope, outer: Slots): Planned[] {
  const left = [...clauses];
  const order: Planned[] = [];
  let bound = outer;
  while (left.length > 0) {
    let best = -1;
    let least = Infinity;
    for (const [i, clause] of left.entries()) {
      if (![...clause.needs].every((slot) => bound.has(slot))) continue;
      const cost = clause.cost(bound);
      if (best === -1 || cost < least) [best, least] = [i, cost];
    }
    const [next] = best === -1 ? [] : left.splice(best, 1);
    if (next === undefined) {
      const missing = left.flatMap(({ needs }) => [...needs].filter((slot) => !bound.has(slot)));
      const names = [...new Set(missing.map((slot) => scope.nameOf(slot)))];
      throw new DatalogError(`Insufficient bindings: ${names.join(", ")} not bound`);
    }
    order.push(next);
    bound = union(bound, next.binds);
  }
  return order;
}

/** How bindings of `slots` that repeat are kept from `then`, given the slots that hold still meanwhile. */
interface Guard {
  readonly still: Slots;
  readonly keep: (then: Step, slots: readonly number[]) => Step;
}

function ordered(clauses: readonly Planned[], scope: Scope, site: Site): Step {
  const order = inOrder(clauses, scope, site.bound);
  /** A question's answer for one binding of what it still reads is one answer, for the whole run. */
  const answers: Guard = {
    still: NOTHING,
    keep: (then, slots) => {
      const known = scope.memo<{ readonly holds: boolean }>();
      return () => known.get(scope.frame, slots, () => ({ holds: then() })).holds;
    },
  };
  // The clauses from `cut` on bind nothing wanted, so they are one question.
  let cut = order.length;
  while (cut > 0) {
    const binds = order[cut - 1]?.binds ?? NOTHING;
    if ([...binds].some((slot) => site.wanted.has(slot) && !site.bound.has(slot))) break;
    cut -= 1;
  }
  const [head, tail] = [order.slice(0, cut), order.slice(cut)];
  const between = head.reduce((bound, { binds }) => union(bound, binds), site.bound);
  let next = site.next;
  let wanted = site.wanted;
  let fans = false;
  let after = between;
  for (const clause of tail) {
    fans ||= fansOut(clause, after);
    after = union(after, clause.binds);
  }
  if (tail.length > 0) {
    const then = next;
    if (fans) {
      const question = linked(tail, { bound: between, wanted: NOTHING, next: FOUND }, answers);
      next = () => question() && then();
    } else next = linked(tail, { bound: between, wanted, next }, answers);
    wanted = union(
      wanted,
      tail.flatMap(({ slots }) => [...slots].filter((slot) => between.has(slot))),
    );
  }
  const kept: TupleSet[] = [];
  const firsts: Guard = {
    still: site.bound,
    keep: (then, slots) => {
      const seen = new TupleSet();
      kept.push(seen);
      return once(then, scope.frame, slots, seen);
    },
  };
  const first = linked(head, { bound: site.bound, wanted, next }, firsts, fans);
  if (kept.length === 0) return first;
  // Each entry is a run of its own: what the last one met says nothing of this one.
  return () => {
    for (const seen of kept) seen.clear();
    return first();
  };
}

/** `then`, for the first of each binding of `slots`: `seen` is those met. */
export function once(
  then: Step,
  frame: readonly Value[],
  slots: readonly number[],
  seen: TupleSet,
): Step {
  return () => seen.add(frame, slots) && then();
}

/**
 * The steps of `order`, linked from the last back so each knows what is read
 * after it, with `guard` where more work follows a binding that can repeat.
 * `more` says the site's `next` is such work.
 */
function linked(order: readonly Planned[], site: Site, guard: Guard, more = false): Step {
  const bounds: Slots[] = [];
  let bound = site.bound;
  for (const { binds } of order) {
    bounds.push(bound);
    bound = union(bound, binds);
  }
  let step = site.next;
  let wanted = site.wanted;
  let work = more;
  for (let i = order.length - 1; i >= 0; i -= 1) {
    const clause = order[i];
    const before = bounds[i];
    if (clause === undefined || before === undefined) continue;
    const after = union(before, clause.binds);
    const done = order.slice(0, i + 1);
    const live = [...after].filter((slot) => wanted.has(slot));
    if (work && !settled(done, union(guard.still, live), site.bound)) step = guard.keep(step, live);
    step = clause.step({ bound: before, wanted, next: step });
    work ||= fansOut(clause, before);
    wanted = union(
      new Set([...wanted].filter((slot) => before.has(slot))),
      [...clause.slots].filter((slot) => before.has(slot)),
    );
  }
  return step;
}

function placeOf(arg: Arg, scope: Scope, facts: Facts): Place {
  switch (arg.t) {
    case "var":
      return { slot: scope.slot(arg.name) };
    case "blank":
      return { slot: scope.unnamed() };
    case "const":
      return { value: resolved(arg.value, facts) };
    default: {
      const _exhaustive: never = arg;
      return _exhaustive;
    }
  }
}

function slotsOf(place: Place): number[] {
  return "slot" in place ? [place.slot] : [];
}

function slotsIn(places: readonly Place[]): Slots {
  return new Set(places.flatMap(slotsOf));
}

function isKnown(place: Place, bound: Slots): boolean {
  return !("slot" in place) || bound.has(place.slot);
}

/** Reads `place` when its step runs. */
function readerOf(place: Place, frame: readonly Value[]): () => Value {
  if (!("slot" in place)) return () => place.value;
  const { slot } = place;
  return () => frame[slot];
}

function planOf(clause: ProgramClause, scope: Scope, world: World): Planned {
  switch (clause.kind) {
    case "pattern":
      return planPattern(clause, scope, world);
    case "reach":
      return planReach(clause, scope, world);
    case "rule":
      return planRule(clause, scope, world);
    case "call":
      return planCall(clause, scope, world);
    case "or":
      return planOr(clause, scope, world);
    case "not":
      return planNot(clause, scope, world);
    case "kept":
      return planKept(clause, scope, world);
    default: {
      const _exhaustive: never = clause;
      return _exhaustive;
    }
  }
}

type Of<K extends ProgramClause["kind"]> = Extract<ProgramClause, { kind: K }>;

function planPattern(clause: Of<"pattern">, scope: Scope, { facts }: World): Planned {
  const entity = placeOf(clause.entity, scope, facts);
  const value = clause.value.t === "blank" ? null : placeOf(clause.value, scope, facts);
  if (clause.attr.t !== "const")
    return planAnyAttribute(entity, value, placeOf(clause.attr, scope, facts), scope, facts);
  const attr = clause.attr.value;
  if (typeof attr !== "string" || !attr.startsWith(":")) {
    throw new DatalogError(`an attribute is a keyword, as :node/text: got ${String(attr)}`);
  }
  const relation = facts.relation(attr);
  const slots = slotsIn(value === null ? [entity] : [entity, value]);
  const [ofE, ofV] = [slotsOf(entity), value === null ? [] : slotsOf(value)];
  const settles = [
    ...(relation.one === null ? [] : ofV.map((to) => ({ from: ofE, to }))),
    ...(attr === facts.id && value !== null ? ofE.map((to) => ({ from: ofV, to })) : []),
  ];
  return {
    slots,
    binds: slots,
    needs: NOTHING,
    settles,
    repeats: false,
    cost: (bound) => {
      const [byEntity, byValue] = [isKnown(entity, bound), value !== null && isKnown(value, bound)];
      if (byEntity) return byValue || value === null ? CHECK : relation.one === null ? 1 : LOOKUP;
      if (byValue) return attr === facts.id ? CHECK : 1 + relation.sharing();
      return 1 + relation.size();
    },
    step: ({ bound, next }) => patternStep(relation, { entity, value }, scope.frame, bound, next),
  };
}

/** `[?e ?a ?v]`: the pattern of each attribute in turn. */
function planAnyAttribute(
  entity: Place,
  value: Place | null,
  attr: Place,
  scope: Scope,
  facts: Facts,
): Planned {
  const slots = slotsIn(value === null ? [entity, attr] : [entity, attr, value]);
  return {
    slots,
    binds: slots,
    needs: NOTHING,
    settles: [],
    repeats: false,
    cost: (bound) => (isKnown(entity, bound) ? 10 : Number.MAX_SAFE_INTEGER / 2),
    step: ({ bound, next }) => {
      const steps = new Map<string, Step>();
      const stepOf = (name: string): Step => {
        let step = steps.get(name);
        if (step === undefined) {
          const within = union(bound, slotsIn([attr]));
          step = patternStep(facts.relation(name), { entity, value }, scope.frame, within, next);
          steps.set(name, step);
        }
        return step;
      };
      const named = readerOf(attr, scope.frame);
      if (isKnown(attr, bound)) {
        return () => {
          const name = named();
          return typeof name === "string" && stepOf(name)();
        };
      }
      return () => {
        for (const name of facts.attributes()) {
          if ("slot" in attr) scope.frame[attr.slot] = name;
          if (stepOf(name)()) return true;
        }
        return false;
      };
    },
  };
}

function patternStep(
  relation: Relation,
  { entity, value }: { entity: Place; value: Place | null },
  frame: Value[],
  bound: Slots,
  next: Step,
): Step {
  if (isKnown(entity, bound)) {
    const e = readerOf(entity, frame);
    return ofEntity(
      relation,
      () => {
        const it = e();
        return it instanceof Entity ? it : undefined;
      },
      { value, frame, bound, next },
    );
  }
  const at = "slot" in entity ? entity.slot : -1;
  if (value !== null && isKnown(value, bound)) {
    const v = readerOf(value, frame);
    return () => {
      for (const e of relation.holding(v())) {
        frame[at] = e;
        if (next()) return true;
      }
      return false;
    };
  }
  const to = value !== null && "slot" in value ? value.slot : null;
  if (relation.one !== null && to !== at) {
    return () => {
      for (const e of relation.all()) {
        frame[at] = e;
        if (to !== null) frame[to] = relation.one(e);
        if (next()) return true;
      }
      return false;
    };
  }
  return () => {
    for (const [e, values] of relation.scan()) {
      frame[at] = e;
      if (to === null || to === at) {
        if ((to === null || includes(values, e)) && next()) return true;
        continue;
      }
      for (const v of values) {
        frame[to] = v;
        if (next()) return true;
      }
    }
    return false;
  };
}

/** The pattern of one known node: does it hold the value, or each value it holds. */
function ofEntity(
  relation: Relation,
  entity: () => Entity | undefined,
  { value, frame, bound, next }: { value: Place | null; frame: Value[]; bound: Slots; next: Step },
): Step {
  if (value === null || isKnown(value, bound)) {
    const v = value === null ? null : readerOf(value, frame);
    return () => {
      const e = entity();
      if (e === undefined) return false;
      if (relation.one !== null) return (v === null || sameValue(relation.one(e), v())) && next();
      const values = relation.of(e);
      return (v === null ? values.length > 0 : includes(values, v())) && next();
    };
  }
  const to = "slot" in value ? value.slot : -1;
  if (relation.one !== null) {
    return () => {
      const e = entity();
      if (e === undefined) return false;
      frame[to] = relation.one(e);
      return next();
    };
  }
  return () => {
    const e = entity();
    if (e === undefined) return false;
    for (const v of relation.of(e)) {
      frame[to] = v;
      if (next()) return true;
    }
    return false;
  };
}

const NOWHERE: ReadonlySet<Entity> = new Set();

function planReach(clause: Of<"reach">, scope: Scope, { facts, walks }: World): Planned {
  const edge = facts.relation(clause.edge);
  const [from, to] = [scope.slot(clause.from), scope.slot(clause.to)];
  const { frame } = scope;
  const slots = new Set([from, to]);
  /** Walk from the node that stands at `end`. */
  const walker = (end: End): (() => ReadonlySet<Entity>) => {
    const slot = scope.slot(clause[end]);
    const walk = walks.along(clause.edge, clause.maxHops, end);
    return () => {
      const start = frame[slot];
      return start instanceof Entity ? walk(start) : NOWHERE;
    };
  };
  return {
    slots,
    binds: slots,
    needs: NOTHING,
    settles: [],
    repeats: false,
    cost: (bound) => {
      if (bound.has(from)) return bound.has(to) ? 2 : 10;
      return bound.has(to) ? 10 : 10 * facts.size;
    },
    step: ({ bound, next }) => {
      if (bound.has(from) || !bound.has(to)) {
        const ahead = walker("from");
        const onward: Step =
          bound.has(to) || from === to
            ? () => {
                const end = frame[to];
                return end instanceof Entity && ahead().has(end) && next();
              }
            : () => {
                for (const e of ahead()) {
                  frame[to] = e;
                  if (next()) return true;
                }
                return false;
              };
        if (bound.has(from)) return onward;
        return () => {
          for (const [e] of edge.scan()) {
            frame[from] = e;
            if (onward()) return true;
          }
          return false;
        };
      }
      const behind = walker("to");
      return () => {
        for (const e of behind()) {
          frame[from] = e;
          if (next()) return true;
        }
        return false;
      };
    },
  };
}

function planRule(clause: Of<"rule">, scope: Scope, world: World): Planned {
  const args = clause.args.map((arg) => placeOf(arg, scope, world.facts));
  const { frame } = scope;
  const slots = slotsIn(args);
  const rule = world.rules.get(clause.name);
  const needed = (i: number): boolean => rule?.needs.has(i) === true;
  const missing = clause.args.findIndex(({ t }, i) => t === "blank" && needed(i));
  if (missing !== -1) {
    throw new DatalogError(
      `the rule '${clause.name}' has to be given its ?${rule?.branches[0]?.names[missing]}`,
    );
  }
  return {
    slots,
    binds: slots,
    needs: slotsIn(args.filter((_, i) => needed(i))),
    settles: [],
    repeats: false,
    cost: (bound) => {
      const open = args.filter((arg) => !isKnown(arg, bound)).length;
      if (open === 0) return QUESTION;
      return open < args.length ? 1 + Math.sqrt(world.facts.size) : 1 + world.facts.size;
    },
    step: ({ bound, next }) => {
      const given = args.map((arg) => isKnown(arg, bound));
      const readers = args.map((arg) => readerOf(arg, frame));
      const rows = world.rule(clause.name, given);
      const take = taker(
        args.map((arg, i) => (given[i] === true ? null : bindTo(arg))),
        frame,
        bound,
      );
      return () => {
        const values = readers.map((read, i) => (given[i] === true ? read() : undefined));
        for (const row of rows(values)) if (take(row) && next()) return true;
        return false;
      };
    },
  };
}

function bindTo(place: Place): Bind | null {
  return "slot" in place ? { k: "slot", slot: place.slot } : null;
}

/** A binding with its variables' slots; a collection has one too, where it stands while its items are taken. */
type Bind =
  | { readonly k: "slot"; readonly slot: number }
  | { readonly k: "tuple"; readonly items: readonly (Bind | null)[] }
  | Each;

interface Each {
  readonly k: "each";
  readonly slot: number;
  readonly item: Bind | null;
}

function bindIn(binding: Binding, scope: Scope): Bind | null {
  switch (binding.k) {
    case "blank":
      return null;
    case "var":
      return { k: "slot", slot: scope.slot(binding.name) };
    case "tuple":
      return { k: "tuple", items: binding.items.map((item) => bindIn(item, scope)) };
    case "each":
      return { k: "each", slot: scope.unnamed(), item: bindIn(binding.item, scope) };
    default: {
      const _exhaustive: never = binding;
      return _exhaustive;
    }
  }
}

/** Takes a row apart into the frame, a collection in it whole; false when a slot named twice, or bound already, holds another value. */
function taker(
  items: readonly (Bind | null)[],
  frame: Value[],
  bound: Slots,
): (row: readonly Value[]) => boolean {
  const filled = new Set(bound);
  const takes = items.map((item): ((value: Value) => boolean) => {
    if (item === null) return () => true;
    if (item.k === "tuple") {
      const take = taker(item.items, frame, filled);
      for (const inner of slotsTakenOf(item)) filled.add(inner);
      return (value) => Array.isArray(value) && value.length >= item.items.length && take(value);
    }
    const { slot } = item;
    if (filled.has(slot)) return (value) => includes([frame[slot]], value);
    if (item.k === "slot") filled.add(slot);
    return (value) => {
      frame[slot] = value;
      return true;
    };
  });
  return (row) => takes.every((take, i) => take(row[i]));
}

/** The slots a binding fills at once, what is in its collections apart. */
function slotsTakenOf(bind: Bind | null): number[] {
  if (bind?.k === "tuple") return bind.items.flatMap(slotsTakenOf);
  return bind?.k === "slot" ? [bind.slot] : [];
}

function collectionsIn(bind: Bind | null): Each[] {
  if (bind?.k === "tuple") return bind.items.flatMap(collectionsIn);
  return bind?.k === "each" ? [bind] : [];
}

function slotsOfBind(bind: Bind | null): number[] {
  return [...slotsTakenOf(bind), ...collectionsIn(bind).flatMap(({ item }) => slotsOfBind(item))];
}

/** Hands on once per way `binding` takes a value apart: what a function's answer and an input are bound by. */
export function boundBy(
  binding: Binding,
  scope: Scope,
  { bound, next }: Pick<Site, "bound" | "next">,
): (value: Value) => boolean {
  return unpacked(bindIn(binding, scope), scope.frame, bound, next);
}

function unpacked(
  bind: Bind | null,
  frame: Value[],
  bound: Slots,
  next: Step,
): (value: Value) => boolean {
  const take = taker([bind], frame, bound);
  const rest = eachOf(collectionsIn(bind), frame, union(bound, slotsTakenOf(bind)), next);
  return (value) => take([value]) && rest();
}

/** Takes the items of `collections`, each standing in its slot, in every way one of each goes with the others. */
function eachOf(
  [first, ...others]: readonly Each[],
  frame: Value[],
  bound: Slots,
  next: Step,
): Step {
  if (first === undefined) return next;
  const rest = eachOf(others, frame, union(bound, slotsOfBind(first)), next);
  const hand = unpacked(first.item, frame, bound, rest);
  return () => itemsOf(frame[first.slot]).some(hand);
}

function planCall(clause: Of<"call">, scope: Scope, world: World): Planned {
  const fn = functionNamed(clause.fn, world);
  if (clause.args.some(({ t }) => t === "blank")) {
    throw new DatalogError(`_ is no argument of '${clause.fn}': a call reads values`);
  }
  if (readsGraph(clause.fn)) checkReading(clause.fn, fn, clause.args);
  checkArguments(clause.fn, fn, clause.args.length);
  const args = clause.args.map((arg) => placeOf(arg, scope, world.facts));
  const needs = slotsIn(args);
  const bind = clause.bind === null ? null : bindIn(clause.bind, scope);
  const binds = new Set(slotsOfBind(bind));
  const many = collectionsIn(bind).length > 0;
  const call = called(fn.run, args, scope.frame);
  if (needs.size === 0 && !readsGraph(clause.fn)) refuseMisfit(clause, call());
  return {
    slots: union(needs, binds),
    binds,
    needs,
    settles: slotsTakenOf(bind).map((to) => ({ from: [...needs], to })),
    repeats: many,
    cost: (bound) => (many ? 10 : [...binds].every((slot) => bound.has(slot)) ? CHECK : 2 * CHECK),
    step: ({ bound, next }) => {
      if (clause.bind === null) return () => holds(call()) && next();
      const hand = unpacked(bind, scope.frame, bound, next);
      return () => {
        const answer = call();
        return answer !== undefined && answer !== null && hand(answer);
      };
    },
  };
}

/** A call of constants alone whose answer its binding cannot take apart is the query's own mistake. */
function refuseMisfit({ fn, bind }: Of<"call">, answer: Value): void {
  const wrong = bind === null || (answer ?? null) === null ? null : misfit(bind, answer);
  if (wrong !== null) throw new DatalogError(`the answer of '${fn}': ${wrong}`);
}

/** What reads the graph is given it, `$`, first; and `nil` after it says nothing of a node, an attribute or a value. */
function checkReading(
  name: string,
  fn: Callable<unknown>,
  [source, ...args]: readonly Arg[],
): void {
  if (source?.t !== "const" || source.value !== "$") {
    throw new DatalogError(`'${name}' reads the graph: write ${callForm(name, fn)}`);
  }
  if (args.some((arg) => arg.t === "const" && (arg.value ?? null) === null)) {
    throw new DatalogError(
      `'${name}' is given nil, which is no value: write ${callForm(name, fn)}`,
    );
  }
}

/**
 * `run` over its arguments. A call of constants alone is made once, here, and
 * what it refuses is the query's own mistake. One that reads variables
 * answers nothing for a value it refuses, as for any value it has no answer
 * for, so what a query answers never depends on which value was met first.
 */
function called(
  run: DatalogFunction,
  args: readonly Place[],
  frame: readonly Value[],
): () => Value {
  if (slotsIn(args).size === 0) {
    const answer = run(...args.map((arg) => readerOf(arg, frame)()));
    return () => answer;
  }
  const call = applied(
    run,
    args.map((arg) => readerOf(arg, frame)),
  );
  return () => {
    try {
      return call();
    } catch (error) {
      if (error instanceof DatalogError) return undefined;
      throw error;
    }
  };
}

/** `run` over its arguments' readers, without an array for the common one and two. */
function applied(run: DatalogFunction, args: readonly (() => Value)[]): () => Value {
  const [a, b] = args;
  if (a !== undefined && args.length === 1) return () => run(a());
  if (a !== undefined && b !== undefined && args.length === 2) return () => run(a(), b());
  return () => run(...args.map((read) => read()));
}

function planOr(clause: Of<"or">, scope: Scope, world: World): Planned {
  const shared = new Set(clause.join.map((name) => scope.slot(name)));
  const branches = clause.branches.map((branch) => {
    const inner = scope.sharing(clause.join);
    return { inner, plans: planned(branch, inner, world) };
  });
  const free = new Set(bindable(clause, world.rules).map((name) => scope.slot(name)));
  return {
    slots: shared,
    binds: shared,
    // What a branch leaves open, or the head says has to be bound, something outside the `or` binds.
    needs: new Set([...shared].filter((slot) => !free.has(slot))),
    settles: [],
    repeats: true,
    cost: (bound) => {
      if ([...shared].every((slot) => bound.has(slot))) return QUESTION;
      let rows = 1;
      for (const { plans } of branches) {
        rows += Math.min(
          ...plans.map((plan) =>
            [...plan.needs].every((slot) => bound.has(slot)) ? plan.cost(bound) : Infinity,
          ),
        );
      }
      return rows;
    },
    step: ({ bound, wanted, next }) => {
      const asks = [...shared].every((slot) => bound.has(slot));
      const steps = branches.map(({ inner, plans }) =>
        ordered(plans, inner, {
          bound,
          wanted: asks ? NOTHING : wanted,
          next: asks ? FOUND : next,
        }),
      );
      if (asks) return () => steps.some((step) => step()) && next();
      return () => steps.some((step) => step());
    },
  };
}

/** A test of one node, as a call of it is. */
function planKept({ name }: Of<"kept">, scope: Scope, { leftOut }: World): Planned {
  const slot = scope.slot(name);
  const { frame } = scope;
  const slots = new Set([slot]);
  return {
    slots,
    binds: NOTHING,
    needs: slots,
    settles: [],
    repeats: false,
    cost: () => CHECK,
    step:
      ({ next }) =>
      () =>
        !leftOut.has(frame[slot]) && next(),
  };
}

function planNot(clause: Of<"not">, scope: Scope, world: World): Planned {
  const shared = new Set(clause.join.map((name) => scope.slot(name)));
  const inner = scope.sharing(clause.join);
  const plans = planned(clause.clauses, inner, { ...world, rule: world.whole });
  return {
    slots: shared,
    binds: NOTHING,
    needs: shared,
    settles: [],
    repeats: false,
    cost: () => QUESTION,
    step: ({ bound, next }) => {
      const asks = ordered(plans, inner, { bound, wanted: NOTHING, next: FOUND });
      return () => !asks() && next();
    },
  };
}
