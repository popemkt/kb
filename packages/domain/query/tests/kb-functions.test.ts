/**
 * The kb functions: answered over one clock sample per run, in the run's time
 * zone. Semantic examples run on kb's index with the clock pinned.
 */
import { DatalogError, GraphIndex, derivedWith, parseEdn } from "@kb/query";
import type { ClockSample, KbNode } from "@kb/model";
import { describe, expect, test } from "bun:test";

/** 2026-10-20T22:30:00Z: already the 21st in Amsterdam (UTC+2), still the 20th in UTC. */
const NOW = Date.UTC(2026, 9, 20, 22, 30);

function node(id: string, extra: Partial<KbNode> = {}): KbNode {
  return {
    id,
    text: extra.text ?? id,
    props: extra.props ?? {},
    children: [],
    createdAt: extra.createdAt ?? "2026-01-01T00:00:00.000Z",
    updatedAt: extra.updatedAt ?? "2026-01-01T00:00:00.000Z",
  };
}

const due = (v: string) => ({ due: [{ t: "str" as const, v }] });

const NODES = [
  node("overdue", { props: due("2026-10-19") }),
  node("utc-today", { props: due("2026-10-20") }),
  node("ams-today", { props: due("2026-10-21") }),
  node("in-14", { props: due("2026-11-04") }),
  node("in-15", { props: due("2026-11-05") }),
  node("fresh", { text: "Fresh RETRO", createdAt: "2026-10-18T09:00:00.000Z" }),
  node("stale", { text: "old retro", createdAt: "2026-10-01T09:00:00.000Z" }),
  node("future", { text: "x", createdAt: "2026-10-30T00:00:00.000Z" }),
];

/** An index whose clock is pinned at `NOW` in `timeZone`, counting the samples taken. */
function pinned(timeZone: string): { index: GraphIndex; samples: () => number } {
  let samples = 0;
  const clock = (): ClockSample => {
    samples += 1;
    return { nowMs: NOW, timeZone };
  };
  return {
    index: new GraphIndex(NODES, { derived: derivedWith({}), clock }),
    samples: () => samples,
  };
}

function ids(index: GraphIndex, edn: string): unknown[] {
  expect(parseEdn(edn).kind).toBe("query");
  return index
    .runDatalog(edn)
    .map((row) => row[0])
    .toSorted((x, y) => String(x).localeCompare(String(y)));
}

const q = (where: string) => `[:find ?id :where [?n :node/id ?id] ${where}]`;

describe("civil dates are read in the run's time zone", () => {
  test("kb/today is the zone's today", () => {
    const today = q("[?n :f/due ?d] [(kb/today) ?t] [(= ?d ?t)]");
    expect(ids(pinned("Europe/Amsterdam").index, today)).toEqual(["ams-today"]);
    expect(ids(pinned("UTC").index, today)).toEqual(["utc-today"]);
  });

  test("within the next 14 days is today through today + 14, so an overdue date is not in it", () => {
    const window = q(
      "[?n :f/due ?v] [(kb/today) ?s1] [(kb/date-in-days 14) ?s2] [(<= ?s1 ?v)] [(<= ?v ?s2)]",
    );
    expect(ids(pinned("Europe/Amsterdam").index, window)).toEqual(["ams-today", "in-14"]);
    expect(ids(pinned("UTC").index, window)).toEqual(["ams-today", "utc-today"]);
  });

  test("a negative offset counts back across a month", () => {
    const edn = "[:find ?d :where [(kb/date-in-days -21) ?d]]";
    expect(pinned("UTC").index.runDatalog(edn)).toEqual([["2026-09-29"]]);
  });
});

describe("instants are ISO-8601 in UTC, as created and edited are", () => {
  test("in the last 7 days ends at now, so a future instant is not in it", () => {
    const recent = q(
      "[?n :node/created-at ?c] [(kb/instant-days-ago 7) ?s1] [(kb/instant-now) ?s2] [(<= ?s1 ?c)] [(<= ?c ?s2)]",
    );
    expect(ids(pinned("Europe/Amsterdam").index, recent)).toEqual(["fresh"]);
  });

  test("kb/instant-now is the sample's instant", () => {
    const rows = pinned("Asia/Tokyo").index.runDatalog(
      "[:find ?now :where [(kb/instant-now) ?now]]",
    );
    expect(rows).toEqual([["2026-10-20T22:30:00.000Z"]]);
  });
});

