/**
 * A query as the engine runs it: DataScript's dialect of datalog, as data.
 *
 * The IR (`ir/ir.ts`) is the part of the dialect kb stores, edits and reads
 * back; a program is all of it, so a query a person writes by hand runs on the
 * same engine whether or not the IR covers it. {@link programOf} reads either:
 * an IR clause for clause, and raw text through the EDN reader. A form the
 * dialect does not have is a `DatalogError` naming it.
 */
import { DatalogError } from "../datalog-error.ts";
import { ednFault, readEdn, writeEdn, type Edn } from "../ir/edn.ts";
import type { Clause, FindPos, Ir, IrQuery, PredicateArg, PullSpec, Term } from "../ir/ir.ts";
import { reachFromEdn } from "../ir/parse.ts";
import { boundVars, ownClauses } from "../ir/scope.ts";
import { mapOf, setOf, type Value } from "./values.ts";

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
  /** `join` is every variable it shares with the scope around it, whichever way it was written; the rest are its own. */
  | {
      readonly kind: "or";
      readonly join: readonly string[];
      readonly branches: readonly (readonly ProgramClause[])[];
    }
  | {
      readonly kind: "not";
      readonly join: readonly string[];
      readonly clauses: readonly ProgramClause[];
    };

/** A pull's items: an attribute, or `*`; `nested` says how far a reference is followed. */
export interface PullItem {
  readonly attr: string;
  readonly nested?: readonly PullItem[] | "forever" | number;
  readonly as?: Value;
  readonly otherwise?: Value;
  /** How many values are read; `null` is all of them. */
  readonly limit?: number | null;
}

export type FindItem =
  | { readonly kind: "var"; readonly name: string }
  | { readonly kind: "aggregate"; readonly fn: string; readonly args: readonly Arg[] }
  | { readonly kind: "pull"; readonly of: string; readonly pattern: readonly PullItem[] };

/** One branch of a rule: its head's variables and its body. */
export interface RuleBranch {
  readonly params: readonly string[];
  readonly body: readonly ProgramClause[];
}

export type Rules = ReadonlyMap<string, readonly RuleBranch[]>;

/** A parent and its child, by name, where a query asks for the children in their order. */
interface Listed {
  readonly parent: string;
  readonly child: string;
}

export interface Program {
  /** Rows, a column (`[?x ...]`), one row (`[?a ?b]`) or one value (`?x .`). */
  readonly shape: "rows" | "column" | "row" | "value";
  readonly find: readonly FindItem[];
  /** `:keys`: each row is one object, its values under these names; null for rows of values. */
  readonly keys: readonly string[] | null;
  /** `:with`: variables that keep rows apart and are not answered. */
  readonly apart: readonly string[];
  /** The inputs after `$`, in order; `%` is the caller's rules. */
  readonly inputs: readonly ("%" | Binding)[];
  readonly where: readonly ProgramClause[];
  /** The `children` clauses of `where` itself, as written: rows stand by where these children do first. */
  readonly listed: readonly Listed[];
}

export function programOf(ir: Ir): Program {
  return ir.kind === "query" ? fromIr(ir) : fromEdn(ednOf(ir.edn, "the query"));
}

/** `text` as the one EDN value it has to be; a refusal says what is wrong in it and where. */
function ednOf(text: string, what: string): Edn {
  const edn = readEdn(text);
  if (edn === null) throw new DatalogError(`${what}, ${ednFault(text)}`);
  return edn;
}

const variable = (name: string): Arg => ({ t: "var", name });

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

/** The variables a clause can bind; the rest of its own it must be given. */
function boundIn(clause: ProgramClause): readonly string[] {
  if (clause.kind === "call") return clause.bind === null ? [] : namesIn(clause.bind);
  return clause.kind === "not" ? [] : variablesOf(clause);
}

/** Of `names`, those a `-join` lets in; all of them when it is not one. */
function letIn(names: Names, join: readonly string[] | null): Names {
  return join === null ? names : new Set(join.filter((name) => names.has(name)));
}

