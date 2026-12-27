/**
 * Which nodes a query's answer is of, and the query asked with more said of
 * them: how a host keeps some nodes out of an answer inside the query, so a
 * count and a sum leave them out too. Read from the EDN and not the IR, as
 * `named.ts` is, so a query outside the IR's subset is read as well.
 */
import type { Listing } from "./dialect.ts";
import { writeEdn, type Edn } from "./edn.ts";
import { reversed } from "./facts.ts";
import { formsIn } from "./named.ts";
import { foundVariable } from "./parse.ts";

/** What a host calls the attributes that are read otherwise than the rest: those of its listing, and what names an entity. */
interface Naming extends Listing {
  readonly id: string;
}

/** The nodes an answer is of, as the variables of its query, written with their `?`. */
interface AnswerNodes {
  readonly nodes: readonly string[];
  /**
   * The variables found that no clause read here explains, as where a rule
   * or an `or-join` binds one. Each may be a node, or a node's id.
   */
  readonly unread: readonly string[];
}

type Forms = readonly Edn[];

/** What a clause says of its variables: that `attr`, a walk or a call leads from one to another, "" where it names none. */
interface Fact {
  readonly from: string;
  readonly attr: string;
  readonly to: string;
  /** Those it says are nodes: what a fact is read of, and both ends of a walk. */
  readonly nodes: readonly string[];
}

const nameOf = (form: Edn | undefined): string =>
  form?.k === "sym" || form?.k === "kw" ? form.v : "";

/** The variable `form` is, or "" for any other form, `_` among them. */
const variableOf = (form: Edn | undefined): string => {
  const name = nameOf(form);
  return name.startsWith("?") ? name : "";
};

const variablesIn = (form: Edn | undefined): string[] =>
  form === undefined ? [] : Array.from(formsIn(form), variableOf).filter((name) => name !== "");

/** A fact said of the end that states it: `[?c :node/_child ?p]` leads from `?p` to `?c`. */
function factOf([from, attr, to]: Forms, nodes: Forms): Fact {
  const stated = reversed(nameOf(attr));
  const ends = { nodes: nodes.flatMap(variablesIn) };
  return stated === null
    ? { from: variableOf(from), attr: nameOf(attr), to: variableOf(to), ...ends }
    : { from: variableOf(to), attr: stated, to: variableOf(from), ...ends };
}

/**
 * What `clause` says to the scope it is written in. A `not` says nothing, and
 * what an `or-join` or a rule says stays in it.
 */
function factsIn(clause: Edn): Fact[] {
  if (clause.k !== "vec" && clause.k !== "list") return [];
  // Any clause may be written with the graph's name first.
  const forms = nameOf(clause.v[0]).startsWith("$") ? clause.v.slice(1) : clause.v;
  const [head, ...rest] = forms;
  if (clause.k === "vec") {
    if (head?.k !== "list") return [factOf(forms, forms.slice(0, 1))];
    return variablesIn(rest[0]).flatMap((to) =>
      variablesIn(head).map((from) => ({ from, attr: "", to, nodes: [] })),
    );
  }
  if (nameOf(head) === "or" || nameOf(head) === "and") return rest.flatMap(factsIn);
  return nameOf(head) === "reach" ? [factOf(rest, rest)] : [];
}

/** The forms of `query`'s section `name`, and where in it they end: a vector's run up to the next keyword. */
function sectionIn(query: Forms, name: string): { readonly forms: Forms; readonly end: number } {
  const start = query.findIndex((form) => form.k === "kw" && form.v === name);
  if (start < 0) return { forms: [], end: 0 };
  const next = query.findIndex((form, i) => i > start && form.k === "kw");
  const end = next < 0 ? query.length : next;
  return { forms: query.slice(start + 1, end), end };
}

/** A query's vector, whichever of its two forms it is written in. */
const vectorOf = (query: Edn): Forms => {
  if (query.k === "map")
    return query.v.flatMap(([key, forms]) => [key, ...(forms.k === "vec" ? forms.v : [])]);
  return query.k === "vec" ? query.v : [];
};

/**
 * The nodes the answer to `query` is of: the one its first column is, or is
 * the id of, since a row is that node's; and each other one its `:find`
 * names, counts or shows a fact of, but for one that stands in the answer
 * only as a value of another of them. So a list of tasks with the name of
 * each one's status is of the tasks alone.
 */
export function answerNodes(query: Edn, { id, member, place }: Naming): AnswerNodes {
  const forms = vectorOf(query);
  const facts = sectionIn(forms, ":where").forms.flatMap(factsIn);
  // The place of a member is no column: it says how rows stand.
  const places = new Set(facts.flatMap(({ attr, to }) => (attr === place ? [to] : [])));
  const found = sectionIn(forms, ":find")
    .forms.flatMap((form) => (form.k === "vec" ? form.v : [form]))
    .flatMap((item) => foundVariable(item) ?? [])
    .filter((name) => !places.has(name));
  const nodes = new Set(
    facts.flatMap((fact) => (fact.attr === member ? [...fact.nodes, fact.to] : fact.nodes)),
  );
  const links = facts.filter(({ from, to }) => from !== "" && to !== "");

  /** The nodes `name` is or is read from, through however many calls. */
  const nodesOf = (name: string, met: ReadonlySet<string> = new Set()): string[] => {
    if (nodes.has(name)) return [name];
    if (met.has(name)) return [];
    const seen = new Set([...met, name]);
    return links.flatMap(({ from, to }) => (to === name ? nodesOf(from, seen) : []));
  };
  /** Every variable a value of `name` leads to. */
  const valuesOf = (name: string): ReadonlySet<string> => {
    const met = new Set<string>();
    const open = [name];
    for (let at = open.pop(); at !== undefined; at = open.pop())
      for (const { from, attr, to } of links)
        if (from === at && attr !== member && !met.has(to)) {
          met.add(to);
          open.push(to);
        }
    return met;
  };

  const [first] = found;
  const named = links.flatMap(({ from, attr, to }) => (attr === id && to === first ? [from] : []));
  // A value no clause reads further may be a node too, and then each row is that node's.
  const rows = named.length > 0 || first === undefined ? named : [first];
  const answered = [...new Set([...rows, ...found.flatMap((name) => nodesOf(name))])];
  const values = new Map(answered.map((name) => [name, valuesOf(name)]));
  const isValue = (name: string): boolean =>
    answered.some((of) => values.get(of)?.has(name) === true && values.get(name)?.has(of) !== true);
  return {
    nodes: answered.filter((name) => rows.includes(name) || !isValue(name)),
    unread: found.filter((name) => nodesOf(name).length === 0),
  };
}

/** `query` as text, `clauses` holding too, each written as EDN. A query that says nowhere where it looks is as it was. */
export function alsoWhere(query: Edn, clauses: readonly string[]): string {
  const forms = vectorOf(query);
  const { end } = sectionIn(forms, ":where");
  const written = forms.map(writeEdn);
  return `[${[...written.slice(0, end), ...(end === 0 ? [] : clauses), ...written.slice(end)].join(" ")}]`;
}
