/**
 * A query as the engine runs it: datalog as DataScript and Datomic write it, as data.
 *
 * The IR (`ir.ts`) is the part of the dialect a host stores, edits and reads
 * back; a program is all of it, so a query a person writes by hand runs on the
 * same engine whether or not the IR covers it. {@link programOf} reads either:
 * an IR clause for clause, and raw text through the EDN reader. A form the
 * dialect does not have is a `DatalogError` naming it.
 */
import { DatalogError } from "./datalog-error.ts";
import type { Dialect, Listing } from "./dialect.ts";
import { ednFault, readEdn, writeEdn, type Edn } from "./edn.ts";
import type {
  Clause,
  FindPos,
  Ir,
  IrQuery,
  PredicateArg,
  PullSpec,
  ReachClause,
  Term,
} from "./ir.ts";
import { KEYS, reachFromEdn } from "./parse.ts";
import { boundVars, ownClauses } from "./scope.ts";
import { reversed } from "./facts.ts";
import { fromJson, isCollection, itemsOf, mapOf, plain, setOf, type Value } from "./values.ts";

/** A variable by name, a constant, or `_`. */
export type Arg =
  | { readonly t: "var"; readonly name: string }
  | { readonly t: "const"; readonly value: Value }
  | { readonly t: "blank" };

/** What a function's answer, or an input, is taken apart into. */
export type Binding =
  | { readonly k: "var"; readonly name: string }
  | { readonly k: "blank" }
  /** `[?a ?b]`: one vector's items. */
  | { readonly k: "tuple"; readonly items: readonly Binding[] }
  /** `[?x ...]`, and `[[?a ?b]]` as the collection of its tuple: each item in turn. */
  | { readonly k: "each"; readonly item: Binding };

export type ProgramClause =
  | { readonly kind: "pattern"; readonly entity: Arg; readonly attr: Arg; readonly value: Arg }
  | {
      readonly kind: "reach";
      readonly from: string;
      readonly to: string;
      readonly edge: string;
      readonly maxHops: number;
    }
  | { readonly kind: "rule"; readonly name: string; readonly args: readonly Arg[] }
  | {
      readonly kind: "call";
      readonly fn: string;
      readonly args: readonly Arg[];
      readonly bind: Binding | null;
    }
  /**
   * `join` is every variable it shares with the scope around it, whichever way
   * it was written; the rest are its own. The first `needed` of an `or`'s have
   * to be bound outside it.
   */
  | {
      readonly kind: "or";
      readonly join: readonly string[];
      readonly needed: number;
      readonly branches: readonly (readonly ProgramClause[])[];
    }
  | {
      readonly kind: "not";
      readonly join: readonly string[];
      readonly clauses: readonly ProgramClause[];
    }
  /** That the program does not leave this node out ({@link LeftOut}): no query writes it, `leavingOut` does. */
  | { readonly kind: "kept"; readonly name: string };

/** A pull's items: an attribute, or `*`; `nested` says how far a reference is followed. */
export interface PullItem {
  readonly attr: string;
  readonly nested?: readonly PullItem[] | "forever" | number;
  /** What the answer calls it: its alias, or the attribute as written. */
  readonly as: string;
  readonly otherwise?: Value;
  /** How many values are read; all of them where it is not written. */
  readonly limit?: number | undefined;
}

export type FindItem =
  | { readonly kind: "var"; readonly name: string }
  | { readonly kind: "aggregate"; readonly fn: string; readonly args: readonly Arg[] }
  | { readonly kind: "pull"; readonly of: string; readonly pattern: readonly PullItem[] };

/** What a rule's head or an `or-join` names, `[?a] ?b`: the first `needed`, in the vector, have to be bound by who asks. */
interface Head {
  readonly names: readonly string[];
  readonly needed: number;
}

/** One branch of a rule: its head and its body. */
interface RuleBranch extends Head {
  readonly body: readonly ProgramClause[];
}

/** A rule by its branches, and the arguments, by place, to be known where it is asked: those its head says, and any a branch does not bind. */
export interface Rule {
  readonly branches: readonly RuleBranch[];
  readonly needs: ReadonlySet<number>;
}

export type Rules = ReadonlyMap<string, Rule>;

/** A value the caller gave, and what `:in` takes it apart into. */
interface Input {
  readonly binding: Binding;
  readonly value: Value;
}

/** A parent and its child, by name, where a query asks for the children in their order: that of the values of `member`. */
interface Listed {
  readonly parent: string;
  readonly child: string;
  readonly member: string;
}

/** The nodes a program leaves out: every one under any of `tops`, by the attributes its host names nodes and lists members by. */
export interface LeftOut {
  readonly id: string;
  readonly member: string;
  readonly tops: readonly string[];
}

export interface Program {
  /** Rows, a column (`[?x ...]`), one row (`[?a ?b]`) or one value (`?x .`). */
  readonly shape: "rows" | "column" | "row" | "value";
  readonly find: readonly FindItem[];
  /** `:keys`: each row is one object, its values under these names; null for rows of values. */
  readonly keys: readonly string[] | null;
  /** `:with`: variables that keep rows apart and are not answered. */
  readonly apart: readonly string[];
  readonly inputs: readonly Input[];
  /** The caller's rules, the input `%` stands for. */
  readonly rules: Rules;
  readonly where: readonly ProgramClause[];
  /** The `children` clauses of `where` itself, as written: rows stand by where these children do first. */
  readonly listed: readonly Listed[];
  /** What it leaves out (`leavingOut`); null as a query is read. */
  readonly leftOut: LeftOut | null;
}