/** An `or`, or with a `join` an `or-join`: a plain one shares every variable, and each branch must use them all. */
function orOf(
  join: readonly string[] | null,
  branches: readonly Conjunction[],
  before: Names,
): ProgramClause {
  const read = branches.map((branch) => branch(letIn(before, join)));
  if (join !== null) return { kind: "or", join, branches: read };
  const used = read.map((branch) => new Set(branch.flatMap(variablesOf)));
  const all = [...new Set(used.flatMap((names) => [...names]))];
  if (used.some((names) => names.size < all.length)) {
    throw new DatalogError(`All clauses in 'or' must use same set of free vars: ${written(all)}`);
  }
  return { kind: "or", join: all, branches: read };
}

/** A `not`, or with a `join` a `not-join`: a plain one shares what is bound where it is written. */
function notOf(join: readonly string[] | null, body: Conjunction, before: Names): ProgramClause {
  const clauses = body(letIn(before, join));
  if (join !== null) return { kind: "not", join, clauses };
  const names = [...new Set(clauses.flatMap(variablesOf))];
  const shared = names.filter((name) => before.has(name));
  if (shared.length === 0 && names.length > 0) {
    throw new DatalogError(
      `Insufficient bindings: none of ${written(names)} is bound before (not …)`,
    );
  }
  return { kind: "not", join: shared, clauses };
}

function written(names: readonly string[]): string {
  return names.map((name) => `?${name}`).join(", ");
}

