/**
 * What a run read, as facts, and whether a transaction touches it
 * (DESIGN.md → Query layer → A run's read set).
 *
 * A run's answer is a function of the facts its clauses can match, so it can
 * only change when a transaction adds or retracts one of them. The read set
 * is those clauses, each narrowed to the nodes and values the rest of its
 * conjunction allows: `[?t :node/id "todo"] [?n :f/sys.f.type ?t]` reads the
 * `todo` node's id and the `sys.f.type` facts whose value is that node, not
 * every `sys.f.type` fact. Because it is the clauses and not the rows, a read
 * that found nothing is in it too: a node that would start matching is a fact
 * that matches a clause.
 *
 * What a clause cannot be narrowed to (a rule, an attribute that is a
 * variable, a pull of everything, more clauses than {@link MAX_READS}) reads
 * everything, and every transaction touches it.
 */
import { DatalogError } from "./datalog-error.ts";
import { own } from "./own.ts";
import { holds, pureFunction, readsGraph, type Host } from "./functions.ts";
import { entityOf, idLookedUp, resolved, reversed, type ChangedFact, type Facts } from "./facts.ts";
import type { World } from "./plan.ts";
import type { Arg, LeftOut, Program, ProgramClause, PullItem } from "./program.ts";
import type { End } from "./reach.ts";
import { includes, type Entity, type Value } from "./values.ts";

/** Whether a fact's node or its value may be one a clause matches: false only when it certainly is not. */
type ValueTest = (value: Value) => boolean;

/** One clause a run read: the facts of `attr` whose node and whose value each pass. */
interface FactRead {
  readonly attr: string;
  readonly node: ValueTest;
  readonly value: ValueTest;
}

const ANY: ValueTest = () => true;

/** One of `among`, or any where nothing says which. */
function oneOf(among: readonly Value[] | undefined): ValueTest {
  return among === undefined ? ANY : (value) => includes(among, value);
}

/** What a run read: its clauses, or everything when it could not say. */
export type ReadSet =
  | { readonly kind: "everything" }
  | { readonly kind: "facts"; readonly reads: readonly FactRead[] };

const EVERYTHING: ReadSet = { kind: "everything" };

/** Past this many clauses a run reads everything: a bound on what one remembered answer holds. */
const MAX_READS = 64;

/** Past this many nodes a walk reads every fact of its edge: the same bound, on the nodes of one walk. */
const MAX_WALKED = 50_000;

/** What a conjunction requires of one variable: that it is one of the nodes `among`, and passes `tests`. */
interface Narrowing {
  readonly among?: readonly Entity[];
  readonly tests: readonly ValueTest[];
}

type Scope = ReadonlyMap<string, Narrowing>;

/**
 * The read set of `program` run in `world`. The nodes it names are as of
 * that run: one created later is a fact of its id, which the set reads.
 */
export function readSetOf(program: Program, world: World): ReadSet {
  const reads: (FactRead | null)[] = [];
  const scope = conjunctionReads(program.where, new Map(), world, reads);
  for (const item of program.find) {
    if (item.kind === "pull") pullReads(item.pattern, scope.get(item.of)?.among, reads);
  }
  if (program.leftOut !== null)
    for (const top of program.leftOut.tops)
      conjunctionReads(leftOutClauses(program.leftOut, top), new Map(), world, reads);
  const known = reads.filter((read) => read !== null);
  return known.length < reads.length || known.length > MAX_READS
    ? EVERYTHING
    : { kind: "facts", reads: known };
}

/** What a run asks to know the nodes it leaves out, as a query would ask it. */
function leftOutClauses({ id, member }: LeftOut, top: string): ProgramClause[] {
  return [
    {
      kind: "pattern",
      entity: { t: "var", name: "top" },
      attr: { t: "const", value: id },
      value: { t: "const", value: top },
    },
    { kind: "reach", from: "top", to: "node", edge: member, maxHops: Infinity },
  ];
}

/** What these nodes hold of `attr`, or of one named from its other end, what holds them. */
function heldRead(attr: string, nodes: readonly Value[] | undefined): FactRead {
  const reverse = reversed(attr);
  return reverse === null
    ? { attr, node: oneOf(nodes), value: ANY }
    : { attr: reverse, node: ANY, value: oneOf(nodes) };
}

