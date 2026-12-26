/**
 * A query as one way of saying it: the same clauses in the order `lowerIr`
 * writes them, so `lift` (`conditions.ts`) reads what a query asks and not
 * the order a person typed it in.
 *
 * The clauses of a conjunction hold together or not at all, whatever order
 * they stand in, and the engine runs them in an order of its own
 * (`plan.ts` of `@kb/datalog`). So a query that runs answers the same nodes
 * rearranged, which is a property of `conditions.test.ts`. One the engine
 * refuses as it is typed, such as a plain `not` before the clause that binds
 * its node, reads as what it says.
 */
import type { Clause, IrQuery, PatternClause, PredicateArg, Term } from "@kb/datalog";

/** What every node has: a clause that asks only that one is there says nothing. */
const ALWAYS_HELD: ReadonlySet<string> = new Set([
  ":node/id",
  ":node/text",
  ":node/created-at",
  ":node/updated-at",
]);

const nameIn = (term: Term | PredicateArg): string[] => (term.t === "var" ? [term.name] : []);

/** The variables `clause` shares with the clauses beside it: a `-join`'s are its vector's. */
function varsOf(clause: Clause): string[] {
  switch (clause.kind) {
    case "pattern":
      return [clause.entity, ...nameIn(clause.value)];
    case "children":
      return [clause.parent, clause.child, clause.order];
    case "reach":
      return [clause.from, clause.to];
    case "rule":
      return clause.args.flatMap(nameIn);
    case "predicate":
      return [...clause.args.flatMap(nameIn), ...(clause.bind === undefined ? [] : [clause.bind])];
    case "or":
      return clause.join ?? clause.branches.flat().flatMap(varsOf);
    case "not":
      return clause.join ?? clause.clauses.flatMap(varsOf);
    default: {
      const _exhaustive: never = clause;
      return _exhaustive;
    }
  }
}

/** A conjunction being arranged: the variable its nodes are, and the variables read outside it. */
interface Scope {
  readonly subject: string;
  readonly outside: ReadonlySet<string>;
}

/** Whether an `or` or `not` shares the subject alone: its vector says so, or, written plain, it reads the rest of its variables alone. */
function sharesOnly(
  clause: Extract<Clause, { kind: "or" | "not" }>,
  subject: string,
  own: (name: string) => boolean,
): boolean {
  if (clause.join !== undefined) return clause.join.length === 1 && clause.join[0] === subject;
  const shared = varsOf(clause);
  return shared.includes(subject) && shared.every((name) => name === subject || own(name));
}

/**
 * `clause` with what only it reads made its own: a value nothing else reads
 * is `_`, and a plain `or` or `not` that shares the subject alone is the
 * `-join` over it. Inside a `-join`, its own conjunctions are arranged.
 */
function ownForm(clause: Clause, { subject, outside }: Scope): Clause {
  const own = (name: string) => name !== subject && !outside.has(name);
  if (clause.kind === "pattern") {
    const { value } = clause;
    return value.t === "var" && value.name !== clause.entity && own(value.name)
      ? { ...clause, value: { t: "blank" } }
      : clause;
  }
  if (clause.kind !== "or" && clause.kind !== "not") return clause;
  if (!sharesOnly(clause, subject, own)) return clause;
  const inside: Scope = { subject, outside: new Set() };
  return clause.kind === "or"
    ? { ...clause, join: [subject], branches: clause.branches.map((b) => conjunction(b, inside)) }
    : { ...clause, join: [subject], clauses: conjunction(clause.clauses, inside) };
}

/** The clauses each connected to the next by a variable that is not the subject: one condition's. */
function rowsOf(clauses: readonly Clause[], subject: string): Clause[][] {
  let rows: { vars: Set<string>; clauses: Clause[] }[] = [];
  for (const clause of clauses) {
    const vars = new Set(varsOf(clause).filter((name) => name !== subject));
    const row = { vars, clauses: [clause] };
    const met = rows.filter((each) => [...each.vars].some((name) => vars.has(name)));
    const [first] = met;
    if (first === undefined) {
      rows.push(row);
      continue;
    }
    // Joined where the first of them stands.
    for (const each of [...met.slice(1), row]) {
      first.clauses.push(...each.clauses);
      for (const name of each.vars) first.vars.add(name);
    }
    rows = rows.filter((each) => each === first || !met.includes(each));
  }
  return rows.map((row) => row.clauses);
}

