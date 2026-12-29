/**
 * A program that leaves some of the graph's nodes out: those under one node,
 * at any depth, as a host's place for what was deleted holds them. They are
 * left out inside the query, by a `kept` clause for a node of it, so a count,
 * a sum and a `not` leave them out as the rows do.
 *
 * A node is asked about where the query answers with it, or reads something
 * off it on the way to its answer. One it reads only as a value of another
 * is not: a task keeps its place in a list whatever became of its status. So
 * while nothing else points into what is left out, the answer is the one the
 * graph would give without it, which is what the tests hold it to.
 */
import {
  foundBy,
  namesIn,
  namesOf,
  variable,
  type Arg,
  type LeftOut,
  type Program,
  type ProgramClause,
} from "./program.ts";

/** That `to` is a value of `from`, of an attribute or of a call; `names` where it is the id of a variable. */
interface Link {
  readonly from: string;
  readonly to: string;
  readonly names: boolean;
}

/** A conjunction as it was read: every variable by its name, and a blank or a constant by one no query can write. */
interface Reading {
  /** The nodes something is read off. */
  readonly nodes: ReadonlySet<string>;
  /** What the query names itself. */
  readonly named: ReadonlySet<string>;
  readonly links: readonly Link[];
  /** Its clauses, and that each of `asked` is kept. */
  readonly keeping: (asked: readonly string[]) => ProgramClause[];
}

/** What a rule, or an `or`, says of its arguments, by their places: which are nodes, and which is always a value of which. */
interface Said {
  readonly nodes: readonly number[];
  readonly links: readonly (readonly [number, number])[];
}

/** What `name` leads to, through however many links. */
function ledTo(links: readonly Link[], name: string): ReadonlySet<string> {
  const met = new Set<string>();
  const follow = (at: string): void => {
    for (const { from, to } of links) if (from === at) met.add(to);
  };
  follow(name);
  for (const each of met) follow(each);
  return met;
}

/** What branches that name the same arguments, each its own way, say of them together. */
function saidBy(
  branches: readonly { readonly names: readonly string[]; readonly reading: Reading }[],
): Said {
  const places = [...(branches[0]?.names ?? []).keys()];
  const leads = branches.map(({ names, reading }) => {
    const from = names.map((name) => ledTo(reading.links, name));
    return (i: number, j: number) => from[i]?.has(names[j] ?? "") === true;
  });
  return {
    nodes: places.filter((i) =>
      branches.some(({ names, reading }) => reading.nodes.has(names[i] ?? "")),
    ),
    links: places.flatMap((i) =>
      places.flatMap((j) => (leads.every((each) => each(i, j)) ? [[i, j] as const] : [])),
    ),
  };
}

/**
 * The nodes of a conjunction to ask about, given what is found in it and,
 * among that, the nodes its rows are: those; and of the rest, but for what
 * the query names itself, each it answers with that is no value of another it
 * answers with, and each it reads on the way that is a value of none.
 */
function askedOf(
  { nodes, named, links }: Reading,
  found: readonly string[],
  rows: readonly string[],
): string[] {
  /** The node `name` is, or those it is read off. */
  const nodesOf = (name: string): string[] => {
    const met = new Set([name]);
    for (const at of met)
      if (!nodes.has(at)) for (const { from, to } of links) if (to === at) met.add(from);
    return [...met].filter((at) => nodes.has(at));
  };
  const answered = new Set([...rows, ...found.flatMap(nodesOf)]);
  const isValueOf = (among: ReadonlySet<string>, name: string): boolean =>
    [...among].some((of) => ledTo(links, of).has(name) && !ledTo(links, name).has(of));
  return [...new Set([...rows, ...nodes])].filter((name) => {
    if (rows.includes(name) || named.has(name)) return rows.includes(name);
    return !isValueOf(answered.has(name) ? answered : nodes, name);
  });
}

/** The nodes `program`'s rows are, one each: what its first column is, or is the id of. None where they are totals. */
function rowsOf({ find }: Program, links: readonly Link[]): string[] {
  if (find.length > 1 && find.some(({ kind }) => kind === "aggregate")) return [];
  const [first] = find.flatMap(foundBy);
  const ids = links.flatMap(({ from, to, names }) => (names && to === first ? [from] : []));
  return ids.length > 0 || first === undefined ? ids : [first];
}

/** The arguments of a clause by name, and them again with every blank among `asked` written by its name. */
interface Named {
  readonly names: readonly string[];
  readonly written: (asked: readonly string[]) => Arg[];
}

/** What a conjunction is read into, clause by clause. */
interface Found {
  readonly nodes: Set<string>;
  readonly named: Set<string>;
  readonly links: Link[];
}

/** Read `said`, of the arguments `names`, into what is `found`. */
function sayOf(names: readonly string[], said: Said | undefined, found: Found): void {
  const at = (i: number): string => names[i] ?? "";
  for (const i of said?.nodes ?? []) found.nodes.add(at(i));
  for (const [i, j] of said?.links ?? [])
    found.links.push({ from: at(i), to: at(j), names: false });
}

/** A clause again, with each of `asked` that it left blank written. */
type Again = (asked: readonly string[]) => ProgramClause;

