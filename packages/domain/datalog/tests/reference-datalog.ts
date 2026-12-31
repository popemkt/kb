/**
 * Datalog by its definition, for the engine's property to be held to: every
 * fact in one list, every clause tried against every binding, no index, no
 * plan. It answers a {@link Program} the engine's own front end read, and
 * shares nothing else with it.
 */
import type { StatedFact } from "@kb/datalog";
import type { Arg, LeftOut, Program, ProgramClause, Rule, Rules } from "../src/program.ts";
import { ID } from "./memory-facts.ts";

/** A node as a value: one object for each, so no text or number is equal to it. */
interface Ref {
  readonly ref: string;
}

type Fact = readonly [Ref, string, unknown];
type Row = Readonly<Record<string, unknown>>;

interface Model {
  readonly facts: readonly Fact[];
  /** Each rule's rows: every tuple its branches hold for. */
  readonly rules: ReadonlyMap<string, readonly unknown[][]>;
  /** The nodes a program leaves out. */
  readonly out: ReadonlySet<unknown>;
}

/** The facts as stated, each entity one object wherever it is named. */
function factsOf(stated: readonly StatedFact[]): Fact[] {
  const refs = new Map(stated.map(([id]) => [id, { ref: id }]));
  const entity = (id: string): Ref => refs.get(id) ?? { ref: id };
  const meant = (value: unknown): unknown => {
    if (!Array.isArray(value)) return value;
    const [attr, id]: readonly unknown[] = value;
    return attr === ID && typeof id === "string" ? entity(id) : value.map(meant);
  };
  return stated.map(([id, attr, value]): Fact => [entity(id), attr, meant(value)]);
}

/** `row`, unless it was bound to something else. */
const rowsOf = (row: Row | null): Row[] => (row === null ? [] : [row]);

/** `row` with `arg` bound to `value`, or null where it is bound to another. */
function bound(row: Row | null, arg: Arg, value: unknown): Row | null {
  if (row === null || arg.t === "blank") return row;
  if (arg.t === "const") return arg.value === value ? row : null;
  if (!(arg.name in row)) return { ...row, [arg.name]: value };
  return row[arg.name] === value ? row : null;
}

const only = (row: Row, names: readonly string[]): Row =>
  Object.fromEntries(names.flatMap((name) => (name in row ? [[name, row[name]]] : [])));

/** How two texts or two numbers stand; values of different kinds are in no order. */
function order(a: unknown, b: unknown): number | undefined {
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a !== "string" || typeof b !== "string") return undefined;
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

const TESTS: Readonly<Record<string, (a: unknown, b: unknown) => boolean>> = {
  "=": (a, b) => a === b,
  "not=": (a, b) => a !== b,
  "<": (a, b) => (order(a, b) ?? 0) < 0,
  ">=": (a, b) => (order(a, b) ?? -1) >= 0,
  "my/includes-ci?": (a, b) =>
    typeof a === "string" && typeof b === "string" && a.toLowerCase().includes(b.toLowerCase()),
};

/** Whether `clause` can be tried yet: a call and a not read what others bind. */
function ready(clause: ProgramClause, row: Row): boolean {
  if (clause.kind === "kept") return clause.name in row;
  if (clause.kind === "call") return clause.args.every((arg) => arg.t !== "var" || arg.name in row);
  return clause.kind !== "not" || clause.join.every((name) => name in row);
}

/** `row` as every clause lets it grow: each distinct row once, so a wide query stays a small one. */
function solve(clauses: readonly ProgramClause[], row: Row, model: Model): Row[] {
  let rows = [row];
  let left = [...clauses];
  while (left.length > 0 && rows[0] !== undefined) {
    const [first] = rows;
    const next = left.find((clause) => ready(clause, first));
    if (next === undefined) throw new Error("a clause was never ready");
    left = left.filter((clause) => clause !== next);
    const grown = rows.flatMap((each) => tried(next, each, model));
    rows = [...new Map(grown.map((each) => [rowKey(each), each])).values()];
  }
  return rows;
}

const rowKey = (row: Row): string =>
  keyOf(
    Object.keys(row)
      .toSorted()
      .map((name) => row[name]),
  );

function tried(clause: ProgramClause, row: Row, model: Model): Row[] {
  const { facts, rules, out } = model;
  switch (clause.kind) {
    case "pattern":
      return facts.flatMap(([e, a, v]) =>
        rowsOf(bound(bound(bound(row, clause.entity, e), clause.attr, a), clause.value, v)),
      );
    case "call": {
      const [a, b, c] = clause.args.map((arg) =>
        arg.t === "var" ? row[arg.name] : arg.t === "const" ? arg.value : undefined,
      );
      const holds =
        clause.fn === "missing?"
          ? !facts.some(
              // A reference to no node is a text, and no node holds anything of it.
              ([e, attr, v]) =>
                (attr === c && e === b) ||
                (otherEnd(attr) === c && v === b && typeof v === "object" && !out.has(e)),
            )
          : TESTS[clause.fn]?.(a, b) === true;
      return holds ? [row] : [];
    }
    case "reach": {
      const [from, to]: Arg[] = [clause.from, clause.to].map((name) => ({ t: "var", name }));
      if (from === undefined || to === undefined) return [];
      return facts
        .filter(([, a]) => a === ID)
        .flatMap(([start]) =>
          [...walked(facts, start, clause.edge, clause.maxHops)].flatMap((end) =>
            rowsOf(bound(bound(row, from, start), to, end)),
          ),
        );
    }
    case "rule":
      return (rules.get(clause.name) ?? []).flatMap((args) =>
        rowsOf(clause.args.reduce<Row | null>((r, arg, i) => bound(r, arg, args[i]), row)),
      );
    case "or":
      return clause.branches.flatMap((branch) =>
        solve(branch, only(row, clause.join), model).map((each) => ({
          ...row,
          ...only(each, clause.join),
        })),
      );
    case "kept":
      return out.has(row[clause.name]) ? [] : [row];
    case "not":
      return solve(clause.clauses, only(row, clause.join), model).length > 0 ? [] : [row];
    default: {
      const _exhaustive: never = clause;
      return _exhaustive;
    }
  }
}