/** `ir`, a query of `dialect`, over the `inputs` it is asked with, one for each its `:in` names after `$`. */
export function programOf(ir: Ir, { listing }: Dialect, inputs: readonly unknown[] = []): Program {
  const given = inputs.map(fromJson);
  return ir.kind === "query"
    ? fromIr(ir, listing, given)
    : fromEdn(ednOf(ir.edn, "the query"), listing, given);
}

/** `text` as the one EDN value it has to be; a refusal says what is wrong in it and where. */
function ednOf(text: string, what: string): Edn {
  const edn = readEdn(text);
  if (edn === null) throw new DatalogError(`${what}, ${ednFault(text)}`);
  return edn;
}

export const variable = (name: string): Arg => ({ t: "var", name });

type Names = ReadonlySet<string>;

/** A conjunction as either front end reads it: given the variables bound before it, its clauses. */
type Conjunction = (before: Names) => ProgramClause[];

/** `forms` read in written order, each knowing the variables bound before it. */
function conjunctionOf<T>(
  forms: readonly T[],
  read: (form: T, before: Names) => ProgramClause[],
): Conjunction {
  return (outer) => {
    const before = new Set(outer);
    return forms.flatMap((form) => {
      const clauses = read(form, before);
      for (const clause of clauses) for (const name of boundIn(clause)) before.add(name);
      return clauses;
    });
  };
}

/** What a clause leaves bound for those written after it. */
function boundIn(clause: ProgramClause): readonly string[] {
  if (clause.kind === "call") return clause.bind === null ? [] : namesIn(clause.bind);
  return clause.kind === "not" ? [] : variablesOf(clause);
}

/**
 * An `or`, or with a `join` an `or-join`. A plain one shares every variable,
 * and each branch must use all of them that nothing before it binds.
 */
function orOf(join: Head | null, branches: readonly Conjunction[], before: Names): ProgramClause {
  if (join !== null) {
    const { names, needed } = join;
    refuseRepeats("a join", names.map(asVariable));
    const known = new Set(names.filter((name, i) => i < needed || before.has(name)));
    return { kind: "or", join: names, needed, branches: branches.map((branch) => branch(known)) };
  }
  const read = branches.map((branch) => branch(before));
  const used = read.map((branch) => new Set(branch.flatMap(variablesOf)));
  const all = [...new Set(used.flatMap((names) => [...names]))];
  const free = all.filter((name) => !before.has(name));
  if (used.some((names) => free.some((name) => !names.has(name)))) {
    throw new DatalogError(`All clauses in 'or' must use same set of free vars: ${written(free)}`);
  }
  return { kind: "or", join: all, needed: 0, branches: read };
}

/** A `not`, or with a `join` a `not-join`: a plain one shares what is bound where it is written. */
function notOf(join: readonly string[] | null, body: Conjunction, before: Names): ProgramClause {
  if (join !== null) {
    refuseRepeats("a join", join.map(asVariable));
    const known = new Set(join.filter((name) => before.has(name)));
    return { kind: "not", join, clauses: body(known) };
  }
  const clauses = body(before);
  const names = [...new Set(clauses.flatMap(variablesOf))];
  const shared = names.filter((name) => before.has(name));
  if (shared.length === 0 && names.length > 0) {
    throw new DatalogError(
      `Insufficient bindings: none of ${written(names)} is bound before (not …)`,
    );
  }
  return { kind: "not", join: shared, clauses };
}

const asVariable = (name: string): string => `?${name}`;

function written(names: readonly string[]): string {
  return names.map(asVariable).join(", ");
}

function fromIr(ir: IrQuery, { member }: Listing, given: readonly Value[]): Program {
  const inputs = ir.in ?? [];
  return {
    shape: "rows",
    find: irFind(ir),
    keys: null,
    apart: [],
    ...inputsOf(
      inputs.map((slot) => (slot === "%" ? "%" : { k: "var", name: slot })),
      given,
      inputs.map((slot) => (slot === "%" ? "%" : asVariable(slot))),
    ),
    where: conjunctionOf(ir.where, irClause(member))(new Set(inputs)),
    listed: ir.where
      .filter((c) => c.kind === "children")
      .map(({ parent, child }) => ({ parent, child, member })),
    leftOut: null,
  };
}

/**
 * The find positions that get a column: every one but the order variable of a
 * `children` clause, which the projection does not bind (`ChildrenClause`),
 * unless something else binds it.
 */
function irFind(ir: IrQuery): FindItem[] {
  const bound = boundVars(ir.where);
  for (const slot of ir.in ?? []) bound.add(slot);
  const orders = new Set(
    ownClauses(ir.where).flatMap((c) => (c.kind === "children" ? [c.order] : [])),
  );
  return ir.find.flatMap((pos) =>
    pos.kind === "var" && orders.has(pos.name) && !bound.has(pos.name) ? [] : [irFindItem(pos)],
  );
}