describe("kb/includes-ci? ignores case", () => {
  test("text contains, whatever the case; exact case stays includes?", () => {
    const { index } = pinned("UTC");
    expect(ids(index, q('[?n :node/text ?x] [(kb/includes-ci? ?x "retro")]'))).toEqual([
      "fresh",
      "stale",
    ]);
    expect(ids(index, q('[?n :node/text ?x] [(clojure.string/includes? ?x "retro")]'))).toEqual([
      "stale",
    ]);
  });

  test("false for a value that is not a string", () => {
    const { index } = pinned("UTC");
    expect(ids(index, q('[?n :node/created-at _] [(kb/includes-ci? 3 "3")]'))).toEqual([]);
  });
});

describe("a kb function inside or-join and not-join", () => {
  test("is joined in, so the -join sees its input", () => {
    const { index } = pinned("UTC");
    expect(
      ids(
        index,
        q(
          '(or-join [?n] (and [?n :node/text ?x] [(kb/includes-ci? ?x "RETRO")]) [?n :f/due "2026-10-19"])',
        ),
      ),
    ).toEqual(["fresh", "overdue", "stale"]);
    expect(
      ids(
        index,
        q('[?n :node/text ?t] (not-join [?n] [?n :node/text ?x] [(kb/includes-ci? ?x "retro")])'),
      ),
    ).toEqual(["ams-today", "future", "in-14", "in-15", "overdue", "utc-today"]);
  });

  test("a clocked function, in or-join and in not-join, reads the run's one sample", () => {
    const { index, samples } = pinned("UTC");
    expect(
      ids(
        index,
        q('(or-join [?n] (and [?n :f/due ?d] [(kb/today) ?t] [(= ?d ?t)]) [?n :node/text "x"])'),
      ),
    ).toEqual(["future", "utc-today"]);
    expect(samples()).toBe(1);
    expect(
      ids(
        index,
        q("[?n :f/due ?d] (not-join [?n] [?n :f/due ?e] [(kb/date-in-days 14) ?s] [(<= ?e ?s)])"),
      ),
    ).toEqual(["in-14", "in-15"]);
    expect(samples()).toBe(2);
  });

  test("runs nested either way round: a not-join in an or-join, an or-join in a not-join", () => {
    const { index } = pinned("UTC");
    expect(
      ids(
        index,
        q(
          '(or-join [?n] (and [?n :node/text ?x] (not-join [?n ?x] [(kb/includes-ci? ?x "fresh")]) [(kb/includes-ci? ?x "retro")]) (and [?n :f/due ?d] [(kb/today) ?t] [(= ?d ?t)]))',
        ),
      ),
    ).toEqual(["stale", "utc-today"]);
    expect(
      ids(
        index,
        q(
          '[?n :node/text ?t] (not-join [?n] (or-join [?n] (and [?n :node/text ?x] [(kb/includes-ci? ?x "retro")]) (and [?n :f/due ?d] [(kb/today) ?s] [(< ?d ?s)])))',
        ),
      ),
    ).toEqual(["ams-today", "future", "in-14", "in-15", "utc-today"]);
  });

  test("a plain or calling one in a single branch needs no vector", () => {
    const { index } = pinned("UTC");
    expect(
      ids(index, q('[?n :node/text ?x] (or [(kb/includes-ci? ?x "retro")] [(= ?x "x")])')),
    ).toEqual(["fresh", "future", "stale"]);
  });
});

describe("kb/includes? keeps case, and is total", () => {
  test("text contains, case and all", () => {
    const { index } = pinned("UTC");
    expect(ids(index, q('[?n :node/text ?x] [(kb/includes? ?x "RETRO")]'))).toEqual(["fresh"]);
  });

  test("false for a value that is not a string, as clojure.string/includes? is", () => {
    const { index } = pinned("UTC");
    const numbers = new GraphIndex([node("n", { props: { est: [{ t: "num", v: 3 }] } })], {
      derived: derivedWith({}),
    });
    expect(ids(numbers, q('[?n :f/est ?v] [(kb/includes? ?v "3")]'))).toEqual([]);
    expect(ids(numbers, q('[?n :f/est ?v] [(clojure.string/includes? ?v "3")]'))).toEqual([]);
    expect(ids(index, q('[?n :node/created-at _] [(kb/includes? 3 "3")]'))).toEqual([]);
  });
});

