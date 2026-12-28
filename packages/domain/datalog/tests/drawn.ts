/**
 * Graphs and queries drawn at random, for the laws of the engine: small
 * graphs of few ids and few values, so clauses meet, and queries that join,
 * negate, walk and call rules over them.
 */
import fc from "fast-check";
import type { Value } from "@kb/datalog";
import { to } from "./memory-facts.ts";
import { node, type OutlineNode } from "./outline.ts";

export const IDS = ["a", "b", "c", "t.x", "t.y"];
const TEXTS = ["draft", "Doing", "", "see [[a]]", "[[b]] [[c]]", "a"];
const NODES = ["n", "m", "o"];
const VALUES = ["v", "w"];
const EDGES = [":node/child", ":node/mentions", ":node/is", ":f/rel"];
const OTHER_ENDS = [":node/_child", ":node/_mentions", ":f/_rel"];
const SCALARS = [":f/s", ":f/est", ":f/mix", ":node/text", ":node/id"];

export const RULES = `[[(up ?a ?b) [?a :node/child ?b]] [(up ?a ?b) [?a :node/child ?c] (up ?c ?b)]
  [(kin ?a ?b) [?a :node/child ?b]] [(kin ?a ?b) [?b :node/mentions ?a]]
  [(odd ?a ?b) [?a :f/rel ?b] [?b :node/id _]] [(odd ?a ?b) [?a :f/rel ?c] (even ?c ?b)]
  [(even ?a ?b) [?a :f/rel ?c] (odd ?c ?b)]
  [(lone ?a ?b) [?a :node/mentions ?b] (not (kin ?a ?b))]]`;

/** What a program is drawn with: one choice at a time, each shrunk on its own. */
interface Draw {
  readonly of: <T>(from: readonly T[]) => T;
  readonly count: (max: number) => number;
  readonly chance: (outOf: number) => boolean;
}

export const drawn = (g: fc.GeneratorValue): Draw => ({
  of: (from) => g(() => fc.constantFrom(...from)),
  count: (max) => g(fc.nat, max),
  chance: (outOf) => g(fc.nat, outOf - 1) === outOf - 1,
});

export const many = <T>(d: Draw, max: number, make: () => T): T[] =>
  Array.from({ length: d.count(max) }, make);

function valueIn(d: Draw, field: string): Value {
  const ref = (): Value => to(d.of([...IDS, "gone"]));
  const str = (): Value => d.of(TEXTS);
  const num = (): Value => d.of([1, 2, 3.25, -7.5]);
  if (field === "rel") return ref();
  if (field === "s") return str();
  return field === "est" ? num() : d.of([ref, str, num])();
}

function nodeOf(d: Draw, id: string): OutlineNode {
  const fields = ["rel", "s", "est", "mix"].map(
    (field) => [field, many(d, 2, () => valueIn(d, field))] as const,
  );
  const children = many(d, 3, () => d.of([...IDS, "gone"])).filter((child) => child !== id);
  return node(id, {
    text: d.of(TEXTS),
    fields: Object.fromEntries(fields),
    children: [...new Set(children)],
    mentions: [...new Set(many(d, 2, () => d.of(IDS)))].toSorted(),
    is: d.chance(2) ? d.of([["t.x"], ["t.y"], ["t.x", "t.y"]]) : [],
  });
}

export const graphOf = (d: Draw): OutlineNode[] =>
  IDS.filter(() => !d.chance(5)).map((id) => nodeOf(d, id));

/** `nodes` with one of them written again, made or deleted. */
export function edited(d: Draw, nodes: readonly OutlineNode[]): OutlineNode[] {
  const id = d.of(IDS);
  return [...nodes.filter((n) => n.id !== id), ...(d.chance(4) ? [] : [nodeOf(d, id)])];
}

/** The variables bound so far: a clause drawn next reads one of them, so few queries are products. */
type Bound = Set<string>;

const v = (name: string): string => `?${name}`;

function known(d: Draw, bound: Bound, among: readonly string[]): string {
  const seen = among.filter((name) => bound.has(name));
  return seen.length > 0 && !d.chance(12) ? d.of(seen) : d.of(among);
}

function patternOf(d: Draw, bound: Bound): string {
  if (!bound.has("p") && d.chance(8)) return childrenOf(d, bound);
  const e = known(d, bound, NODES);
  bound.add(e);
  const attr = d.of([...EDGES, ...SCALARS]);
  if (d.chance(5)) return `[${v(e)} :node/id "${d.of([...IDS, "nobody"])}"]`;
  if (d.chance(5)) return `[${v(e)} ${attr} _]`;
  if (d.chance(5)) return `[${v(e)} ${attr} ${d.of(['"draft"', '"gone"', "1", "3.25"])}]`;
  const value = d.of(EDGES.includes(attr) ? NODES : VALUES);
  bound.add(value);
  return `[${v(e)} ${attr} ${v(value)}]`;
}