function irFindItem(pos: FindPos): FindItem {
  switch (pos.kind) {
    case "var":
      return { kind: "var", name: pos.name };
    case "aggregate":
      return { kind: "aggregate", fn: pos.op, args: [variable(pos.of)] };
    case "pull":
      return { kind: "pull", of: pos.of, pattern: irPull(pos.pattern) };
    default: {
      const _exhaustive: never = pos;
      return _exhaustive;
    }
  }
}

function irPull(pattern: PullSpec): PullItem[] {
  return lastOfEach(
    pattern.flatMap((el) =>
      typeof el === "string"
        ? [{ attr: el, as: el }]
        : Object.entries(el).map(([attr, nested]) => ({ attr, as: attr, nested: irPull(nested) })),
    ),
  );
}

function irArg(term: Term | PredicateArg): Arg {
  switch (term.t) {
    case "var":
      return variable(term.name);
    case "blank":
      return { t: "blank" };
    case "src":
      return { t: "const", value: "$" };
    case "str":
    case "num":
    case "bool":
    case "attr":
      return { t: "const", value: term.value };
    default: {
      const _exhaustive: never = term;
      return _exhaustive;
    }
  }
}

/** The clause of one fact, said of the end that states it: `[?c :node/_child ?p]` is `[?p :node/child ?c]`. */
function factOf(entity: Arg, attr: Arg, value: Arg): ProgramClause {
  const stated = attr.t === "const" && typeof attr.value === "string" ? reversed(attr.value) : null;
  if (stated === null) return { kind: "pattern", entity, attr, value };
  return { kind: "pattern", entity: value, attr: { t: "const", value: stated }, value: entity };
}

function edgeOf(entity: string, attr: string, value: Arg): ProgramClause {
  return factOf(variable(entity), { t: "const", value: attr }, value);
}

/** Reads a clause of the IR, whose entities list their members by `member`. */
function irClause(member: string): (c: Clause, before: Names) => ProgramClause[] {
  const read = (c: Clause, before: Names): ProgramClause[] => {
    switch (c.kind) {
      case "pattern":
        return [edgeOf(c.entity, c.attr, irArg(c.value))];
      case "children":
        return [edgeOf(c.parent, member, variable(c.child))];
      case "reach":
        return [reachOf(c)];
      case "rule":
        return [{ kind: "rule", name: c.name, args: c.args.map(irArg) }];
      case "predicate": {
        const bind = c.bind === undefined ? null : ({ k: "var", name: c.bind } as const);
        return [{ kind: "call", fn: c.fn, args: c.args.map(irArg), bind }];
      }
      case "or": {
        const branches = c.branches.map((branch) => conjunctionOf(branch, read));
        const join = c.join === undefined ? null : { names: c.join, needed: 0 };
        return [orOf(join, branches, before)];
      }
      case "not":
        return [notOf(c.join ?? null, conjunctionOf(c.clauses, read), before)];
      default: {
        const _exhaustive: never = c;
        return _exhaustive;
      }
    }
  };
  return read;
}

/** A walk along an edge, said of the end that states it, as {@link factOf} says a fact. */
function reachOf({ from, to, edge, maxHops = Infinity }: ReachClause): ProgramClause {
  const stated = reversed(edge);
  return stated === null
    ? { kind: "reach", from, to, edge, maxHops }
    : { kind: "reach", from: to, to: from, edge: stated, maxHops };
}

/** A query's sections by keyword, from its vector or its map form. */
type Sections = ReadonlyMap<string, readonly Edn[]>;

const SECTIONS = new Set([":find", ...KEYS, ":with", ":in", ":where"]);

/** `form` is not something the dialect reads, said with the form itself. */
function refused(what: string, form: Edn): DatalogError {
  return new DatalogError(`${what}: ${writeEdn(form)}`);
}

function sectionsOf(query: Edn): Sections {
  const sections = new Map<string, Edn[]>();
  const open = (key: Edn): Edn[] => {
    if (key.k !== "kw" || !SECTIONS.has(key.v)) throw refused("unknown query section", key);
    if (sections.has(key.v)) throw refused("a query section is written twice", key);
    const items: Edn[] = [];
    sections.set(key.v, items);
    return items;
  };
  if (query.k === "map") {
    for (const [key, value] of query.v) {
      if (value.k !== "vec") throw refused("a query section is a vector", value);
      open(key).push(...value.v);
    }
  } else if (query.k === "vec") {
    let items: Edn[] | null = null;
    for (const item of query.v) {
      if (item.k === "kw") items = open(item);
      else if (items === null) throw refused("a query starts with :find", query);
      else items.push(item);
    }
  } else throw refused("a query is a vector or a map", query);
  return sections;
}

