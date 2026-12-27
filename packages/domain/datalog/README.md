# @kb/datalog

A datalog engine in TypeScript. It reads a query as DataScript and Datomic
write one, runs it over a graph that its host holds, and answers rows. It has
no database and no dependency, and what it keeps between runs its host holds.

kb's host is `@kb/query`: its facts are read off kb's nodes, and its functions
are the `kb/` ones.

## What a host gives

- **The facts of a graph** (`Facts`, [`src/facts.ts`](src/facts.ts)). A fact is
  an entity, an attribute and a value. For each attribute the engine asks for a
  relation: the values an entity holds, who holds a value, everyone who holds
  one, and about how many they are. `Entity` is a class, so a host may keep
  its own data on one. `Standing` numbers the entities by id.
- **Functions of its own** (`Host`, [`src/functions.ts`](src/functions.ts)), a
  table by the name a query calls each by. `takes` states the arguments. A
  function whose answer is not for good, as it reads a clock, says `until`
  when it holds.
- **What it adds to the language** (`Dialect`,
  [`src/dialect.ts`](src/dialect.ts)): the names of those functions a stored
  query may call, and the two attributes that list an entity's members in
  their order.
- **The walks of the runs before**, where it wants them kept (`KeptWalks`,
  [`src/reach.ts`](src/reach.ts)). It hands each run the same ones, and tells
  them what changes of the graph.

`brokenPromises` ([`src/contract.ts`](src/contract.ts)) checks a host's facts
against what the engine relies on. Every host runs it in its own tests.

`leavingOut` ([`src/leaving-out.ts`](src/leaving-out.ts)) asks a program
without the nodes under one of them, at any depth, as a host does that keeps
what was deleted somewhere.

## An example

```ts
import { parseEdn, programOf, runProgram, takes, type Dialect, type Value } from "@kb/datalog";
import { MemoryFacts, to } from "./memory-facts.ts"; // a whole host: a graph held as a list

const facts = new MemoryFacts([
  ["ann", ":node/id", "ann"],
  ["ann", ":person/knows", to("bob")],
  ["bob", ":node/id", "bob"],
  ["bob", ":person/age", 41],
]);
const halfOf = (n: Value): Value => (typeof n === "number" ? n / 2 : undefined);
const functions = { "my/half": takes("n", halfOf) };
const dialect: Dialect = {
  functions: Object.keys(functions),
  listing: { member: ":list/member", place: ":list/place" },
};

const query =
  "[:find ?b ?half :where [_ :person/knows ?b] [?b :person/age ?n] [(my/half ?n) ?half]]";
const program = programOf(parseEdn(query, dialect), dialect);
const { answer } = runProgram(program, { facts, functions });
export const { rows } = answer; // [["bob", 20.5]]
```

[`tests/memory-facts.ts`](tests/memory-facts.ts) is the smallest host. Copy it
to begin.

## What is promised

[DESIGN.md → Query layer](../../../DESIGN.md#query-layer-horizontal) is the one place that
says what a query may be, in what order rows stand, what is refused, and what
a run read (`Run.reads`, `touches`), which is how a host knows that an answer
it kept is still the answer.

The dialect was checked against DataScript 1.8.1. Of the 441 things its tests
say that can be asked here, 361 are answered the same. DESIGN.md → The dialect
lists the rest, each with its reason.

## Test it alone

`bun run test` and `bun run typecheck` in this folder. The tests use no other
package. They hold the engine to datalog's definition
(`tests/reference-datalog.ts`), and to a case for each quirk of the dialect
(`tests/*-corpus.ts`).

## Swap it, or take it out

- **Another engine** has to answer `tests/*-corpus.ts` and the laws of
  `tests/datalog.test.ts`. Only `@kb/query` runs queries, so it is the one
  package to change; three others read EDN or name `DatalogError`.
- **Out of the repository**, the folder goes as it is. What it leaves behind is
  the TypeScript presets it extends, the versions of its two dev dependencies
  and the preload in `bunfig.toml`. DESIGN.md → Query layer should go with it.
  If it does not, `tests/design.test.ts` stays here.
- **What it still says of kb** is a few words, kept so that no refusal
  changed: "kb leaves out the function 'rand'", and `:node/text` as the example
  of a keyword. The `collect` aggregate and `(reach …)` are part of the
  language here.
