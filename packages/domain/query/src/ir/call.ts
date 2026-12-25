/**
 * What a query may call, a clause's function or a `:find`'s aggregate, and
 * the arguments each takes. They are stated once, where the callable is
 * defined, as they are written in a query: `s start [end]`. An `[end]` may
 * be left out, an `x…` is any number of them, none included, and a
 * `[key value]…` any number of pairs.
 */
import { DatalogError } from "../datalog-error.ts";

export interface Callable<Run> {
  readonly args: string;
  readonly run: Run;
}

export type Callables<Run> = Readonly<Record<string, Callable<Run>>>;

export function takes<Run>(args: string, run: Run): Callable<Run> {
  return { args, run };
}

/** A call as it is written: `(subs s start [end])`. */
export function callForm(name: string, { args }: Callable<unknown>): string {
  return args === "" ? `(${name})` : `(${name} ${args})`;
}

/** Refuses `got` arguments where the callable takes fewer or more. */
export function checkArguments(name: string, callable: Callable<unknown>, got: number): void {
  const once = callable.args.match(/\[[^\]]*\]…?|\S+/g) ?? [];
  const again = once.at(-1)?.endsWith("…") === true ? once.pop()?.split(" ").length : undefined;
  const least = once.filter((arg) => !arg.startsWith("[")).length;
  const over = got - once.length;
  if (got >= least && (over <= 0 || (again !== undefined && over % again === 0))) return;
  const count = got === 0 ? "no arguments" : got === 1 ? "1 argument" : `${got} arguments`;
  throw new DatalogError(`'${name}' is written ${callForm(name, callable)}, and got ${count}`);
}