function fromEdn(query: Edn, listing: Listing, values: readonly Value[]): Program {
  const sections = sectionsOf(query);
  const read = overTheGraph(sections.get(":in") ?? []);
  const formsOf = (key: string): readonly Edn[] => (sections.get(key) ?? []).map(read);
  const taken = formsOf(":in").filter((form) => !isSymbol(form, "$"));
  const asked = new Set(formsOf(":find").flatMap(symbolsIn));
  const slots = taken.map((form) => {
    if (isSymbol(form, "%")) return "%";
    // A pull may take its pattern by a plain name.
    return form.k === "sym" && asked.has(form.v) && !isVariable(form)
      ? ({ k: "blank" } as const)
      : bindingFrom(form);
  });
  const given = slots.flatMap((slot) => (slot === "%" ? [] : namesIn(slot)));
  refuseRepeats(":in", [...given.map(asVariable), ...slots.filter((slot) => slot === "%")]);
  const { inputs, rules } = inputsOf(slots, values, taken.map(writeEdn), read);
  const { shape, find } = findFrom(
    formsOf(":find"),
    new Map(taken.flatMap((form, i) => (form.k === "sym" ? [[form.v, values[i]]] : []))),
  );
  if (find.length === 0) throw new DatalogError("a query finds something: [:find ?x :where …]");
  if (formsOf(":where").length === 0 && given.length === 0) {
    throw new DatalogError("a query says where it looks: [:find ?x :where …]");
  }
  const where = conjunctionOf(formsOf(":where"), clauseFrom)(new Set(given));
  const apart = formsOf(":with").map(variableFrom);
  refuseRepeats(":with", apart.map(asVariable));
  const found = new Set(find.flatMap(foundBy));
  const both = apart.filter((name) => found.has(name));
  if (both.length > 0) {
    throw new DatalogError(`:with names what :find does not, and both name ${written(both)}`);
  }
  return {
    shape,
    find,
    keys: keysFrom(sections, shape, find.length),
    apart,
    inputs,
    rules,
    where,
    listed: listedIn(where, listing),
    leftOut: null,
  };
}

/**
 * Reads a form of a query with the graph written `$`, whatever name its
 * `:in` gives it (`:in $g`). A query reads the one graph, so there is no
 * second source.
 * GAP [[01MASQTYMYMRPVNNKW1NVGE4RE]]
 */
function overTheGraph(inputs: readonly Edn[]): (form: Edn) => Edn {
  const [source, another] = inputs.filter(isSource);
  if (another !== undefined)
    throw refused("a query reads one graph, and this is a second", another);
  const name = source?.v ?? "$";
  const read = (form: Edn): Edn => {
    if (isSource(form)) {
      if (form.v === name) return { k: "sym", v: "$" };
      throw refused(`the graph is ${name} in this query, which has no other source`, form);
    }
    if (form.k === "vec" || form.k === "list" || form.k === "set")
      return { k: form.k, v: form.v.map(read) };
    return form.k === "map"
      ? { k: "map", v: form.v.map(([key, value]) => [read(key), read(value)]) }
      : form;
  };
  return read;
}

function symbolsIn(form: Edn): string[] {
  if (form.k === "sym") return [form.v];
  return form.k === "vec" || form.k === "list" ? form.v.flatMap(symbolsIn) : [];
}

/** The caller's `values`, one for each slot of `:in`, `taken` as it is written, and each fit for it: its rules apart from the rest. */
function inputsOf(
  slots: readonly ("%" | Binding)[],
  values: readonly Value[],
  taken: readonly string[],
  read?: (form: Edn) => Edn,
): Pick<Program, "inputs" | "rules"> {
  if (values.length !== slots.length) {
    throw new DatalogError(
      `:in takes ${taken.length === 0 ? "no input" : taken.join(" ")}, and the query was given ${values.length}`,
    );
  }
  const at = slots.indexOf("%");
  return {
    rules: at === -1 ? new Map() : rulesFrom(values[at], read),
    inputs: slots.flatMap((binding, i) => {
      if (binding === "%") return [];
      const value = values[i];
      const wrong = misfit(binding, value);
      if (wrong !== null) throw new DatalogError(`:in ${wrong}`);
      return [{ binding, value }];
    }),
  };
}

function isSource(form: Edn): form is Extract<Edn, { k: "sym" }> {
  return form.k === "sym" && form.v.startsWith("$");
}

function refuseRepeats(section: string, names: readonly string[]): void {
  const again = names.find((name, i) => names.indexOf(name) < i);
  if (again !== undefined) throw new DatalogError(`${section} names ${again} twice`);
}

/** The variables a find position reads. */
export function foundBy(item: FindItem): string[] {
  if (item.kind === "aggregate") return namesOf(item.args);
  return [item.kind === "var" ? item.name : item.of];
}

/** The children `where` asks for in their order: `[?p <member> ?c]` beside `[?p <place> ?o]`. */
function listedIn(where: readonly ProgramClause[], { member, place }: Listing): Listed[] {
  const edges = (attr: string): Listed[] =>
    where.flatMap((c) =>
      c.kind === "pattern" &&
      c.attr.t === "const" &&
      c.attr.value === attr &&
      c.entity.t === "var" &&
      c.value.t === "var"
        ? [{ parent: c.entity.name, child: c.value.name, member }]
        : [],
    );
  const ordered = new Set(edges(place).map(({ parent }) => parent));
  return edges(member).filter(({ parent }) => ordered.has(parent));
}

