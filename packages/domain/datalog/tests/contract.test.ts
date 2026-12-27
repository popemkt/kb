/**
 * What a host promises (`brokenPromises`), of the hosts these tests answer
 * over, and that a host that breaks a promise is told which. A host of the
 * package's runs the same check over its own facts.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  brokenPromises,
  Entity,
  parseEdn,
  programOf,
  runProgram,
  Standing,
  type Facts,
  type Relation,
  type StatedFact,
  type Value,
} from "@kb/datalog";
import { ID, MemoryFacts, to } from "./memory-facts.ts";
import { DIALECT } from "./host.ts";
import { factsOf, node, outline, type OutlineNode } from "./outline.ts";

const IDS = ["a", "b", "c", "ab", "B"];
const some = fc.uniqueArray(fc.constantFrom(...IDS), { maxLength: 3 });
const value: fc.Arbitrary<Value> = fc.oneof(
  fc.constantFrom<Value>("", "a", 0, 1.5, true, false, ["a", 1], []),
  fc.constantFrom(...IDS).map(to),
);
const graphArb: fc.Arbitrary<OutlineNode[]> = fc.uniqueArray(
  fc
    .record({
      id: fc.constantFrom(...IDS),
      text: fc.constantFrom("a", "b", ""),
      children: some,
      mentions: some,
      fields: fc.dictionary(fc.constantFrom("f", "g"), fc.array(value, { maxLength: 4 })),
    })
    .map(({ id, ...over }) => node(id, over)),
  { selector: ({ id }) => id },
);

describe("a graph held as a list of facts", () => {
  test("keeps every promise, whatever it holds and whatever it held before", () => {
    fc.assert(
      fc.property(fc.array(graphArb, { minLength: 1, maxLength: 3 }), ([first = [], ...then]) => {
        const facts = outline(first);
        expect(brokenPromises(facts, factsOf(first))).toEqual([]);
        for (const nodes of then) {
          facts.restate(factsOf(nodes));
          expect(brokenPromises(facts, factsOf(nodes))).toEqual([]);
        }
      }),
      { numRuns: 200 },
    );
  });
});

describe("a host that names its entities by an attribute of its own", () => {
  /** Two people, each held with what is said of them. */
  class Person extends Entity {
    readonly said: Readonly<Record<string, readonly Value[]>>;
    constructor(id: string, said: Readonly<Record<string, readonly Value[]>>) {
      super(id);
      this.said = { ":person/name": [id], ...said };
    }
  }
  const bob = new Person("bob", { ":person/age": [41] });
  const ann = new Person("ann", { ":person/knows": [bob] });
  const all = [...new Standing([bob, ann])];
  const relation = (attr: string): Relation => {
    const of = (e: Person): readonly Value[] => e.said[attr] ?? [];
    const holders = all.filter((e) => of(e).length > 0);
    return {
      one: null,
      single: true,
      of,
      holding: (v) => holders.filter((e) => of(e).includes(v)),
      all: () => holders,
      scan: () => holders.map((e) => [e, of(e)] as const),
      size: () => holders.length,
      sharing: () => 1,
    };
  };
  const people: Facts = {
    id: ":person/name",
    size: all.length,
    relation,
    attributes: () => [":person/name", ":person/knows", ":person/age"],
    attributesOf: ({ said }: Person) => Object.keys(said),
  };

  test("keeps every promise", () => {
    expect(
      brokenPromises(people, [
        ["ann", ":person/name", "ann"],
        ["bob", ":person/name", "bob"],
        ["ann", ":person/knows", [":person/name", "bob"]],
        ["bob", ":person/age", 41],
      ]),
    ).toEqual([]);
  });

  test("is asked by it: a lookup ref, a pull and a row all name an entity so", () => {
    const answer = (edn: string) =>
      runProgram(programOf(parseEdn(edn, DIALECT), DIALECT), { facts: people, functions: {} })
        .answer;
    expect(answer('[:find ?who :where [?who :person/knows [:person/name "bob"]]]').rows).toEqual([
      ["ann"],
    ]);
    expect(answer("[:find (pull ?p [*]) :where [?p :person/knows _]]").rows).toEqual([
      [{ ":person/name": "ann", ":person/knows": "bob" }],
    ]);
  });
});