/** The facts a pull reads off the nodes it starts from, and off whatever it follows from them. */
function pullReads(
  pattern: readonly Pick<PullItem, "attr" | "nested">[],
  from: readonly Value[] | undefined,
  reads: (FactRead | null)[],
): void {
  for (const { attr, nested } of pattern) {
    reads.push(attr === "*" ? null : heldRead(attr, from));
    if (nested === undefined) continue;
    // How far a reference leads is not known: what is read there is read of any node.
    pullReads(
      typeof nested === "object" ? nested : pattern.map((each) => ({ attr: each.attr })),
      undefined,
      reads,
    );
  }
}

/**
 * The reads of one conjunction, given what the scope around it requires of
 * the variables it shares with it; answers what it requires of its own. A
 * null is a read of everything.
 */
function conjunctionReads(
  clauses: readonly ProgramClause[],
  outer: Scope,
  world: World,
  reads: (FactRead | null)[],
): Scope {
  const scope = new Map(outer);
  for (const clause of clauses) narrow(scope, clause, world);
  // A node's id comes and goes with every other fact it has, and with every
  // edge a walk meets it by, so where another clause here requires one, the
  // id tells nothing that one would not.
  const held = new Set(
    clauses.flatMap((c) => {
      if (c.kind === "reach") return [c.from, c.to];
      const has = c.kind === "pattern" && constantOf(c.attr) !== world.facts.id;
      return has && c.entity.t === "var" ? [c.entity.name] : [];
    }),
  );
  for (const clause of clauses) clauseReads(clause, { scope, held, world, reads });
  return scope;
}

/** The value `arg` is wherever it is read, or undefined when a variable says it. */
function constantOf(arg: Arg | undefined): Value {
  return arg?.t === "const" ? arg.value : undefined;
}

/** The constants of a clause's own, which may name a node. */
function constantsOf(c: ProgramClause): readonly Value[] {
  if (c.kind === "pattern") return [constantOf(c.entity), constantOf(c.value)];
  return c.kind === "call" ? c.args.map(constantOf) : [];
}

function clauseReads(
  c: ProgramClause,
  at: {
    readonly scope: Scope;
    readonly held: ReadonlySet<string>;
    readonly world: World;
    readonly reads: (FactRead | null)[];
  },
): void {
  const { scope, held, world, reads } = at;
  const { facts } = world;
  // A node named in place is one read by its id: made, or gone, it is another answer.
  const named = constantsOf(c)
    .map((value) => idLookedUp(value, facts))
    .filter((id) => id !== undefined);
  if (named.length > 0) reads.push({ attr: facts.id, node: ANY, value: oneOf(named) });
  switch (c.kind) {
    case "pattern": {
      const known = c.attr.t === "const" && c.attr.value === facts.id && c.value.t !== "const";
      if (!known || c.entity.t !== "var" || !held.has(c.entity.name))
        reads.push(patternRead(c, scope, facts));
      return;
    }
    case "reach":
      reads.push(walkRead(c, scope, world));
      return;
    case "rule":
      reads.push(null);
      return;
    case "call":
      if (readsGraph(c.fn)) reads.push(...callReads(c.args, scope));
      return;
    case "or":
      for (const branch of c.branches)
        conjunctionReads(branch, sharing(scope, c.join), world, reads);
      return;
    case "not":
      conjunctionReads(c.clauses, sharing(scope, c.join), world, reads);
      return;
    case "kept":
      // Which nodes are left out is one read of the whole run's (`leftOutClauses`).
      return;
    default: {
      const _exhaustive: never = c;
      return _exhaustive;
    }
  }
}

/** What a nested `or` or `not` sees of its scope: the variables it shares with it. */
function sharing(scope: Scope, join: readonly string[]): Scope {
  return new Map(
    join.flatMap((name) => {
      const of = scope.get(name);
      return of === undefined ? [] : [[name, of] as const];
    }),
  );
}

/** What `arg` can be, as far as the scope requires. */
function amongOf(arg: Arg | undefined, scope: Scope, facts: Facts): readonly Value[] | undefined {
  if (arg?.t === "var") return scope.get(arg.name)?.among;
  return arg?.t === "const" ? [resolved(arg.value, facts)] : undefined;
}