/** A parent's children in their order, of one parent or of any. */
function childrenOf(d: Draw, bound: Bound): string {
  const child = d.of(NODES);
  for (const name of ["p", child]) bound.add(name);
  const parent = d.chance(2) ? `[?p :node/id "${d.of(IDS)}"] ` : "";
  return `${parent}[?p :node/child ${v(child)}] [?p :node/child-order ?place]`;
}

function testOf(d: Draw, bound: Bound): string {
  const [a, b] = [d.of([...bound]), d.of([...bound])];
  const constant = d.of(['"draft"', '"b"', "2", '""']);
  return d.of([
    `[(missing? $ ${v(a)} ${d.of([...EDGES, ...SCALARS, ...OTHER_ENDS])})]`,
    `[(${d.of(["=", "not="])} ${v(a)} ${d.chance(2) ? v(b) : constant})]`,
    `[(${d.of(["<", ">=", "my/includes-ci?"])} ${v(a)} ${constant})]`,
  ]);
}

function pairOf(d: Draw, bound: Bound): string {
  const [a, b] = [known(d, bound, NODES), d.of(NODES)];
  bound.add(a);
  bound.add(b);
  if (d.chance(2)) return `(${d.of(["up", "kin", "odd", "even", "lone"])} ${v(a)} ${v(b)})`;
  return `(reach ${v(a)} ${d.of(EDGES)} ${v(b)}${d.chance(3) ? ` ${1 + d.count(2)}` : ""})`;
}

/** A plain `or` whose branches each tell of one node, one of them of another variable already bound. */
function eitherOf(d: Draw, bound: Bound): string {
  const [e, other] = [d.of(NODES), d.of([...bound])];
  const about = (): string => `[${v(e)} ${d.of([...EDGES, ...SCALARS])}`;
  bound.add(e);
  return `(or ${about()} ${v(other)}] ${about()} _])`;
}

function nestedOf(d: Draw, bound: Bound, depth: number): string {
  if (d.chance(2)) {
    const about = `[${v(d.of([...bound]))} ${d.of([...EDGES, ...SCALARS])} _]`;
    return `(not ${about} ${conjunctionOf(d, new Set(bound), depth - 1, 1).join(" ")})`;
  }
  const join = [known(d, bound, NODES)];
  const inside = (): string[] =>
    conjunctionOf(d, new Set(join.filter((name) => bound.has(name))), depth - 1, 2);
  if (d.chance(2) && join.every((name) => bound.has(name))) {
    return `(not-join [${join.map(v).join(" ")}] ${inside().join(" ")})`;
  }
  // Each branch binds what the or shares, so it means the same wherever it is written.
  const branch = (): string =>
    `(and ${join.map((name) => `[${v(name)} ${d.of(EDGES)} _]`).join(" ")} ${inside().join(" ")})`;
  const or = `(or-join [${join.map(v).join(" ")}] ${branch()} ${branch()})`;
  for (const name of join) bound.add(name);
  return or;
}

function conjunctionOf(d: Draw, bound: Bound, depth: number, more: number): string[] {
  const clauses = [patternOf(d, bound)];
  for (let left = d.count(more); left > 0; left -= 1) {
    const kind = d.count(depth > 0 ? 5 : 4);
    if (kind < 2) clauses.push(patternOf(d, bound));
    else if (kind === 2) clauses.push(d.chance(4) ? eitherOf(d, bound) : pairOf(d, bound));
    else if (kind === 5) clauses.push(nestedOf(d, bound, depth));
    else clauses.push(testOf(d, bound));
  }
  return clauses;
}

export function queryOf(d: Draw): string {
  const bound: Bound = new Set();
  const where = conjunctionOf(d, bound, 2, 3);
  const names = [...bound].filter(() => d.chance(2));
  const find = (names.length === 0 ? [...bound].slice(0, 1) : names).map(v).join(" ");
  return `[:find ${find} :in $ % :where ${where.join(" ")}]`;
}

/** A failure is shrunk for as long as this allows, then reported as it stands. */
export const RUNS = {
  numRuns: 300,
  interruptAfterTimeLimit: 20_000,
  markInterruptAsFailure: true,
};