/** One condition's clauses as `lowerIr` writes them: its anchor, what relates it, what is worked out, what is tested. */
function rowInOrder(row: readonly Clause[], subject: string): Clause[] {
  const value = row.flatMap((c) =>
    c.kind === "pattern" && c.entity === subject ? nameIn(c.value) : [],
  )[0];
  /** A window's low end first: `(<= ?low ?value)`, then `(<= ?value ?high)`. */
  const high = (c: Clause): boolean =>
    c.kind === "predicate" && value !== undefined && c.args[0] !== undefined
      ? nameIn(c.args[0]).includes(value)
      : false;
  const place = (c: Clause): number => {
    if (c.kind === "pattern") return c.entity !== subject && c.value.t !== "var" ? 0 : 1;
    if (c.kind !== "predicate") return 1;
    const { bind } = c;
    if (bind === undefined) return high(c) ? 5 : 4;
    return row.some((test) => test !== c && high(test) && varsOf(test).includes(bind)) ? 3 : 2;
  };
  return row.toSorted((a, b) => place(a) - place(b));
}

const saysNothing = (clause: Clause, subject: string): boolean =>
  clause.kind === "pattern" &&
  clause.entity === subject &&
  clause.value.t === "blank" &&
  ALWAYS_HELD.has(clause.attr);

function conjunction(clauses: readonly Clause[], scope: Scope): Clause[] {
  const said = clauses.map((clause, i) =>
    ownForm(clause, {
      subject: scope.subject,
      outside: new Set([
        ...scope.outside,
        ...clauses.flatMap((other, j) => (i === j ? [] : varsOf(other))),
      ]),
    }),
  );
  return rowsOf(
    said.filter((clause) => !saysNothing(clause, scope.subject)),
    scope.subject,
  ).flatMap((row) => rowInOrder(row, scope.subject));
}

/** A variable no clause of `where` reads. */
function unread(where: readonly Clause[], name: string): string {
  const read = new Set(where.flatMap(varsOf));
  let free = name;
  while (read.has(free)) free += "'";
  return free;
}

/**
 * `ir` with the node it finds named by its id: the clause that does it, and
 * the others. A find that names the node itself, `[:find ?n …]`, answers its
 * id, so it is that clause left unsaid.
 */
function foundById(ir: IrQuery): { ir: IrQuery; head: PatternClause; rest: Clause[] } | null {
  const [find, ...columns] = ir.find;
  if (find?.kind !== "var") return null;
  const { name } = find;
  const names = (c: Clause): c is PatternClause =>
    c.kind === "pattern" && c.attr === ":node/id" && c.value.t === "var" && c.value.name === name;
  const said = ir.where.find(names);
  if (said !== undefined)
    return { ir, head: said, rest: ir.where.filter((clause) => clause !== said) };
  if (!ir.where.some((c) => c.kind === "pattern" && c.entity === name)) return null;
  const id = unread(ir.where, "id");
  return {
    ir: { ...ir, find: [{ kind: "var", name: id }, ...columns] },
    head: { kind: "pattern", entity: name, attr: ":node/id", value: { t: "var", name: id } },
    rest: ir.where,
  };
}

/**
 * `ir`, asking the same, as `lowerIr` would write it if it is a list of
 * conditions: the clause that binds the found node's id first, then each
 * condition's clauses together, in the order its row lowers to. The
 * conditions stand in the order they are first met. A query that finds
 * something other than a node is left as it is.
 */
export function arranged(ir: IrQuery): IrQuery {
  const found = foundById(ir);
  if (found === null) return ir;
  const { head, rest } = found;
  const outside = new Set([
    ...found.ir.find.flatMap((f) => (f.kind === "var" ? [f.name] : [f.of])),
    ...(ir.in ?? []),
  ]);
  return { ...found.ir, where: [head, ...conjunction(rest, { subject: head.entity, outside })] };
}