function fromIr(ir: IrQuery): Program {
  const inputs = ir.in ?? [];
  return {
    shape: "rows",
    find: irFind(ir),
    keys: null,
    apart: [],
    inputs: inputs.map((slot) => (slot === "%" ? "%" : { k: "var", name: slot })),
    where: conjunctionOf(ir.where, irClause)(new Set(inputs)),
    listed: ir.where.filter((clause) => clause.kind === "children"),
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
  return pattern.flatMap((el) =>
    typeof el === "string"
      ? [{ attr: el }]
      : Object.entries(el).map(([attr, nested]) => ({ attr, nested: irPull(nested) })),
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

function edgeOf(entity: string, attr: string, value: Arg): ProgramClause {
  return { kind: "pattern", entity: variable(entity), attr: { t: "const", value: attr }, value };
}

function irClause(c: Clause, before: Names): ProgramClause[] {
  switch (c.kind) {
    case "pattern":
      return [edgeOf(c.entity, c.attr, irArg(c.value))];
    case "children":
      return [edgeOf(c.parent, ":node/child", variable(c.child))];
    case "reach":
      return [{ ...c, maxHops: c.maxHops ?? Infinity }];
    case "rule":
      return [{ kind: "rule", name: c.name, args: c.args.map(irArg) }];
    case "predicate": {
      const bind = c.bind === undefined ? null : ({ k: "var", name: c.bind } as const);
      return [{ kind: "call", fn: c.fn, args: c.args.map(irArg), bind }];
    }
    case "or": {
      const branches = c.branches.map((branch) => conjunctionOf(branch, irClause));
      return [orOf(c.join ?? null, branches, before)];
    }
    case "not":
      return [notOf(c.join ?? null, conjunctionOf(c.clauses, irClause), before)];
    default: {
      const _exhaustive: never = c;
      return _exhaustive;
    }
  }
}

/** A query's sections by keyword, from its vector or its map form. */
type Sections = ReadonlyMap<string, readonly Edn[]>;

/** The sections that name a row's values, which DataScript reads in three spellings of one name. */
const KEYS = [":keys", ":strs", ":syms"];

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

function fromEdn(query: Edn): Program {
  const sections = sectionsOf(query);
  const { shape, find } = findFrom(sections.get(":find") ?? []);
  if (find.length === 0) throw new DatalogError("a query finds something: [:find ?x :where …]");
  if ((sections.get(":where") ?? []).length === 0) {
    throw new DatalogError("a query says where it looks: [:find ?x :where …]");
  }
  const inputs = (sections.get(":in") ?? []).flatMap((slot) =>
    isSymbol(slot, "$") ? [] : [isSymbol(slot, "%") ? ("%" as const) : bindingFrom(slot)],
  );
  const where = conjunctionOf(
    sections.get(":where") ?? [],
    clauseFrom,
  )(new Set(inputs.flatMap((slot) => (slot === "%" ? [] : namesIn(slot)))));
  return {
    shape,
    find,
    keys: keysFrom(
      KEYS.flatMap((key) => sections.get(key) ?? []),
      find,
    ),
    apart: (sections.get(":with") ?? []).map(variableFrom),
    inputs,
    where,
    listed: listedIn(where),
  };
}

/** The children `where` asks for in their order: `[?p :node/child ?c]` beside `[?p :node/child-order ?o]`. */
function listedIn(where: readonly ProgramClause[]): Listed[] {
  const edges = (attr: string): Listed[] =>
    where.flatMap((c) =>
      c.kind === "pattern" &&
      c.attr.t === "const" &&
      c.attr.value === attr &&
      c.entity.t === "var" &&
      c.value.t === "var"
        ? [{ parent: c.entity.name, child: c.value.name }]
        : [],
    );
  const ordered = new Set(edges(":node/child-order").map(({ parent }) => parent));
  return edges(":node/child").filter(({ parent }) => ordered.has(parent));
}

function keysFrom(forms: readonly Edn[], find: readonly FindItem[]): readonly string[] | null {
  if (forms.length === 0) return null;
  if (forms.length !== find.length) throw new DatalogError(":keys names each value :find answers");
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

function findFrom(forms: readonly Edn[]): Pick<Program, "shape" | "find"> {
  const [first, second] = forms;
  if (forms.length === 2 && first !== undefined && isSymbol(second, ".")) {
    return { shape: "value", find: [findItemFrom(first)] };
  }
  if (forms.length === 1 && first?.k === "vec") {
    const [only, more] = first.v;
    return first.v.length === 2 && only !== undefined && isSymbol(more, "...")
      ? { shape: "column", find: [findItemFrom(only)] }
      : { shape: "row", find: first.v.map(findItemFrom) };
  }
  return { shape: "rows", find: forms.map(findItemFrom) };
}

function findItemFrom(form: Edn): FindItem {
  if (isVariable(form)) return { kind: "var", name: form.v.slice(1) };
  if (form.k !== "list") throw refused("cannot find", form);
  const [head, ...args] = form.v;
  if (head?.k !== "sym") throw refused("cannot find", form);
  if (head.v !== "pull") return { kind: "aggregate", fn: head.v, args: args.map(argFrom) };
  // The source may be written first, as in a clause: `(pull $ ?n [*])`.
  const [of, pattern] = isSymbol(args[0], "$") ? args.slice(1) : args;
  if (of === undefined || pattern === undefined)
    throw refused("a pull takes ?n and a pattern", form);
  return { kind: "pull", of: variableFrom(of), pattern: pullFrom(pattern) };
}

function pullFrom(form: Edn): PullItem[] {
  if (form.k !== "vec") throw refused("a pull pattern is a vector", form);
  return form.v.flatMap((item) => {
    if (item.k !== "map") return [pullAttr(item)];
    return item.v.map(([attr, nested]) => ({ ...pullAttr(attr), nested: pullDepth(nested) }));
  });
}

function pullDepth(form: Edn): NonNullable<PullItem["nested"]> {
  if (isSymbol(form, "...")) return "forever";
  if (form.k === "num") return form.v;
  return pullFrom(form);
}

/** `:attr`, `*`, or `[:attr :as … :limit … :default …]` and its list spelling. */
function pullAttr(form: Edn): PullItem {
  if (form.k === "kw") return { attr: form.v };
  if (isSymbol(form, "*")) return { attr: "*" };
  if (form.k !== "vec" && form.k !== "list") throw refused("cannot pull", form);
  const legacy = form.v[0]?.k === "sym" ? form.v[0].v : null;
  const [attr, ...options] = legacy === null ? form.v : form.v.slice(1);
  if (attr?.k !== "kw") throw refused("cannot pull", form);
  if (legacy !== null) {
    const [value] = options;
    if (value === undefined) throw refused("cannot pull", form);
    return { attr: attr.v, ...pullOption(`:${legacy}`, value, form) };
  }
  const item: PullItem = { attr: attr.v };
  for (let i = 0; i < options.length; i += 2) {
    const [name, value] = [options[i], options[i + 1]];
    if (name?.k !== "kw" || value === undefined) throw refused("cannot pull", form);
    Object.assign(item, pullOption(name.v, value, form));
  }
  return item;
}

function pullOption(name: string, value: Edn, form: Edn): Partial<PullItem> {
  if (name === ":as") return { as: constantFrom(value) };
  if (name === ":default") return { otherwise: constantFrom(value) };
  if (name === ":limit") return { limit: value.k === "num" ? value.v : null };
  throw refused("unknown pull option", form);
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
      return [orFrom(joinFrom(rest[0], form), rest.slice(1), before, form)];
    case "not":
      return [notFrom(null, rest, before, form)];
    case "not-join":
      return [notFrom(joinFrom(rest[0], form), rest.slice(1), before, form)];
    default: {
      const reach = reachFromEdn(parts);
      if (typeof reach === "string") throw new DatalogError(reach);
      if (reach !== null) return irClause(reach, before);
      return [{ kind: "rule", name: head.v, args: rest.map(argFrom) }];
    }
  }
}

function patternFrom(parts: readonly Edn[], form: Edn): ProgramClause {
  if (parts.length === 0 || parts.length > 3) {
    throw refused("a pattern is [entity attribute value]", form);
  }
  const [entity, attr, value] = parts;
  const at = (part: Edn | undefined): Arg => (part === undefined ? { t: "blank" } : argFrom(part));
  return { kind: "pattern", entity: at(entity), attr: at(attr), value: at(value) };
}

function callFrom(parts: readonly Edn[], form: Edn): ProgramClause {
  const [call, out, ...more] = parts;
  if (call?.k !== "list" || more.length > 0) throw refused("not a clause", form);
  const [fn, ...args] = call.v;
  if (fn?.k !== "sym") throw refused("not a call", form);
  return {
    kind: "call",
    fn: fn.v,
    args: args.map(argFrom),
    bind: out === undefined ? null : bindingFrom(out),
  };
}

/** A `-join`'s variables. Those a caller must bind may be written first in a vector: `[[?a] ?b]`. */
function joinFrom(form: Edn | undefined, clause: Edn): string[] {
  if (form?.k !== "vec") throw refused("a join names its variables in a vector", clause);
  return form.v.flatMap((item) => (item.k === "vec" ? item.v : [item])).map(variableFrom);
}

function orFrom(
  join: string[] | null,
  forms: readonly Edn[],
  before: Names,
  form: Edn,
): ProgramClause {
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

/** A caller's rules, `[[(name ?a ?b) clause…] …]`, by name; a rule's branches are its heads written again. */
export function rulesFrom(edn: string): Rules {
  const form = ednOf(edn, "the rules");
  if (form.k !== "vec") throw refused("rules are a vector, [[(name ?a …) clause …] …]", form);
  const rules = new Map<string, RuleBranch[]>();
  for (const branch of form.v) {
    const [head, ...body] = branch.k === "vec" ? branch.v : [];
    const [name, ...params] = head?.k === "list" ? head.v : [];
    if (name?.k !== "sym" || body.length === 0)
      throw refused("a rule is [(name ?a …) clause …]", branch);
    const heads = rules.get(name.v) ?? [];
    const names = params.map(variableFrom);
    // Its parameters count as bound: what a rule means does not hang on which of them a call knows.
    heads.push({ params: names, body: conjunctionOf(body, clauseFrom)(new Set(names)) });
    if (heads.some((each) => each.params.length !== heads[0]?.params.length)) {
      throw new DatalogError(`the rule '${name.v}' is written with different numbers of arguments`);
    }
    rules.set(name.v, heads);
  }
  for (const [name, heads] of rules) refuseItsOwnNegation(name, heads, rules);
  return rules;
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
function refuseItsOwnNegation(name: string, heads: readonly RuleBranch[], rules: Rules): void {
  const met = new Set(heads.flatMap(({ body }) => rulesRead(body, true)));
  for (const each of met) {
    if (each === name) throw new DatalogError(`the rule '${name}' is defined by what it is not`);
    for (const { body } of rules.get(each) ?? []) {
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
    default: {
      const _exhaustive: never = clause;
      return _exhaustive;
    }
  }
}

function namesOf(args: readonly Arg[]): string[] {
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

/** Every function `program` calls, at any depth. */
export function callsOf(clauses: readonly ProgramClause[]): string[] {
  return clauses.flatMap((clause) => {
    if (clause.kind === "call") return [clause.fn];
    if (clause.kind === "or") return clause.branches.flatMap(callsOf);
    return clause.kind === "not" ? callsOf(clause.clauses) : [];
  });
}
