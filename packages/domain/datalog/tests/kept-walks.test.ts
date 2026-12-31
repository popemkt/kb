/**
 * The walks a host keeps from one run to the next. The law is that nothing
 * tells they were kept but the time: a run given the walks of the runs before
 * it answers, and reads, what one given none does. Red cases: forget none of
 * them on a change, or only those that start at the node that changed.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  Entity,
  KeptWalks,
  leavingOut,
  programOf,
  runProgram,
  touches,
  type Facts,
} from "@kb/datalog";
import { drawn, edited, graphOf, IDS, many, queryOf, RULES, RUNS } from "./drawn.ts";
import { DIALECT, FUNCTIONS, parse } from "./host.ts";
import { ID } from "./memory-facts.ts";
import { factsOf, node, outline } from "./outline.ts";

const CHILD = ":node/child";
const LEFT_OUT = { id: ID, member: CHILD, tops: ["bin"] };

const programsOf = (query: string) => {
  const program = programOf(parse(query), DIALECT, [RULES]);
  return [program, leavingOut(program, LEFT_OUT)];
};

test("a run answers, and reads, the same with the walks of the runs before it", () => {
  let kept = 0;
  fc.assert(
    fc.property(fc.gen(), (g) => {
      const d = drawn(g);
      const bin = node("bin", { children: IDS.filter(() => d.chance(3)) });
      let nodes = [...graphOf(d), bin];
      const facts = outline(nodes);
      const keptWalks = new KeptWalks();
      const walk = (): string =>
        `[:find ?n :in $ % :where [?m :node/id "${d.of(IDS)}"] (reach ${d.chance(2) ? `?m ${CHILD} ?n` : `?n ${CHILD} ?m`}${d.of(["", " 1", " 2"])})]`;
      const programs = [...many(d, 2, () => queryOf(d)), walk(), walk()].flatMap(programsOf);
      for (let left = 1 + d.count(3); left > 0; left -= 1) {
        const runs = programs.map((program) => ({
          given: runProgram(program, { facts, functions: FUNCTIONS, keptWalks }),
          alone: runProgram(program, { facts, functions: FUNCTIONS }),
        }));
        for (const { given, alone } of runs) expect(given.answer).toEqual(alone.answer);
        nodes = edited(d, nodes);
        const changed = facts.restate(factsOf(nodes));
        for (const { given, alone } of runs)
          expect(touches(given.reads, changed)).toBe(touches(alone.reads, changed));
        keptWalks.follow(changed);
        kept += keptWalks.along({ edge: CHILD, hops: Infinity, end: "from" }).size;
      }
    }),
    RUNS,
  );
  expect(kept).toBeGreaterThan(50);
}, 30_000);

/** `facts`, telling `asked` each node whose children a run reads. */
const telling = (facts: Facts, asked: (id: string) => void): Facts => ({
  id: facts.id,
  size: facts.size,
  attributes: () => facts.attributes(),
  attributesOf: (e) => facts.attributesOf(e),
  relation: (attr) => {
    const relation = facts.relation(attr);
    if (attr !== CHILD) return relation;
    const of = (e: Entity) => {
      asked(e.id);
      return relation.of(e);
    };
    return { ...relation, of };
  },
});

const board = (binned: readonly string[], under: readonly string[]) => [
  node("bin", { children: binned }),
  node("old", { children: under }),
  ...["deep", "a", "b"].map((id) => node(id, { fields: { est: [1] } })),
];

test("what is left out is walked once, until something goes in or out of it, at any depth", () => {
  const facts = outline(board(["old"], ["deep"]));
  const keptWalks = new KeptWalks();
  let read: string[] = [];
  const host = { facts: telling(facts, (id) => read.push(id)), functions: FUNCTIONS, keptWalks };
  const walkedFor = (query: string) => {
    read = [];
    const program = leavingOut(programOf(parse(query), DIALECT), LEFT_OUT);
    const { rows } = runProgram(program, host).answer;
    return { rows: rows.flat(), read };
  };
  const moved = (nodes: ReturnType<typeof board>) =>
    keptWalks.follow(facts.restate(factsOf(nodes)));

  expect(walkedFor("[:find ?n :where [?n :f/est 1]]")).toEqual({
    rows: ["a", "b"],
    read: ["bin", "old", "deep"],
  });
  expect(walkedFor("[:find (count ?n) . :where [?n :f/est ?e]]")).toEqual({ rows: [2], read: [] });
  moved([...board(["old"], ["deep"]), node("c", { children: ["b"], fields: { est: [1] } })]);
  expect(walkedFor("[:find ?n :where [?n :f/est 1]]")).toEqual({
    rows: ["a", "b", "c"],
    read: [],
  });
  moved(board(["old"], ["deep", "a"]));
  expect(walkedFor("[:find ?n :where [?n :f/est 1]]")).toEqual({
    rows: ["b"],
    read: ["bin", "old", "deep", "a"],
  });
});

describe("what is kept", () => {
  const way = { edge: CHILD, hops: Infinity, end: "from" } as const;
  const startsKept = (walks: KeptWalks) => [...walks.along(way).keys()].map(({ id }) => id);

  test("is the walks asked for last", () => {
    const walks = new KeptWalks();
    const starts = Array.from({ length: 65 }, (_, i) => new Entity(`n${i}`));
    const [first = new Entity(""), ...others] = starts;
    const met = new Set([first]);
    walks.keep(way, first, met);
    for (const start of others.slice(0, 63)) walks.keep(way, start, new Set());
    walks.keep(way, first, met);
    for (const start of others.slice(63)) walks.keep(way, start, new Set());
    expect(startsKept(walks)).toHaveLength(64);
    expect(startsKept(walks)).toContain("n0");
    expect(startsKept(walks)).not.toContain("n1");
  });

  test("is no more nodes than its bound, but for the one asked for last", () => {
    const walks = new KeptWalks();
    const nodes = Array.from({ length: 200_001 }, (_, i) => new Entity(`n${i}`));
    const keep = (id: string, count: number) =>
      walks.keep(way, new Entity(id), new Set(nodes.slice(0, count)));
    keep("small", 10);
    keep("half", 100_000);
    keep("rest", 99_990);
    expect(startsKept(walks)).toEqual(["rest", "half", "small"]);
    keep("one", 1);
    expect(startsKept(walks)).toEqual(["one", "rest", "half"]);
    keep("all", 200_001);
    expect(startsKept(walks)).toEqual(["all"]);
  });
});