/** Reads the conjunctions of a program, a rule by what it says of its arguments. */
class Reader {
  readonly #program: Program;
  readonly #leftOut: LeftOut;
  readonly #rules = new Map<string, Said>();
  #unwritten = 0;

  constructor(program: Program, leftOut: LeftOut) {
    this.#program = program;
    this.#leftOut = leftOut;
    // A rule may read itself, so what each says is asked until none says otherwise: of nodes from none up, of links from all down.
    for (const [name, { branches }] of program.rules) {
      const places = [...(branches[0]?.names ?? []).keys()];
      this.#rules.set(name, {
        nodes: [],
        links: places.flatMap((i) => places.map((j) => [i, j] as const)),
      });
    }
    for (let settled = false; !settled;) {
      settled = true;
      for (const [name, { branches }] of program.rules) {
        const was = this.#rules.get(name);
        const said = saidBy(
          branches.map(({ names, body }) => ({ names, reading: this.read(body) })),
        );
        settled &&=
          said.nodes.length === was?.nodes.length && said.links.length === was.links.length;
        this.#rules.set(name, said);
      }
    }
  }

  /** `clauses` in a scope that shares only `join` with what is around it: asked of the nodes it has to itself. */
  within(clauses: readonly ProgramClause[], join: readonly string[]) {
    const reading = this.read(clauses);
    const asked = askedOf(reading, join, []).filter((name) => !join.includes(name));
    return { names: join, reading, clauses: reading.keeping(asked) };
  }

  read(clauses: readonly ProgramClause[]): Reading {
    const found: Found = { nodes: new Set(), named: new Set(), links: [] };
    const again = clauses.map((clause) => this.#clause(clause, found));
    return {
      ...found,
      keeping: (asked) => [
        ...again.map((clause) => clause(asked)),
        ...asked.map((name) => ({ kind: "kept", name }) as const),
      ],
    };
  }

  #byName(args: readonly Arg[], { named }: Found): Named {
    const names = args.map((arg) => {
      if (arg.t === "var") return arg.name;
      this.#unwritten += 1;
      const name = `_ ${this.#unwritten}`;
      if (arg.t === "const") named.add(name);
      return name;
    });
    const written = (asked: readonly string[]): Arg[] =>
      args.map((arg, i) => {
        const name = names[i] ?? "";
        return arg.t === "blank" && asked.includes(name) ? variable(name) : arg;
      });
    return { names, written };
  }

  #clause(c: ProgramClause, found: Found): Again {
    const { nodes, named, links } = found;
    const { id, member } = this.#leftOut;
    switch (c.kind) {
      case "pattern": {
        const { names, written } = this.#byName([c.entity, c.value], found);
        const [from = "", to = ""] = names;
        const attr = c.attr.t === "const" ? c.attr.value : undefined;
        nodes.add(from);
        // A member of a node is a node of its own, and no value of it.
        if (attr === member) nodes.add(to);
        else links.push({ from, to, names: attr === id && c.entity.t !== "const" });
        if (attr === id && c.value.t === "const") named.add(from);
        return (asked) => {
          const [entity = c.entity, value = c.value] = written(asked);
          return { ...c, entity, value };
        };
      }
      case "reach":
        nodes.add(c.from).add(c.to);
        if (c.edge !== member) links.push({ from: c.from, to: c.to, names: false });
        return () => c;
      case "rule": {
        const { names, written } = this.#byName(c.args, found);
        sayOf(names, this.#rules.get(c.name), found);
        // A blank where the rule has to be given one is refused as it is written.
        const needs = this.#program.rules.get(c.name)?.needs;
        return (asked) => ({
          ...c,
          args: written(asked).map((arg, i) => (needs?.has(i) === true ? (c.args[i] ?? arg) : arg)),
        });
      }
      case "call":
        for (const to of c.bind === null ? [] : namesIn(c.bind))
          for (const from of namesOf(c.args)) links.push({ from, to, names: false });
        return () => c;
      case "or": {
        const branches = c.branches.map((branch) => this.within(branch, c.join));
        sayOf(c.join, saidBy(branches), found);
        return () => ({ ...c, branches: branches.map((branch) => branch.clauses) });
      }
      case "not":
        return () => ({ ...c, clauses: this.within(c.clauses, c.join).clauses });
      case "kept":
        return () => c;
      default: {
        const _exhaustive: never = c;
        return _exhaustive;
      }
    }
  }
}

/** `program`, asked without the nodes `leftOut` says. */
export function leavingOut(program: Program, leftOut: LeftOut): Program {
  const reader = new Reader(program, leftOut);
  const where = reader.read(program.where);
  const named = new Set([
    ...where.named,
    ...program.inputs.flatMap(({ binding }) => namesIn(binding)),
  ]);
  const found = program.find.flatMap(foundBy);
  const asked = askedOf({ ...where, named }, found, rowsOf(program, where.links));
  return {
    ...program,
    leftOut,
    rules: new Map(
      Array.from(program.rules, ([name, rule]) => [
        name,
        {
          ...rule,
          branches: rule.branches.map((branch) => ({
            ...branch,
            body: reader.within(branch.body, branch.names).clauses,
          })),
        },
      ]),
    ),
    where: where.keeping(asked),
  };
}
