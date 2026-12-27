/**
 * The kb functions: answered over one clock sample per run, in the run's time
 * zone. Semantic examples run on kb's index with the clock pinned. Each is
 * called as the language's own functions are, and as DESIGN.md writes it.
 */
import { readFileSync } from "node:fs";
import { callForm, DatalogError } from "@kb/datalog";
import { GraphIndex, derivedWith, parseEdn } from "@kb/query";
import type { ClockSample, KbNode, PropValue } from "@kb/model";
import { describe, expect, test } from "bun:test";
import { kbFunctions } from "../src/ir/kb-functions.ts";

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

const str = (v: string): PropValue => ({ t: "str", v });
const due = (v: string) => ({ due: [str(v)] });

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

/** An index over `nodes` whose clock is pinned at `NOW` in `timeZone`, counting the samples taken. */
function pinned(timeZone: string, nodes = NODES): { index: GraphIndex; samples: () => number } {
  let samples = 0;
  const clock = (): ClockSample => {
    samples += 1;
    return { nowMs: NOW, timeZone };
  };
  return {
    index: new GraphIndex(nodes, { derived: derivedWith({}), clock }),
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
    expect(
      index.answerDatalog({ edn: "[:find ?id :where [?n :node/id ?id]]" }).holdsUntilMs,
    ).toBeNull();
    expect(
      index.answerDatalog({
        edn: '[:find ?t :where [?n :node/text ?t] [(kb/includes-ci? ?t "A")]]',
      }).holdsUntilMs,
    ).toBeNull();
  });

  test("a civil date holds until the next local midnight, on a day that is 23 hours long", () => {
    // 2026-03-29 in Amsterdam skips 02:00–03:00; at 10:00 UTC it is 12:00 there.
    const index = at(Date.UTC(2026, 2, 29, 10), "Europe/Amsterdam");
    // The next midnight there is 2026-03-29T22:00Z (UTC+2 from the transition).
    expect(index.answerDatalog({ edn: "[:find ?d :where [(kb/today) ?d]]" }).holdsUntilMs).toBe(
      Date.UTC(2026, 2, 29, 22),
    );
  });

  test("an instant holds for the refresh cadence, and the earliest bound wins", () => {
    const nowMs = Date.UTC(2026, 2, 10, 22, 59, 30);
    const index = at(nowMs, "UTC");
    expect(
      index.answerDatalog({ edn: "[:find ?t :where [(kb/instant-now) ?t]]" }).holdsUntilMs,
    ).toBe(nowMs + 60_000);
    // Thirty seconds before midnight UTC, the day boundary comes first.
    const both = at(Date.UTC(2026, 2, 10, 23, 59, 30), "UTC").answerDatalog({
      edn: "[:find ?t ?d :where [(kb/instant-now) ?t] [(kb/today) ?d]]",
    });
    expect(both.holdsUntilMs).toBe(Date.UTC(2026, 2, 11));
  });
});

describe("a kb function is called as any other", () => {
  const { index } = pinned("Europe/Amsterdam", [
    node("a", { text: "Draft plan", props: { ...due("2026-10-21"), est: [{ t: "num", v: 3 }] } }),
    node("b", {
      text: "retro notes",
      props: { ...due("2026-11-04"), est: [{ t: "num", v: 5 }] },
      createdAt: "2026-10-18T09:00:00.000Z",
    }),
    // A field that holds a text, a number, a boolean and a node; and one whose every value is a text.
    node("c", {
      text: "Other, see [[a]]",
      props: { mix: [str("x"), { t: "num", v: 3 }, { t: "bool", v: true }, { t: "ref", v: "a" }] },
    }),
    node("d", {
      text: "",
      props: { mix: [str("a"), str("3"), str("")], est: [{ t: "num", v: 0 }] },
    }),
    node("a1", { text: "step one" }),
    node("a3", { text: "Step three" }),
  ]);

  test.each<[string, unknown[][], ...string[]]>([
    ['[:find ?v :where [?n :node/id "a"] [(kb/includes? 3 "3") ?v]]', [[false]]],
    ['[:find ?v :where [?n :node/id "a"] [(kb/includes-ci? "Step" "sTEP") ?v]]', [[true]]],
    ['[:find ?v :where [?n :node/id "a"] [(kb/includes-ci? "STRASSE" "straße") ?v]]', [[false]]],
    ['[:find ?n :where [?n :f/mix ?v] [(kb/includes? ?v "x")]]', [["c"]]],
    ['[:find ?n :where [?n :f/mix ?v] [(kb/includes-ci? ?v "X")]]', [["c"]]],
    ['[:find ?n :where [?n :node/text ?t] [(kb/includes-ci? ?t "STEP")]]', [["a1"], ["a3"]]],
    ['[:find ?d :where [?n :node/id "a"] [(kb/today) ?d]]', [["2026-10-21"]]],
    ["[:find ?n :where [?n :f/due ?d] [(kb/today) ?d]]", [["a"]]],
    ["[:find ?n :where [?n :f/due ?d] [(kb/date-in-days 14) ?d]]", [["b"]]],
    [
      "[:find ?n :where [?n :node/created-at ?c] [(kb/instant-days-ago 7) ?from] [(<= ?from ?c)]]",
      [["b"]],
    ],
    ["[:find ?n :where [?n :f/due ?d] [(kb/today)]]", [["a"], ["b"]]],
    [
      "[:find ?v :in $ % :where [?a :f/est _] (r ?a ?v)]",
      [[false], [true]],
      '[[(r ?a ?t) [?a :node/text ?s] [(kb/includes-ci? ?s "a") ?t]]]',
    ],
  ])("%s", (edn, rows, ...inputs) => {
    expect(index.runDatalog(edn, ...inputs)).toEqual(rows);
  });

  test.each([
    ['[:find ?d :where [?n :node/id "a"] [(kb/date-in-days 1.5) ?d]]', "whole number of days"],
    [
      '[:find ?n :where [?n :node/text ?t] [(kb/includes? ?t "step" "one")]]',
      "'kb/includes?' is written (kb/includes? s sub), and got 3 arguments",
    ],
    ['[:find ?x :where [(kb/include? "ab" "a") ?x]]', "did you mean 'kb/includes?'?"],
  ])("%s is refused", (edn, says) => {
    expect(() => index.runDatalog(edn)).toThrow(DatalogError);
    expect(() => index.runDatalog(edn)).toThrow(says);
  });
});

describe("a kb function takes the arguments it is written with", () => {
  const { index } = pinned("UTC");
  const forms = Object.entries(kbFunctions(undefined, "")).map(([name, fn]) => ({
    form: callForm(name, fn),
    call: (args: readonly string[]) => () =>
      index.runDatalog(`[:find ?out :where [(${[name, ...args].join(" ")}) ?out]]`),
    args: fn.args === "" ? [] : fn.args.split(" ").map(() => "1"),
  }));

  test.each(forms)("$form", ({ form, args, call }) => {
    expect(call(args)).not.toThrow();
    expect(call([...args, "1"])).toThrow(`is written ${form}`);
    if (args.length > 0) expect(call(args.slice(1))).toThrow(`is written ${form}`);
  });

  test("and DESIGN.md lists each, as it is written", () => {
    const design = readFileSync(new URL("../../../../DESIGN.md", import.meta.url), "utf8");
    const [, from = ""] = design.split("- **kb functions**");
    const [said = ""] = from.split("- **One clock sample");
    const listed = Array.from(said.matchAll(/`(\([^`]+\))`/g), ([, form = ""]) => form);
    expect(listed.toSorted()).toEqual(forms.map(({ form }) => form).toSorted());
  });
});