/** What names a row's values, in the one spelling of the three a query may write. */
function keysFrom(
  sections: Sections,
  shape: Program["shape"],
  found: number,
): readonly string[] | null {
  const [key, another] = KEYS.filter((each) => sections.has(each));
  if (key === undefined) return null;
  if (another !== undefined) {
    throw new DatalogError(
      `${key} and ${another} name the same values: a query writes one of them`,
    );
  }
  if (shape === "column" || shape === "value") {
    throw new DatalogError(
      `${key} names the values of a row, which [?x ...] and ?x . do not answer`,
    );
  }
  const forms = sections.get(key) ?? [];
  if (forms.length !== found) throw new DatalogError(`${key} names each value :find answers`);
  return forms.map((form) => {
    if (form.k !== "sym") throw refused("not a key", form);
    return form.v;
  });
}

function isSymbol(form: Edn | undefined, name: string): boolean {
  return form?.k === "sym" && form.v === name;
}

function isVariable(form: Edn | undefined): form is Extract<Edn, { k: "sym" }> {
  return form?.k === "sym" && form.v.startsWith("?") && form.v.length > 1;
}

function variableFrom(form: Edn): string {
  if (!isVariable(form)) throw refused("not a variable", form);
  return form.v.slice(1);
}

/** The inputs `:in` calls by one name, as written: what a find position may take its constant from. */
type Given = ReadonlyMap<string, Value>;

function findFrom(forms: readonly Edn[], given: Given): Pick<Program, "shape" | "find"> {
  const item = (form: Edn): FindItem => findItemFrom(form, given);
  const [first, second] = forms;
  if (forms.length === 2 && first !== undefined && isSymbol(second, ".")) {
    return { shape: "value", find: [item(first)] };
  }
  if (forms.length === 1 && first?.k === "vec") {
    const [only, more] = first.v;
    return first.v.length === 2 && only !== undefined && isSymbol(more, "...")
      ? { shape: "column", find: [item(only)] }
      : { shape: "row", find: first.v.map(item) };
  }
  return { shape: "rows", find: forms.map(item) };
}

function findItemFrom(form: Edn, given: Given): FindItem {
  if (isVariable(form)) return { kind: "var", name: form.v.slice(1) };
  if (form.k !== "list") throw refused("cannot find", form);
  const [head, ...args] = form.v;
  if (head?.k !== "sym") throw refused("cannot find", form);
  if (head.v !== "pull") {
    // The `n` of `(min n ?x)` may be an input; the last is what the aggregate is of.
    const argOf = (arg: Edn, i: number): Arg =>
      i < args.length - 1 && isVariable(arg) && given.has(arg.v)
        ? { t: "const", value: given.get(arg.v) }
        : argFrom(arg);
    return { kind: "aggregate", fn: head.v, args: args.map(argOf) };
  }
  // The source may be written first, as in a clause: `(pull $ ?n [*])`.
  const [of, pattern] = isSymbol(args[0], "$") ? args.slice(1) : args;
  if (of === undefined || pattern === undefined)
    throw refused("a pull takes ?n and a pattern", form);
  const isGiven = pattern.k === "sym" && given.has(pattern.v);
  return {
    kind: "pull",
    of: variableFrom(of),
    pattern: pullFrom(isGiven ? patternOf(given.get(pattern.v)) : pattern),
  };
}

/** A pull's pattern as an input gives it: its text, or JSON. */
function patternOf(value: Value): Edn {
  return typeof value === "string" ? ednOf(value, "the pull pattern") : patternIn(value);
}

/** A pattern as JSON: a text is the attribute it says, the `*` where an item stands, or the `...` where a depth does. */
function patternIn(value: Value): Edn {
  if (!Array.isArray(value)) return asEdn(value);
  const nested = (depth: Value): Edn =>
    depth === "..." ? { k: "sym", v: depth } : patternIn(depth);
  const items = value.map((item): Edn => {
    if (item === "*") return { k: "sym", v: item };
    if (!(item instanceof Map)) return asEdn(item);
    return { k: "map", v: Array.from(item, ([attr, depth]) => [asEdn(attr), nested(depth)]) };
  });
  return { k: "vec", v: items };
}

function asEdn(value: Value): Edn {
  if (typeof value === "string") return { k: value.startsWith(":") ? "kw" : "str", v: value };
  if (typeof value === "number") return { k: "num", v: value };
  if (typeof value === "boolean") return { k: "bool", v: value };
  if (Array.isArray(value)) return { k: "vec", v: value.map(asEdn) };
  if (value instanceof Map)
    return { k: "map", v: Array.from(value, ([key, item]) => [asEdn(key), asEdn(item)]) };
  return { k: "sym", v: "nil" };
}

function pullFrom(form: Edn): PullItem[] {
  if (form.k !== "vec")
    throw refused("a pull's pattern is a vector, or an input that is one", form);
  return lastOfEach(
    form.v.flatMap((item) => {
      if (item.k !== "map") return [pullAttr(item)];
      return item.v.map(([attr, nested]) => ({ ...pullAttr(attr), nested: pullDepth(nested) }));
    }),
  );
}

/** Of two items of one attribute under one name, the later. */
function lastOfEach(items: readonly PullItem[]): PullItem[] {
  return [...new Map(items.map((item) => [`${item.attr} ${item.as}`, item])).values()];
}

