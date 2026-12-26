/** What `(count ?n)` and its like answer: one value of each group's values, in the order of the answer's rows. */
import { own } from "./own.ts";
import { takes, type Callable, type Callables } from "./call.ts";
import { ONE_ANSWER, unknownName } from "./unknown-name.ts";
import { distinct, totalOrder, type Value } from "./values.ts";

/** Of `values`, one or more; `most` is the `n` of `(min n ?x)`, when one is written. */
type Aggregate = (values: readonly Value[], most?: number) => Value;

const ordered = (values: readonly Value[]): Value[] => values.toSorted(totalOrder);

const numbersIn = (values: readonly Value[]): number[] =>
  values.filter((v): v is number => typeof v === "number");

const sum = (values: readonly Value[]): number => numbersIn(values).reduce((a, b) => a + b, 0);

/** The mean of the numbers among `values`; nothing when there are none. */
const mean = (values: readonly Value[]): number | undefined => {
  const { length } = numbersIn(values);
  return length === 0 ? undefined : sum(values) / length;
};

const variance = (values: readonly Value[]): number | undefined => {
  const middle = mean(values);
  if (middle === undefined) return undefined;
  return mean(numbersIn(values).map((n) => (n - middle) ** 2));
};

export const AGGREGATES: Callables<Aggregate> = {
  count: takes("?x", (values) => values.length),
  "count-distinct": takes("?x", (values) => distinct(values).length),
  collect: takes("?x", (values) => values),
  distinct: takes("?x", distinct),
  sum: takes("?x", sum),
  avg: takes("?x", mean),
  median: takes("?x", (values) => {
    const sorted = ordered(numbersIn(values));
    const half = sorted.length / 2;
    return mean(
      Number.isInteger(half) ? sorted.slice(half - 1, half + 1) : [sorted[Math.floor(half)]],
    );
  }),
  variance: takes("?x", variance),
  stddev: takes("?x", (values) => {
    const spread = variance(values);
    return spread === undefined ? undefined : Math.sqrt(spread);
  }),
  // `(min ?x)` is the least, `(min 2 ?x)` the two least, and so `max`: the two in ascending order too.
  min: takes("[n] ?x", (values, most) =>
    most === undefined
      ? values.reduce((a, b) => (totalOrder(b, a) < 0 ? b : a))
      : ordered(distinct(values)).slice(0, most),
  ),
  max: takes("[n] ?x", (values, most) => {
    if (most === undefined) return values.reduce((a, b) => (totalOrder(b, a) > 0 ? b : a));
    const all = ordered(distinct(values));
    return all.slice(Math.max(0, all.length - most));
  }),
};

/** The aggregates of DataScript and Datomic this dialect has not, and why. */
export const AGGREGATES_LEFT_OUT: Readonly<Record<string, string>> = {
  rand: ONE_ANSWER,
  sample: `${ONE_ANSWER}. (min n ?x) answers n of the values`,
};

/** The aggregates whose answer hangs on the order of the values: they list them, or add them up one by one. */
const IN_ORDER = new Set(["collect", "distinct", "sum", "avg", "variance", "stddev"]);

export function readsOrder(name: string): boolean {
  return IN_ORDER.has(name);
}

export function aggregateNamed(name: string): Callable<Aggregate> {
  const found = own(AGGREGATES, name);
  if (found !== undefined) return found;
  throw unknownName("aggregate", name, Object.keys(AGGREGATES), AGGREGATES_LEFT_OUT);
}
