/** What a query that calls a name kb does not know is told: why it is left out, or the name it was likely meant to be. */
import { own } from "@kb/model";
import { DatalogError } from "../datalog-error.ts";

/** Why nothing here is random: a run's answer is remembered, and given to whoever asks the same (DESIGN.md → A run's read set). */
export const ONE_ANSWER =
  "a question has one answer here, and is given it again until the graph moves";

export function unknownName(
  kind: "function" | "aggregate",
  name: string,
  known: readonly string[],
  leftOut: Readonly<Record<string, string>>,
): DatalogError {
  const why = own(leftOut, name);
  if (why !== undefined) return new DatalogError(`kb leaves out the ${kind} '${name}': ${why}`);
  const near = nearest(name, known);
  const hint = near === undefined ? "" : `: did you mean '${near}'?`;
  return new DatalogError(`Unknown ${kind} '${name}'${hint}`);
}

/** A name as it is in its namespace: `includes?` of `clojure.string/includes?`, and `/` of itself. */
const bare = (name: string): string => name.replace(/^.*\/(?=.)/, "");

/** The one of `names` most like `name`, whatever namespace either is in: one edit off for each three letters, or none. */
function nearest(name: string, names: readonly string[]): string | undefined {
  const last = bare(name);
  const space = name.slice(0, -last.length);
  const [best] = names
    .map((each) => ({ each, edits: editsBetween(last, bare(each)) }))
    .filter(({ edits }) => edits <= last.length / 3)
    .toSorted(
      (a, b) =>
        a.edits - b.edits || Number(b.each.startsWith(space)) - Number(a.each.startsWith(space)),
    );
  return best?.each;
}

/** How many letters are added, dropped, changed or swapped with the next to make `a` into `b`. */
function editsBetween(a: string, b: string): number {
  let older: number[] = [];
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 0; i < a.length; i++) {
    const next = [i + 1];
    for (let j = 0; j < b.length; j++) {
      const [left = 0, up = 0, across = 0, swap = 0] = [next[j], row[j + 1], row[j], older[j - 1]];
      const swapped = i > 0 && j > 0 && a[i] === b[j - 1] && a[i - 1] === b[j];
      next.push(
        Math.min(left + 1, up + 1, across + (a[i] === b[j] ? 0 : 1), swapped ? swap + 1 : Infinity),
      );
    }
    [older, row] = [row, next];
  }
  return row.at(-1) ?? 0;
}