function pullDepth(form: Edn): NonNullable<PullItem["nested"]> {
  if (isSymbol(form, "...")) return "forever";
  if (isWhole(form)) return form.v;
  if (form.k === "vec") return pullFrom(form);
  throw refused("a pull follows a node by a pattern, a whole number of times, or ...", form);
}

/** A whole number from 1. */
function isWhole(form: Edn): form is Extract<Edn, { k: "num" }> {
  return form.k === "num" && Number.isInteger(form.v) && form.v >= 1;
}

/** `:attr`, `*`, or `[:attr :as … :limit … :default …]`, a list as well. */
function pullAttr(form: Edn): PullItem {
  if (form.k === "kw") return { attr: form.v, as: form.v };
  if (isSymbol(form, "*")) return { attr: "*", as: "*" };
  if (form.k !== "vec" && form.k !== "list") throw refused("cannot pull", form);
  const [attr, ...options] = optionLast(form.v);
  if (attr?.k !== "kw") throw refused("cannot pull", form);
  const item: PullItem = { attr: attr.v, as: attr.v };
  for (let i = 0; i < options.length; i += 2) {
    const [name, value] = [options[i], options[i + 1]];
    if (name?.k !== "kw" || value === undefined) throw refused("cannot pull", form);
    Object.assign(item, pullOption(name.v, value, form));
  }
  return item;
}

/** `(limit :attr 2)` and `(default :attr 0)`, an option's older spelling, as `(:attr :limit 2)`. */
function optionLast(parts: readonly Edn[]): readonly Edn[] {
  const [name, attr, value, ...more] = parts;
  if (name?.k !== "sym" || attr === undefined || value === undefined || more.length > 0)
    return parts;
  return name.v === "limit" || name.v === "default"
    ? [attr, { k: "kw", v: `:${name.v}` }, value]
    : parts;
}

function pullOption(name: string, value: Edn, form: Edn): Partial<PullItem> {
  if (name === ":default") return { otherwise: constantFrom(value) };
  if (name === ":as") {
    if (value.k !== "str" && value.k !== "kw") {
      throw refused("an alias is a text or a keyword", form);
    }
    return { as: value.v };
  }
  if (name === ":limit") {
    if (isWhole(value)) return { limit: value.v };
    if (isSymbol(value, "nil")) return { limit: undefined };
    throw refused("a limit is a whole number from 1, or nil for every value", form);
  }
  throw refused("a pull's options are :as, :limit and :default", form);
}

/** An EDN form as the value it stands for: a keyword is its text, a vector an array, `nil` nothing. */
function constantFrom(form: Edn): Value {
  switch (form.k) {
    case "str":
    case "num":
    case "bool":
    case "kw":
      return form.v;
    case "list":
      if (form.v[0]?.k === "sym" && !isVariable(form.v[0])) {
        throw refused("a call is a clause of its own, as in [(name ?a) ?b], and no value", form);
      }
      return form.v.map(constantFrom);
    case "vec":
      return form.v.map(constantFrom);
    case "map":
      return mapOf(form.v.map(([key, value]) => [constantFrom(key), constantFrom(value)]));
    case "set":
      return setOf(form.v.map(constantFrom));
    case "sym":
      if (form.v === "nil") return undefined;
      if (form.v === "$") return "$";
      throw refused(
        isVariable(form)
          ? "a variable is an argument of its own, as in (vector ?a ?b), and not part of a value"
          : "a name is no value, and a text is written in quotes",
        form,
      );
    default: {
      const _exhaustive: never = form;
      return _exhaustive;
    }
  }
}

function argFrom(form: Edn): Arg {
  if (isVariable(form)) return variable(form.v.slice(1));
  if (isSymbol(form, "_")) return { t: "blank" };
  return { t: "const", value: constantFrom(form) };
}

function bindingFrom(form: Edn): Binding {
  if (isSymbol(form, "_")) return { k: "blank" };
  if (isVariable(form)) return { k: "var", name: form.v.slice(1) };
  if (form.k !== "vec") throw refused("not a binding", form);
  const [first, second] = form.v;
  if (first === undefined) throw refused("not a binding", form);
  if (form.v.length === 2 && isSymbol(second, "..."))
    return { k: "each", item: bindingFrom(first) };
  if (form.v.length === 1 && first.k === "vec") return { k: "each", item: bindingFrom(first) };
  return { k: "tuple", items: form.v.map(bindingFrom) };
}

/** One written form's clauses: one, or an `(and …)`'s own. */
function clauseFrom(form: Edn, before: Names): ProgramClause[] {
  if (form.k !== "vec" && form.k !== "list") throw refused("not a clause", form);
  // The source may be written first: `[$ ?n :node/id ?id]`.
  const parts = isSymbol(form.v[0], "$") ? form.v.slice(1) : form.v;
  const [head, ...rest] = parts;
  if (form.k === "vec") {
    return [head?.k === "list" ? callFrom(parts, form) : patternFrom(parts, form)];
  }
  if (head?.k !== "sym") throw refused("not a clause", form);
  switch (head.v) {
    case "and":
      return conjunctionOf(rest, clauseFrom)(before);
    case "or":
      return [orFrom(null, rest, before, form)];
    case "or-join":
      return [orFrom(headFrom(joinFrom(rest[0], form)), rest.slice(1), before, form)];
    case "not":
      return [notFrom(null, rest, before, form)];
    case "not-join":
      return [notFrom(joinFrom(rest[0], form).map(variableFrom), rest.slice(1), before, form)];
    default: {
      const reach = reachFromEdn(parts);
      if (typeof reach === "string") throw new DatalogError(reach);
      if (reach !== null) return [reachOf(reach)];
      return [{ kind: "rule", name: head.v, args: rest.map(argFrom) }];
    }
  }
}