/** `:node/_child` for `:node/child`: how a call names an attribute from its other end. */
const otherEnd = (attr: string): string => attr.replace("/", "/_");

function walked(facts: readonly Fact[], start: Ref, edge: string, hops: number): Set<Ref> {
  const step = (from: ReadonlySet<Ref>): Set<Ref> =>
    new Set(
      facts.flatMap(([e, a, v]) =>
        a === edge && from.has(e) ? facts.flatMap(([n]) => (n === v ? [n] : [])) : [],
      ),
    );
  const met = step(new Set([start]));
  for (let hop = 1; hop < hops; hop += 1) {
    const before = met.size;
    for (const n of step(met)) met.add(n);
    if (met.size === before) break;
  }
  return met;
}

const keyOf = (values: readonly unknown[]): string => JSON.stringify(values);

/**
 * Every rule's rows. The rules written so far grow together until no branch
 * adds a row, then the next joins them, so a `not` reads a rule already whole:
 * the rules under test write what they negate first.
 */
function rowsOfRules(rules: Rules, { facts, out }: Omit<Model, "rules">): Model["rules"] {
  const rows = new Map<string, unknown[][]>();
  const written = [...rules];
  for (let count = 1; count <= written.length; count += 1) {
    while (written.slice(0, count).some((rule) => grew(rule, { facts, rules: rows, out }, rows)));
  }
  return rows;
}

function grew(
  [name, { branches }]: [string, Rule],
  model: Model,
  rows: Map<string, unknown[][]>,
): boolean {
  const before = rows.get(name) ?? [];
  const made = branches.flatMap(({ names, body }) =>
    solve(body, {}, model).map((row) => names.map((param) => row[param])),
  );
  const all = new Map([...before, ...made].map((args) => [keyOf(args), args]));
  rows.set(name, [...all.values()]);
  return all.size > before.length;
}

/** What datalog's definition answers over the facts `stated`. */
export class ReferenceDatalog {
  readonly #model: Model;

  constructor(stated: readonly StatedFact[], rules: Rules, leftOut: LeftOut | null = null) {
    const facts = factsOf(stated);
    const out = new Set(
      facts.flatMap(([e, a, v]) =>
        leftOut !== null && a === ID && typeof v === "string" && leftOut.tops.includes(v)
          ? [...walked(facts, e, leftOut.member, Infinity)]
          : [],
      ),
    );
    this.#model = { facts, out, rules: rowsOfRules(rules, { facts, out }) };
  }

  /** The distinct rows `program` answers, a node as its id, each as JSON, in the order DESIGN.md gives them. */
  rows(program: Program): string[] {
    const names = program.find.flatMap((item) => (item.kind === "var" ? [item.name] : []));
    const nodes = names.filter((name) => namesNode(name, program.where));
    const by = [...nodes, ...names.filter((name) => !nodes.includes(name))];
    const found = solve(program.where, {}, this.#model)
      .map((row) => ({
        row,
        stands: [
          ...program.listed.flatMap(({ parent, child }) => this.#place(row[parent], row[child])),
          ...by.map((name) => row[name]),
        ],
      }))
      .toSorted((a, b) => standing(a.stands, b.stands));
    return [...new Set(found.map(({ row }) => keyOf(names.map((name) => row[name]))))].map((key) =>
      keyOf((JSON.parse(key) as unknown[]).map(idOf)),
    );
  }

  /** The parent, and where it lists the child. */
  #place(parent: unknown, child: unknown): unknown[] {
    const listed = this.#model.facts.flatMap(([e, a, v]) =>
      e === parent && a === ":node/child" ? [v] : [],
    );
    return [parent, listed.indexOf(child)];
  }
}

/** Whether a pattern of `where` itself reads a fact of `name`, or of the node whose id it is. */
function namesNode(name: string, where: readonly ProgramClause[]): boolean {
  const is = (arg: Arg): boolean => arg.t === "var" && arg.name === name;
  return where.some(
    (c) =>
      c.kind === "pattern" &&
      (is(c.entity) ||
        (c.entity.t === "var" && is(c.value) && c.attr.t === "const" && c.attr.value === ID)),
  );
}

/** The values two rows stand by, compared left to right: kind by kind, then within it. */
function standing(a: readonly unknown[], b: readonly unknown[]): number {
  const KINDS = ["boolean", "number", "string", "object"];
  for (const [i, each] of a.entries()) {
    const kinds = KINDS.indexOf(typeof each) - KINDS.indexOf(typeof b[i]);
    if (kinds !== 0) return kinds;
    const [x, y] = [idOf(each), idOf(b[i])];
    const stands = typeof x === "boolean" ? Number(x) - Number(y) : (order(x, y) ?? 0);
    if (stands !== 0) return stands;
  }
  return 0;
}

function idOf(value: unknown): unknown {
  return typeof value === "object" && value !== null && "ref" in value ? value.ref : value;
}