describe("one clock sample per run, and none without a clocked function", () => {
  test("a run calling two clocked functions over many rows samples once", () => {
    const { index, samples } = pinned("UTC");
    index.runDatalog(q("[?n :f/due ?v] [(kb/today) ?s1] [(kb/date-in-days 14) ?s2] [(<= ?s1 ?v)]"));
    expect(samples()).toBe(1);
    index.runDatalog(q("[(kb/instant-now) ?s]"));
    expect(samples()).toBe(2);
  });

  test("kb/includes-ci? alone, or no kb function, takes no sample", () => {
    const { index, samples } = pinned("UTC");
    index.runDatalog(q('[?n :node/text ?x] [(kb/includes-ci? ?x "a")]'));
    index.runDatalog(q("[?n :node/text _]"));
    expect(samples()).toBe(0);
  });

  test("an index without a clock answers unclocked queries and refuses a clocked one by name", () => {
    const bare = new GraphIndex(NODES, { derived: derivedWith({}) });
    expect(ids(bare, q('[?n :node/text ?x] [(kb/includes-ci? ?x "RETRO")]'))).toEqual([
      "fresh",
      "stale",
    ]);
    const clocked = q("[?n :f/due ?v] [(kb/today) ?t] [(= ?v ?t)]");
    expect(() => bare.runDatalog(clocked)).toThrow(DatalogError);
    expect(() => bare.runDatalog(clocked)).toThrow(/kb\/today reads the clock/);
  });
});

describe("a day offset is a whole number", () => {
  test.each(['"3"', "1.5"])("(kb/date-in-days %s) is a DatalogError", (arg) => {
    const edn = `[:find ?d :where [(kb/date-in-days ${arg}) ?d]]`;
    expect(() => pinned("UTC").index.runDatalog(edn)).toThrow(DatalogError);
    expect(() => pinned("UTC").index.runDatalog(edn)).toThrow(/whole number of days/);
  });

  test("an unknown time zone is a DatalogError naming it", () => {
    expect(() =>
      pinned("Mars/Olympus").index.runDatalog("[:find ?d :where [(kb/today) ?d]]"),
    ).toThrow(/Mars\/Olympus is not a time zone/);
  });
});

describe("how long a clocked answer holds", () => {
  const at = (nowMs: number, timeZone: string) =>
    new GraphIndex([node("a")], {
      derived: derivedWith({}),
      clock: (): ClockSample => ({ nowMs, timeZone }),
    });

  test("a query that reads no clock holds until the graph moves", () => {
    const index = at(NOW, "Europe/Amsterdam");
    expect(index.answerDatalog("[:find ?id :where [?n :node/id ?id]]").holdsUntilMs).toBeNull();
    expect(
      index.answerDatalog('[:find ?t :where [?n :node/text ?t] [(kb/includes-ci? ?t "A")]]')
        .holdsUntilMs,
    ).toBeNull();
  });

  test("a civil date holds until the next local midnight, on a day that is 23 hours long", () => {
    // 2026-03-29 in Amsterdam skips 02:00–03:00; at 10:00 UTC it is 12:00 there.
    const index = at(Date.UTC(2026, 2, 29, 10), "Europe/Amsterdam");
    // The next midnight there is 2026-03-29T22:00Z (UTC+2 from the transition).
    expect(index.answerDatalog("[:find ?d :where [(kb/today) ?d]]").holdsUntilMs).toBe(
      Date.UTC(2026, 2, 29, 22),
    );
  });

  test("an instant holds for the refresh cadence, and the earliest bound wins", () => {
    const nowMs = Date.UTC(2026, 2, 10, 22, 59, 30);
    const index = at(nowMs, "UTC");
    expect(index.answerDatalog("[:find ?t :where [(kb/instant-now) ?t]]").holdsUntilMs).toBe(
      nowMs + 60_000,
    );
    // Thirty seconds before midnight UTC, the day boundary comes first.
    const both = at(Date.UTC(2026, 2, 10, 23, 59, 30), "UTC").answerDatalog(
      "[:find ?t ?d :where [(kb/instant-now) ?t] [(kb/today) ?d]]",
    );
    expect(both.holdsUntilMs).toBe(Date.UTC(2026, 2, 11));
  });
});