// GAP [[01MASQV3F8CXQ39HRS0PHAKDJR]]
function patternFrom(parts: readonly Edn[], form: Edn): ProgramClause {
  if (parts.length === 0 || parts.length > 3) {
    throw refused("a pattern is [entity attribute value]", form);
  }
  const [entity, attr, value] = parts;
  if (parts.some((part) => isSymbol(part, "nil")))
    throw refused("nil is no value, so no node holds it, and `_` is any value", form);
  const at = (part: Edn | undefined): Arg => (part === undefined ? { t: "blank" } : argFrom(part));
  return factOf(at(entity), at(attr), at(value));
}

function callFrom(parts: readonly Edn[], form: Edn): ProgramClause {
  const [call, out, ...more] = parts;
  if (call?.k !== "list" || more.length > 0) throw refused("not a clause", form);
  const [fn, ...args] = call.v;
  if (fn?.k !== "sym" || fn.v.startsWith("?")) throw refused("a call names its function", form);
  return {
    kind: "call",
    fn: fn.v,
    args: args.map(argFrom),
    bind: out === undefined ? null : bindingFrom(out),
  };
}

/** The forms of a `-join`'s vector. */
function joinFrom(form: Edn | undefined, clause: Edn): readonly Edn[] {
  if (form?.k !== "vec") throw refused("a join names its variables in a vector", clause);
  return form.v;
}

function headFrom(forms: readonly Edn[]): Head {
  const [first, ...rest] = forms;
  if (first?.k !== "vec") return { names: forms.map(variableFrom), needed: 0 };
  return { names: [...first.v, ...rest].map(variableFrom), needed: first.v.length };
}

function orFrom(join: Head | null, forms: readonly Edn[], before: Names, form: Edn): ProgramClause {
  if (forms.length === 0) throw refused("an or has at least one clause in each branch", form);
  return orOf(
    join,
    forms.map((branch) => conjunctionOf([branch], clauseFrom)),
    before,
  );
}

function notFrom(
  join: string[] | null,
  forms: readonly Edn[],
  before: Names,
  form: Edn,
): ProgramClause {
  if (forms.length === 0) throw refused("a not has at least one clause", form);
  return notOf(join, conjunctionOf(forms, clauseFrom), before);
}

/** A caller's rules, `[[(name ?a ?b) clause…] …]`, by name; a rule's branches are its heads written again. They call the graph as the query does. */
export function rulesFrom(edn: Value, read = overTheGraph([])): Rules {
  if (typeof edn !== "string") {
    throw new DatalogError("the % input must be an EDN rules vector string");
  }
  const form = ednOf(edn, "the rules");
  if (form.k !== "vec") throw refused("rules are a vector, [[(name ?a …) clause …] …]", form);
  const branches = new Map<string, RuleBranch[]>();
  for (const branch of form.v.map(read)) {
    const [head, ...body] = branch.k === "vec" ? branch.v : [];
    const [name, ...args] = head?.k === "list" ? head.v : [];
    if (name?.k !== "sym" || body.length === 0)
      throw refused("a rule is [(name ?a …) clause …]", branch);
    const heads = branches.get(name.v) ?? [];
    const { names, needed } = headFrom(args);
    refuseRepeats(`the rule '${name.v}'`, names.map(asVariable));
    // Its arguments count as bound: what a rule means does not hang on which of them a call knows.
    heads.push({ names, needed, body: conjunctionOf(body, clauseFrom)(new Set(names)) });
    if (heads.some((each) => each.names.length !== names.length || each.needed !== needed)) {
      throw new DatalogError(`the rule '${name.v}' is written with different arguments`);
    }
    branches.set(name.v, heads);
  }
  const rules = withNeeds(branches);
  for (const name of rules.keys()) refuseItsOwnNegation(name, rules);
  return rules;
}

/** The rules `given`, each with what it needs. One that reads another needs what that one does, so they are asked until none needs more. */
function withNeeds(given: ReadonlyMap<string, readonly RuleBranch[]>): Rules {
  const rules = new Map(
    Array.from(given, ([name, branches]) => [name, { branches, needs: new Set<number>() }]),
  );
  for (let grown = true; grown;) {
    grown = false;
    for (const { branches, needs } of rules.values()) {
      const had = needs.size;
      for (const { names, needed, body } of branches) {
        const bound = new Set(body.flatMap((clause) => bindable(clause, rules)));
        for (const [i, name] of names.entries()) if (i < needed || !bound.has(name)) needs.add(i);
      }
      grown ||= needs.size > had;
    }
  }
  return rules;
}

