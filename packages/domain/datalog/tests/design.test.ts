/**
 * DESIGN.md → Query layer says what a query may call, and where this dialect
 * differs from DataScript. It is held to the engine here, and nothing else of
 * the package reads a file outside it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { callForm, type Callables } from "@kb/datalog";
import { AGGREGATES, AGGREGATES_LEFT_OUT } from "../src/aggregates.ts";
import { LEFT_OUT, PURE, READING } from "../src/functions.ts";
import { AREAS } from "./corpora.ts";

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
