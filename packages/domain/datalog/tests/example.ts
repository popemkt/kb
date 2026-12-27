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