/** The variables `clause` can bind; any other it speaks about has to be bound before it runs. */
export function bindable(clause: ProgramClause, rules: Rules): readonly string[] {
  switch (clause.kind) {
    case "call": {
      const read = new Set(namesOf(clause.args));
      return clause.bind === null ? [] : namesIn(clause.bind).filter((name) => !read.has(name));
    }
    case "rule": {
      const needs = rules.get(clause.name)?.needs;
      const read = new Set(namesOf(clause.args.filter((_, i) => needs?.has(i) === true)));
      return namesOf(clause.args).filter((name) => !read.has(name));
    }
    case "or": {
      const bound = clause.branches.map(
        (branch) => new Set(branch.flatMap((each) => bindable(each, rules))),
      );
      return clause.join.filter((name, i) => i >= clause.needed && bound.every((b) => b.has(name)));
    }
    case "not":
    case "kept":
      return [];
    case "pattern":
    case "reach":
      return variablesOf(clause);
    default: {
      const _exhaustive: never = clause;
      return _exhaustive;
    }
  }
}

/** The rules `clauses` read: those a `not` asks, or those any other clause does. */
function rulesRead(clauses: readonly ProgramClause[], negated: boolean, within = false): string[] {
  return clauses.flatMap((clause) => {
    if (clause.kind === "rule") return within === negated ? [clause.name] : [];
    if (clause.kind === "or") {
      return clause.branches.flatMap((branch) => rulesRead(branch, negated, within));
    }
    return clause.kind === "not" ? rulesRead(clause.clauses, negated, true) : [];
  });
}

/** A rule that holds where it does not hold has no answer. */
function refuseItsOwnNegation(name: string, rules: Rules): void {
  const branchesOf = (rule: string): readonly RuleBranch[] => rules.get(rule)?.branches ?? [];
  const met = new Set(branchesOf(name).flatMap(({ body }) => rulesRead(body, true)));
  for (const each of met) {
    if (each === name) throw new DatalogError(`the rule '${name}' is defined by what it is not`);
    for (const { body } of branchesOf(each)) {
      for (const read of [...rulesRead(body, true), ...rulesRead(body, false)]) met.add(read);
    }
  }
}

/** The variables a clause speaks about in the scope it stands in: an `or`'s or a `not`'s are those it shares. */
function variablesOf(clause: ProgramClause): readonly string[] {
  switch (clause.kind) {
    case "pattern":
      return namesOf([clause.entity, clause.attr, clause.value]);
    case "reach":
      return [clause.from, clause.to];
    case "rule":
      return namesOf(clause.args);
    case "call":
      return [...namesOf(clause.args), ...(clause.bind === null ? [] : namesIn(clause.bind))];
    case "or":
    case "not":
      return clause.join;
    case "kept":
      return [clause.name];
    default: {
      const _exhaustive: never = clause;
      return _exhaustive;
    }
  }
}

export function namesOf(args: readonly Arg[]): string[] {
  return args.flatMap((arg) => (arg.t === "var" ? [arg.name] : []));
}

/** The variables a binding binds. */
export function namesIn(binding: Binding): string[] {
  switch (binding.k) {
    case "var":
      return [binding.name];
    case "blank":
      return [];
    case "tuple":
      return binding.items.flatMap(namesIn);
    case "each":
      return namesIn(binding.item);
    default: {
      const _exhaustive: never = binding;
      return _exhaustive;
    }
  }
}

/** Whether a binding takes something apart item by item, and so can bind its variables more than once. */
export function bindsMany(binding: Binding): boolean {
  return binding.k === "each" || (binding.k === "tuple" && binding.items.some(bindsMany));
}

/** `binding` as a query writes it. */
function bindingText(binding: Binding): string {
  if (binding.k === "var") return asVariable(binding.name);
  if (binding.k === "blank") return "_";
  if (binding.k === "tuple") return `[${binding.items.map(bindingText).join(" ")}]`;
  const item = bindingText(binding.item);
  return binding.item.k === "tuple" ? `[${item}]` : `[${item} ...]`;
}

/**
 * Why `binding` cannot take `value` apart, or null: `[?a ?b]` takes a list no
 * shorter than itself, and `[?x ...]` whatever holds values, or nothing.
 */
export function misfit(binding: Binding, value: Value): string | null {
  if (binding.k === "var" || binding.k === "blank") return null;
  const least = binding.k === "tuple" ? binding.items.length : 0;
  const fits =
    binding.k === "tuple"
      ? Array.isArray(value) && value.length >= least
      : isCollection(value) || value === undefined || value === null;
  if (!fits) {
    const list = binding.k === "tuple" ? `a list of ${least}` : "a list";
    return `${bindingText(binding)} takes ${list}, and was given ${JSON.stringify(plain(value))}`;
  }
  for (const [i, item] of itemsOf(value).entries()) {
    const inner = binding.k === "tuple" ? binding.items[i] : binding.item;
    const wrong = inner === undefined ? null : misfit(inner, item);
    if (wrong !== null) return wrong;
  }
  return null;
}

/** Every function `program` calls, at any depth. */
export function callsOf(clauses: readonly ProgramClause[]): string[] {
  return clauses.flatMap((clause) => {
    if (clause.kind === "call") return [clause.fn];
    if (clause.kind === "or") return clause.branches.flatMap(callsOf);
    return clause.kind === "not" ? callsOf(clause.clauses) : [];
  });
}
