/**
 * What a query may call: DESIGN.md → Query layer lists it, and each callable
 * takes the arguments it is written with, any other count refused by name.
 * And its table of where kb differs from DataScript, whose every row has a
 * case that says so.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { DatalogError, GraphIndex, derivedWith } from "@kb/query";
import { AGGREGATES, AGGREGATES_LEFT_OUT } from "../src/datalog/aggregates.ts";
import { LEFT_OUT, PURE, READING } from "../src/datalog/functions.ts";
import { callForm, type Callables } from "../src/ir/call.ts";
import { kbFunctions } from "../src/ir/kb-functions.ts";
import { AREAS } from "./corpora.ts";
import { CLOCK, FIXTURE } from "./datalog-fixture.ts";

const KB_FUNCTIONS = kbFunctions(() => CLOCK, "");
const index = new GraphIndex(FIXTURE, { derived: derivedWith({}), clock: () => CLOCK });

/** What the engine says of `query`, or nothing when it answers it. */
function refusal(query: string): string {
  try {
    index.runDatalog(query);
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
    ...forms(KB_FUNCTIONS, call),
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

const DESIGN = readFileSync(new URL("../../../../DESIGN.md", import.meta.url), "utf8");

/** What DESIGN.md says between two of its phrases, each found once. */
function said(from: string, to: string): string {
  const [, rest, ...more] = DESIGN.split(from);
  const [found, end] = rest?.split(to) ?? [];
  if (found === undefined || end === undefined || more.length > 0) {
    throw new Error(`DESIGN.md does not say '${from}' once, and '${to}' after it`);
  }
  return found;
}

/** The first cell of each row of a table in `text`, how a thing is written; the others may write one as an example. */
const writtenIn = (text: string): string[] =>
  text.split("\n").flatMap((line) => /^ {2}\| (.*?) \|/.exec(line)?.[1] ?? []);

const codeIn = (text: string): string[] =>
  Array.from(text.matchAll(/`([^`]+)`/g), ([, code = ""]) => code);

/** Every call `text` writes, `(name args)`. */
const callsIn = (text: string): string[] => codeIn(text).filter((code) => code.startsWith("("));

const formsOf = (callables: Callables<unknown>): string[] =>
  Object.entries(callables).map(([name, callable]) => callForm(name, callable));

describe("DESIGN.md lists what a query may call", () => {
  const table = said("- **What a query may call**", "- **kb functions**");
  test("each function and aggregate, as it is written, once", () => {
    const listed = writtenIn(table).flatMap(callsIn);
    expect(listed.toSorted()).toEqual([PURE, READING, AGGREGATES].flatMap(formsOf).toSorted());
  });

  test("each kb function, as it is written", () => {
    const listed = callsIn(said("- **kb functions**", "- **One clock sample"));
    expect(listed.toSorted()).toEqual(formsOf(KB_FUNCTIONS).toSorted());
  });

  test("each it leaves out", () => {
    const [, leftOut = ""] = table.split("Left out on purpose");
    const names = [LEFT_OUT, AGGREGATES_LEFT_OUT].flatMap(Object.keys);
    expect(codeIn(leftOut).toSorted()).toEqual([...new Set(names)].toSorted());
  });
});

describe("DESIGN.md says where kb differs from DataScript", () => {
  const differing = AREAS.flatMap(([, cases]) => cases).filter(
    ({ datascript }) => datascript !== undefined,
  );

  test.each(writtenIn(said("- **The dialect**", "- **Proof.**")).flatMap(codeIn))(
    "%s is in a case that gives the reason",
    (code) => {
      expect(differing.filter(({ query }) => query.includes(code))).not.toBeEmpty();
    },
  );
});
