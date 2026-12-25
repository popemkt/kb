/**
 * The kb functions, each a function kb lends its datalog engine (`Host`).
 * Pure over one `ClockSample`, so every function in a run agrees on "now" and
 * a test pins it (DESIGN.md → Query layer).
 */
import { addDays, dayAt, dayNumber, formatDay, isoFromMillis, type ClockSample } from "@kb/model";
import { DatalogError } from "../datalog-error.ts";
import type { HostFunction } from "../datalog/functions.ts";
import { takes } from "./call.ts";
import type { KbFunctionName } from "./kb-dialect.ts";

/**
 * Where a run's one clock sample comes from (`ClockSample`): called at most
 * once per run, and only by a run that calls a clocked kb function. A host
 * binds it to Effect's `Clock` (`clockSampler` in `@kb/model`); the query
 * layer never reads a wall clock of its own.
 */
export type ClockSampler = () => ClockSample;

const DAY_MS = 86_400_000;

/**
 * How long an answer that read an instant (`kb/instant-now`,
 * `kb/instant-days-ago`) holds before it is asked again: an instant moves
 * continuously, so its answer is refreshed on a cadence rather than at a
 * boundary.
 */
const INSTANT_REFRESH_MS = 60_000;

function dayIn(name: KbFunctionName, ms: number, timeZone: string) {
  const day = dayAt(ms, timeZone);
  if (day === null) throw new DatalogError(`${name}: ${timeZone} is not a time zone`);
  return day;
}

/**
 * The first millisecond after `sample` whose civil date in its zone is a
 * later day: found by bisection, since a zone's day can be 23 or 25 hours
 * long across a transition.
 */
function nextMidnight(name: KbFunctionName, { nowMs, timeZone }: ClockSample): number {
  const day = (ms: number): number => dayNumber(dayIn(name, ms, timeZone));
  const today = day(nowMs);
  let before = nowMs;
  let after = nowMs + 2 * DAY_MS;
  while (after - before > 1) {
    const mid = Math.floor((before + after) / 2);
    if (day(mid) > today) after = mid;
    else before = mid;
  }
  return after;
}

/** A whole number of days, or the query's error. */
function days(name: KbFunctionName, n: unknown): number {
  if (typeof n !== "number" || !Number.isSafeInteger(n)) {
    throw new DatalogError(`${name} takes a whole number of days, got ${String(n)}`);
  }
  return n;
}

/**
 * The functions that read no clock:
 *
 * - `(kb/includes? s sub)`: `s` contains `sub`, case and all; false when
 *   either is not a string.
 * - `(kb/includes-ci? s sub)`: `s` contains `sub`, ignoring case; false when
 *   either is not a string.
 */
export const TEXT_FUNCTIONS = {
  "kb/includes?": takes(
    "s sub",
    (s: unknown, sub: unknown) =>
      typeof s === "string" && typeof sub === "string" && s.includes(sub),
  ),
  "kb/includes-ci?": takes(
    "s sub",
    (s: unknown, sub: unknown) =>
      typeof s === "string" &&
      typeof sub === "string" &&
      s.toLowerCase().includes(sub.toLowerCase()),
  ),
};

/**
 * Every kb function, for one run: {@link TEXT_FUNCTIONS}, and those over the
 * one sample of `clock` the first of them asked takes.
 *
 * - `(kb/today)`, `(kb/date-in-days n)`: the civil date, `YYYY-MM-DD` in the
 *   sample's zone, today and `n` days on; dates kb stores compare with them
 *   as strings. An answer holds until the sample's next local midnight.
 * - `(kb/instant-now)`, `(kb/instant-days-ago n)`: the instant, ISO-8601 in
 *   UTC as `currentIso` writes `created`/`edited`, now and `n`·24 h before.
 *   An answer holds for {@link INSTANT_REFRESH_MS}.
 *
 * Without a `clock` a clocked one is refused, naming itself and whose clock
 * is missing: `kb/today reads the clock, and <without>`.
 */
export function kbFunctions(
  clock: ClockSampler | undefined,
  without: string,
): { readonly [K in KbFunctionName]: HostFunction } {
  let taken: ClockSample | undefined;
  const sample = (name: KbFunctionName): ClockSample => {
    if (clock === undefined) throw new DatalogError(`${name} reads the clock, and ${without}`);
    return (taken ??= clock());
  };
  let midnight: number | undefined;
  const civil = (name: KbFunctionName, args: string, daysOn: (n: unknown) => number) => ({
    args,
    run: (n: unknown) => {
      const { nowMs, timeZone } = sample(name);
      const on = daysOn(n);
      return formatDay(addDays(dayIn(name, nowMs, timeZone), on));
    },
    until: () => (midnight ??= nextMidnight(name, sample(name))),
  });
  const instant = (name: KbFunctionName, args: string, daysAgo: (n: unknown) => number) => ({
    args,
    run: (n: unknown) => isoFromMillis(sample(name).nowMs - daysAgo(n) * DAY_MS),
    until: () => sample(name).nowMs + INSTANT_REFRESH_MS,
  });
  return {
    ...TEXT_FUNCTIONS,
    "kb/today": civil("kb/today", "", () => 0),
    "kb/date-in-days": civil("kb/date-in-days", "n", (n) => days("kb/date-in-days", n)),
    "kb/instant-now": instant("kb/instant-now", "", () => 0),
    "kb/instant-days-ago": instant("kb/instant-days-ago", "n", (n) =>
      days("kb/instant-days-ago", n),
    ),
  };
}
