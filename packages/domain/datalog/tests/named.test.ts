/**
 * What a query says in so many words, read off its text. The audit's
 * `ref-by-text` finding stands on `comparisonsWith`. Red case: drop the
 * predicate walk, and the `=` cases below stop being found.
 */
import { describe, expect, test } from "bun:test";
import { comparisonsWith, formsIn, queryForm, readEdn } from "@kb/datalog";

const compared = (text: string, attr = ":node/text"): readonly string[] | null => {
  const query = queryForm(text);
  return query === null ? null : comparisonsWith(query, attr).map((each) => each.text);
};

describe("comparisonsWith", () => {
  test("a pattern holding a literal is a comparison", () => {
    expect(compared('[:find ?n :where [?n :node/text "todo"]]')).toEqual(["todo"]);
  });

  test("so is an equality over a variable bound to the attribute, either way round", () => {
    expect(compared('[:find ?n :where [?n :node/text ?t] [(= ?t "todo")]]')).toEqual(["todo"]);
    expect(compared('[:find ?n :where [?n :node/text ?t] [(not= "done" ?t)]]')).toEqual(["done"]);
  });

  test("one inside or and not is found, and a source-qualified pattern too", () => {
    expect(
      compared(
        '[:find ?n :where (or [?n :node/id "x"] [?n :node/text "x"]) (not [$ ?n :node/text "y"])]',
      ),
    ).toEqual(["x", "y"]);
  });

  test("so are membership of a set, a variable given its values, and a lookup ref", () => {
    const id = (where: string) =>
      compared(`[:find ?n :where [?n :node/id ?id] ${where}]`, ":node/id");
    expect(id('[(contains? #{"a" "b"} ?id)]')).toEqual(["a", "b"]);
    expect(id('[(ground ["a" "b"]) [?id ...]]')).toEqual(["a", "b"]);
    expect(id('[(identity "a") ?id]')).toEqual(["a"]);
    expect(id('[[:node/id "a"] :node/child ?n]')).toEqual(["a"]);
    expect(id('[?n :node/child [:node/id "a"]]')).toEqual(["a"]);
  });

  test("each says what compares it, so a reader can count only some", () => {
    const query = queryForm(
      '[:find ?n :where [?n :node/text "a"] [$ ?n :node/text "b"] [?n :node/child [:node/text "c"]] [?n :node/text ?t] [(= ?t "d")] [(contains? #{"e"} ?t)]]',
    );
    if (query === null) throw new Error("the text is a query");
    expect(comparisonsWith(query, ":node/text").map(({ by, text }) => [by, text])).toEqual([
      ["pattern", "a"],
      ["pattern", "b"],
      ["lookup", "c"],
      ["=", "d"],
      ["contains?", "e"],
    ]);
  });

  test("only the attribute asked about is read", () => {
    const text =
      '[:find ?id ?text :where [?n :f/sys.f.type ?t] [?t :node/id "t.todo"] [?n :node/id ?id] [?n :node/text ?text]]';
    expect(compared(text)).toEqual([]);
    expect(compared(text, ":node/id")).toEqual(["t.todo"]);
  });

  test("contains, starts-with and ends-with are search, not a comparison", () => {
    expect(
      compared(
        '[:find ?n :where [?n :node/text ?t] [(clojure.string/includes? ?t "todo")] [(clojure.string/starts-with? ?t "a")]]',
      ),
    ).toEqual([]);
  });

  test("an equality over a variable bound to something else is not one", () => {
    expect(compared('[:find ?n :where [?n :f/status ?s] [(= ?s "todo")]]')).toEqual([]);
  });
});

/** A query that finds `inside`, `deep` values deep. */
const nested = (open: string, inside: string, close: string, deep: number): string =>
  `[:find ${open.repeat(deep)}${inside}${close.repeat(deep)}]`;

describe("queryForm", () => {
  test("a query is a vector that opens with :find, or a map that holds it", () => {
    expect(queryForm("; mine\n[:find ?n :where [?n :x 1]]")?.k).toBe("vec");
    expect(queryForm("{:where [[?n :x 1]] :find [?n]}")?.k).toBe("map");
  });

  test("text that is not one query is none", () => {
    for (const text of [
      "[:find ?n :where",
      "",
      '[?n :node/text "todo"]',
      'the query used [?n :node/text "todo"] once',
      "[:find ?n :where [?n :x 1]] and more",
      "[:in $ :find ?n]",
      '{:text ":find"}',
    ])
      expect(queryForm(text)).toBeNull();
  });

  // Any text a store holds is asked whether it is a query, so none may cost the asker its stack.
  test("nor is one nested past what the reader reads, however it nests", () => {
    for (const [open, inside, close] of [
      ["[", "?n", "]"],
      ["(", "?n", ")"],
      ["#{", "?n", "}"],
      ["{:k ", "?n", "}"],
      ["#_", "", "?n "],
    ] as const) {
      expect(queryForm(nested(open, inside, close, 200))?.k).toBe("vec");
      expect(queryForm(nested(open, inside, close, 100_000))).toBeNull();
    }
    // What stands beside a value is not inside it.
    expect(queryForm(`[:find ${"[?n] #_ {} ".repeat(1000)}]`)?.k).toBe("vec");
  });
});

test("formsIn is every form a query is made of, in the order written", () => {
  const form = readEdn('[:find ?a :where [(f #{"b" [2]} {:k ?c})]]');
  if (form === null) throw new Error("the text is EDN");
  const words = [...formsIn(form)].flatMap((each) =>
    each.k === "vec" || each.k === "list" || each.k === "set" || each.k === "map" ? [] : [each.v],
  );
  expect(words).toEqual([":find", "?a", ":where", "f", "b", 2, ":k", "?c"]);
});