/** `facts`, two of its entities standing in each other's place. */
const swapped = (facts: Facts): Facts => {
  const [a, b] = [...facts.relation(ID).all()];
  if (a !== undefined && b !== undefined) [a.standing, b.standing] = [b.standing, a.standing];
  return facts;
};

/** `facts`, its entities as they are made: `Standing` has numbered none. */
const unnumbered = (facts: Facts): Facts => {
  for (const e of facts.relation(ID).all()) e.standing = 0;
  return facts;
};

describe("a host that breaks a promise is told which", () => {
  const stated: readonly StatedFact[] = [
    ["a", ID, "a"],
    ["b", ID, "b"],
    ["a", ":f/to", to("b")],
    ["a", ":f/to", 1],
    ["b", ":f/to", 1],
  ];
  const kept = new MemoryFacts(stated);
  /** `kept`, its relations of `:f/to` as `over` has them. */
  const but = (over: (r: Relation) => Partial<Relation>): Facts => ({
    id: kept.id,
    size: kept.size,
    relation: (attr) => {
      const relation = kept.relation(attr);
      return attr === ":f/to" ? ({ ...relation, ...over(relation) } as Relation) : relation;
    },
    attributes: () => kept.attributes(),
    attributesOf: (e) => kept.attributesOf(e),
  });

  test.each<[string, Facts, string]>([
    ["a value left out", but((r) => ({ of: (e) => r.of(e).slice(1) })), "of(a) is each value"],
    ["another order", but((r) => ({ of: (e) => r.of(e).toReversed() })), "of(a) is each value"],
    ["a holder left out", but(() => ({ holding: () => [] })), "holding(1) is everyone"],
    [
      "a holder twice",
      but((r) => ({ holding: (v) => [...r.holding(v), ...r.holding(v)] })),
      "holding(b) is everyone",
    ],
    ["everyone twice", but((r) => ({ all: () => [...r.all(), ...r.all()] })), "all is everyone"],
    ["a scan of nobody", but(() => ({ scan: () => [] })), "scan is all"],
    [
      "two values of a single attribute",
      but(() => ({ single: true })),
      "no entity holds two values",
    ],
    [
      "one value of an attribute that has two",
      but(() => ({ one: () => 1 })),
      "one(a) is the one value",
    ],
    ["no size", but(() => ({ size: () => Number.NaN })), "size is a number"],
    ["another size", { ...but(() => ({})), size: 3 }, "size is how many"],
    [
      "an attribute unnamed",
      { ...but(() => ({})), attributes: () => [ID] },
      ":f/to: attributes names it",
    ],
    [
      "an attribute named twice",
      { ...but(() => ({})), attributes: () => [...kept.attributes(), ID] },
      "attributes names each once",
    ],
    [
      "an attribute of an entity unnamed",
      { ...but(() => ({})), attributesOf: () => [ID] },
      "attributesOf(a) names it",
    ],
    ["entities out of order", swapped(new MemoryFacts(stated)), "stand by id"],
    ["entities not numbered", unnumbered(new MemoryFacts(stated)), "stand by id"],
  ])("%s", (_label, facts, says) => {
    expect(brokenPromises(facts, stated).join("\n")).toContain(says);
  });

  test.each<[string, Value]>([
    ["a set", new Set([1])],
    ["nothing", null],
    ["an object in a vector", [{ a: 1 }]],
  ])("%s as a value", (_label, held) => {
    const facts: readonly StatedFact[] = [...stated, ["b", ":f/other", held]];
    expect(brokenPromises(new MemoryFacts(facts), facts).join("\n")).toContain("a value is a text");
  });

  test("and the same host with nothing broken is told nothing", () => {
    expect(
      brokenPromises(
        but(() => ({})),
        stated,
      ),
    ).toEqual([]);
  });
});
