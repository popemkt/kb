/** What `(count ?n)` and its like answer: one value of each group's values, in the order they were found. */
import { DatalogError } from "../datalog-error.ts";
import { sameValue, type Value } from "./facts.ts";
import { totalOrder } from "./functions.ts";

type Aggregate = (values: readonly Value[], constants: readonly Value[]) => Value;

const ordered = (values: readonly Value[]): Value[] => values.toSorted(totalOrder);

const numbersIn = (values: readonly Value[]): number[] =>
  values.filter((v): v is number => typeof v === "number");

const sum = (values: readonly Value[]): number => numbersIn(values).reduce((a, b) => a + b, 0);

/** The mean of the numbers among `values`; nothing when there are none. */
const mean = (values: readonly Value[]): number | undefined => {
  const { length } = numbersIn(values);
  return length === 0 ? undefined : sum(values) / length;
};

const variance: Aggregate = (values) => {
  const middle = mean(values);
  if (middle === undefined) return undefined;
  return mean(numbersIn(values).map((n) => (n - middle) ** 2));
};

function distinct(values: readonly Value[]): Value[] {
  const scalars = new Set(values);
  // A vector is told from another by what it holds.
  return [...scalars].filter(
    (v, i, all) => !Array.isArray(v) || all.findIndex((each) => sameValue(each, v)) === i,
  );
}

/** `(min ?v)`, the least, and `(min 2 ?v)`, the two least, in order. */
const first =
  (order: (a: Value, b: Value) => number): Aggregate =>
  (values, [count]) => {
    if (typeof count !== "number") return values.reduce((a, b) => (order(b, a) < 0 ? b : a));
    return distinct(values).toSorted(order).slice(0, count);
  };

const largest = first((a, b) => totalOrder(b, a));

const AGGREGATES: Readonly<Record<string, Aggregate>> = {
  count: (values) => values.length,
  "count-distinct": (values) => distinct(values).length,
  collect: (values) => values,
  distinct,
  sum,
  avg: mean,
  median: (values) => {
    const sorted = ordered(numbersIn(values));
    const half = sorted.length / 2;
    return mean(
      Number.isInteger(half) ? sorted.slice(half - 1, half + 1) : [sorted[Math.floor(half)]],
    );
  },
  variance,
  stddev: (values, constants) => {
    const spread = variance(values, constants);
    return typeof spread === "number" ? Math.sqrt(spread) : undefined;
  },
  min: first(totalOrder),
  // The two largest are answered in ascending order too.
  max: (values, constants) => {
    const found = largest(values, constants);
    return Array.isArray(found) ? found.toReversed() : found;
  },
};

export function aggregateNamed(name: string): Aggregate {
  const found = Object.hasOwn(AGGREGATES, name) ? AGGREGATES[name] : undefined;
  if (found === undefined) throw new DatalogError(`Unknown aggregate '${name}'`);
  return found;
}
