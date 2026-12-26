/** What a query may call takes the arguments it is written with, any other count refused by name. */
import { describe, expect, test } from "bun:test";
import { callForm, DatalogError, type Callables } from "@kb/datalog";
import { AGGREGATES } from "../src/aggregates.ts";
import { PURE, READING } from "../src/functions.ts";
import { FIXTURE } from "./datalog-fixture.ts";
import { FUNCTIONS, rowsOf } from "./host.ts";

/** What the engine says of `query`, or nothing when it answers it. */
function refusal(query: string): string {
  try {
    rowsOf(FIXTURE, query);
    return "";
  } catch (error) {
    if (error instanceof DatalogError) return error.message;
    throw error;
  }
}

/** Every callable by its form, with a query that calls it with these arguments. */
const forms = (
  callables: Callables<unknown>,
  query: (name: string, args: readonly string[]) => string,
) =>
  Object.entries(callables).map(([name, callable]) => ({
    form: callForm(name, callable),
    args: callable.args === "" ? [] : callable.args.split(" "),
    ask: (args: readonly string[]) => query(name, args),
  }));

const call = (name: string, args: readonly string[]) =>
  `[:find ?out :where [?n :node/id "a"] [(${[name, ...args].join(" ")}) ?out]]`;
const aggregate = (name: string, args: readonly string[]) =>
  `[:find (${[name, ...args].join(" ")}) :where [?x :node/id "a"]]`;

/** An argument to write where the form says `arg`. */
const written = (arg: string) =>
  ({ $: "$", node: "?n", attr: ":node/text", "?x": "?x" })[arg] ?? "1";

describe("a call takes the arguments it is written with", () => {
  test.each([
    ...forms(PURE, call),
    ...forms(READING, call),
    ...forms(FUNCTIONS, call),
    ...forms(AGGREGATES, aggregate),
  ])("$form", ({ form, args, ask }) => {
    const needed = args.filter((arg) => !arg.startsWith("[") && !arg.endsWith("…"));
    const more = args.at(-1)?.endsWith("…") === true;
    // Whatever each answers of these values, no count between the two ends is refused.
    expect(refusal(ask(needed.map(written)))).not.toContain("is written");
    expect(refusal(ask(args.map(written)))).not.toContain("is written");
    // Ten more: an even number, for a function that takes them in pairs.
    const many = [...Array.from({ length: 10 }, () => "1"), ...args.map(written)];
    if (more) expect(refusal(ask(args.map(written).concat(many)))).not.toContain("is written");
    else expect(refusal(ask(many))).toContain(form);
    if (needed.length > 0) expect(refusal(ask(needed.slice(1).map(written)))).not.toBe("");
  });
});