function patternRead(
  c: Extract<ProgramClause, { kind: "pattern" }>,
  scope: Scope,
  facts: Facts,
): FactRead | null {
  const attr = constantOf(c.attr);
  if (typeof attr !== "string") return null;
  // The clause that names a node is what its narrowing stands on: it reads that id of any node, one made later too.
  if (attr === facts.id && c.value.t === "const")
    return { attr, node: ANY, value: oneOf([c.value.value]) };
  const among = oneOf(amongOf(c.value, scope, facts));
  const tests = c.value.t === "var" ? (scope.get(c.value.name)?.tests ?? []) : [];
  return {
    attr,
    node: oneOf(amongOf(c.entity, scope, facts)),
    value: (value) => among(value) && tests.every((test) => test(value)),
  };
}

/**
 * A walk from a node the scope names reads the edges of the nodes it went on
 * from, that one and each less than its hops away. A change that leads it
 * elsewhere, or no longer where it went, changes one of these: along any way
 * it gains or loses, the first edge that changed leaves a node it had met.
 * With neither end named, it reads every edge.
 */
function walkRead(
  { from, to, edge, maxHops }: Extract<ProgramClause, { kind: "reach" }>,
  scope: Scope,
  { walks }: World,
): FactRead {
  const metFrom = (starts: readonly Entity[] | undefined, end: End): ValueTest => {
    const met = starts?.map((start) => walks.named(edge, maxHops - 1, end, start));
    if (met === undefined || met.some(({ size }) => size > MAX_WALKED)) return ANY;
    const named = oneOf(starts);
    return (value) => named(value) || met.some((nodes: ReadonlySet<Value>) => nodes.has(value));
  };
  const starts = scope.get(from)?.among;
  return starts === undefined
    ? { attr: edge, node: ANY, value: metFrom(scope.get(to)?.among, "to") }
    : { attr: edge, node: metFrom(starts, "from"), value: ANY };
}

/** `(missing? $ ?e :attr)` and its like read `?e`'s facts of each attribute they name. */
function callReads([, entity, ...rest]: readonly Arg[], scope: Scope): (FactRead | null)[] {
  if (entity?.t !== "var") return [null];
  const nodes = scope.get(entity.name)?.among;
  return rest.flatMap((arg) => {
    const attr = constantOf(arg);
    if (arg.t !== "const") return [null];
    return typeof attr === "string" && attr.startsWith(":") ? [heldRead(attr, nodes)] : [];
  });
}

/** What clause `c` requires of its variables, added to `scope`: a node named by its id, a value a call tests. */
function narrow(scope: Map<string, Narrowing>, c: ProgramClause, host: Host): void {
  if (c.kind === "pattern" && constantOf(c.attr) === host.facts.id && c.entity.t === "var") {
    const id = constantOf(c.value);
    if (typeof id !== "string") return;
    const was = scope.get(c.entity.name);
    const node = entityOf(id, host.facts);
    const among = node === undefined || was?.among?.includes(node) === false ? [] : [node];
    scope.set(c.entity.name, { among, tests: was?.tests ?? [] });
  }
  if (c.kind === "call" && c.bind === null) {
    const test = testOf(c.fn, c.args, host);
    if (test === null) return;
    const was = scope.get(test.name);
    scope.set(test.name, { ...was, tests: [...(was?.tests ?? []), test.test] });
  }
}

/**
 * A call of values alone over one variable, as a test of that variable's
 * value; null for any other call, one whose answer holds for a while only
 * among them.
 */
function testOf(
  fn: string,
  args: readonly Arg[],
  { facts, functions }: Host,
): { readonly name: string; readonly test: ValueTest } | null {
  const lent = own(functions, fn);
  const called = lent ?? pureFunction(fn);
  const names = new Set(args.flatMap((arg) => (arg.t === "var" ? [arg.name] : [])));
  const [name] = names;
  if (called === undefined || lent?.until !== undefined) return null;
  if (name === undefined || names.size > 1) return null;
  const constants = args.map((arg) => resolved(constantOf(arg), facts));
  return {
    name,
    test: (value) => {
      try {
        return holds(called.run(...args.map((arg, i) => (arg.t === "var" ? value : constants[i]))));
      } catch (error) {
        if (error instanceof DatalogError) return false;
        throw error;
      }
    },
  };
}

/** Whether a transaction that changed these facts, by attribute, can change the answer of a run that read `set`. */
export function touches(
  set: ReadSet,
  changed: ReadonlyMap<string, readonly ChangedFact[]>,
): boolean {
  if (set.kind === "everything") return changed.size > 0;
  return set.reads.some(({ attr, node, value }) =>
    (changed.get(attr) ?? []).some(({ e, v }) => node(e) && value(v)),
  );
}
