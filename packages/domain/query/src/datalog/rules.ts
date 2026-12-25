/**
 * A caller's rules (`%`), answered by tabling. A rule asked with some of its
 * arguments known is a call, and each call keeps the rows found for it so
 * far. A call that reads another is looked at again when that one gains a
 * row, until none does, so a recursive rule ends on any graph, cycles
 * included, whatever order its clauses are written in.
 */
import { DatalogError } from "../datalog-error.ts";
import { chainOf, Scope, type RuleReader, type Step, type World } from "./plan.ts";
import type { Rules } from "./program.ts";
import { TupleMap, TupleSet } from "./tuples.ts";
import { sameValue, type Value } from "./values.ts";

/** One call: the arguments it was given, and the rows that agree with them. */
interface Call {
  readonly form: Form;
  readonly args: readonly Value[];
  readonly rows: (readonly Value[])[];
  readonly met: TupleSet;
  /** The calls that read these rows before they were whole. */
  readonly readers: Set<Call>;
  whole: boolean;
  waiting: boolean;
}

/** A rule asked with the same arguments known: one chain for each of its branches, whatever their values. */
interface Form {
  readonly calls: TupleMap<Call>;
  readonly given: readonly number[];
  readonly branches: {
    readonly scope: Scope;
    readonly slots: readonly number[];
    readonly run: Step;
  }[];
}

export class RuleTables {
  readonly #rules: Rules;
  readonly #world: Pick<World, "facts" | "functions">;
  readonly #forms = new Map<string, Form>();
  /** The call whose branches are being run. */
  #at: Call | null = null;
  /** The calls to look at next, newest first, and every one met since the last whole answer. */
  #agenda: Call[] = [];
  #met = new Set<Call>();
  /** Where a rule reads what a `not` in it asks: tables of their own, so it never sees half an answer. */
  #below: RuleTables | null = null;

  constructor(rules: Rules, world: Pick<World, "facts" | "functions">) {
    this.#rules = rules;
    this.#world = world;
  }

  /** Reads a rule from outside every rule: its rows, all of them. */
  readonly whole: RuleReader = (name, given) => {
    const form = this.#form(name, given);
    return (args) => {
      const call = this.#call(form, args);
      if (!call.whole) this.#settle(call);
      return call.rows;
    };
  };

  /** Reads a rule from a rule's body: the rows so far, and the reader again when there are more. */
  readonly #growing: RuleReader = (name, given) => {
    const form = this.#form(name, given);
    return (args) => {
      const call = this.#call(form, args);
      if (!call.whole) {
        if (this.#at !== null) call.readers.add(this.#at);
        if (!this.#met.has(call)) this.#ask(call);
      }
      return call.rows;
    };
  };

  #ask(call: Call): void {
    this.#met.add(call);
    if (call.waiting) return;
    call.waiting = true;
    this.#agenda.push(call);
  }

  #settle(call: Call): void {
    this.#ask(call);
    for (let at = this.#agenda.pop(); at !== undefined; at = this.#agenda.pop()) {
      const had = at.rows.length;
      at.waiting = false;
      this.#at = at;
      look(at);
      this.#at = null;
      if (at.rows.length > had) for (const reader of at.readers) this.#ask(reader);
    }
    for (const each of this.#met) {
      each.whole = true;
      each.readers.clear();
    }
    this.#met.clear();
  }

  #call(form: Form, args: readonly Value[]): Call {
    return form.calls.get(args, form.given, () => ({
      form,
      args,
      rows: [],
      met: new TupleSet(),
      readers: new Set(),
      whole: false,
      waiting: false,
    }));
  }

  #form(name: string, given: readonly boolean[]): Form {
    const key = `${name} ${given.map(Number).join("")}`;
    const known = this.#forms.get(key);
    if (known !== undefined) return known;
    const branches = this.#rules.get(name);
    if (branches === undefined) throw new DatalogError(`Unknown rule '${name}'`);
    const form: Form = {
      calls: new TupleMap(),
      given: given.flatMap((is, i) => (is ? [i] : [])),
      branches: [],
    };
    // Known before its branches are, so a rule that calls itself finds it.
    this.#forms.set(key, form);
    for (const { params, body } of branches) {
      if (params.length !== given.length) {
        throw new DatalogError(
          `Wrong number of arguments for the rule '${name}': ${params.length} expected, ${given.length} given`,
        );
      }
      const scope = new Scope();
      const slots = params.map((param) => scope.slot(param));
      const run = chainOf(
        body,
        scope,
        {
          ...this.#world,
          rule: this.#growing,
          whole: (...asked) =>
            (this.#below ??= new RuleTables(this.#rules, this.#world)).whole(...asked),
        },
        {
          bound: new Set(form.given.flatMap((i) => slots[i] ?? [])),
          wanted: new Set(slots),
          next: () => {
            this.#found(scope.frame, slots);
            return false;
          },
        },
      );
      form.branches.push({ scope, slots, run });
    }
    return form;
  }

  #found(frame: readonly Value[], slots: readonly number[]): void {
    const call = this.#at;
    if (call?.met.add(frame, slots) === true) call.rows.push(slots.map((slot) => frame[slot]));
  }
}

/** Run each branch of `call`'s rule over its arguments. */
function look({ form, args }: Call): void {
  for (const { scope, slots, run } of form.branches) {
    const { frame } = scope;
    const given = new Set<number>();
    const agrees = form.given.every((i) => {
      const slot = slots[i];
      if (slot === undefined) return true;
      // A parameter named twice, as in `(same ?a ?a)`, holds only where both arguments are one value.
      if (given.has(slot)) return sameValue(frame[slot], args[i]);
      given.add(slot);
      frame[slot] = args[i];
      return true;
    });
    if (!agrees) continue;
    scope.forget();
    run();
  }
}
