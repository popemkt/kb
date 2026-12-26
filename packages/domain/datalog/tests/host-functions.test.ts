/** The functions a host lends: called as the language's own are, and saying until when an answer holds. */
import { describe, expect, test } from "bun:test";
import { DatalogError, programOf, answerProgram, takes } from "@kb/datalog";
import { answered, DIALECT, FUNCTIONS, NOW, parse, rowsOf } from "./host.ts";
import { node, outline } from "./outline.ts";

const facts = outline([
  node("a", { text: "Draft plan", createdAt: "2026-01-04T00:00:00.000Z" }),
  node("b", { text: "retro notes", createdAt: "2025-12-01T00:00:00.000Z" }),
]);

/** Until when the answer to `edn` holds. */
const until = (edn: string, ...inputs: readonly unknown[]) =>
  answered(facts, parse(edn), ...inputs).holdsUntilMs;

describe("a function a host lends", () => {
  test("is called in a query and in its caller's rules", () => {
    const has = '[?n :node/text ?t] [(my/includes-ci? ?t "PLAN")]';
    expect(rowsOf(facts, `[:find ?n :where ${has}]`)).toEqual([["a"]]);
    expect(rowsOf(facts, "[:find ?n :in $ % :where (r ?n)]", `[[(r ?n) ${has}]]`)).toEqual([["a"]]);
  });

  test("is refused where it is written wrong or not lent, by its name", () => {
    expect(() => rowsOf(facts, '[:find ?x :where [(my/includes-ci? "a") ?x]]')).toThrow(
      "'my/includes-ci?' is written (my/includes-ci? s sub), and got 1 argument",
    );
    const edn = '[:find ?x :where [(my/includes-ci? "ab" "a") ?x]]';
    const run = () => answerProgram(programOf(parse(edn), DIALECT), { facts, functions: {} });
    expect(run).toThrow(DatalogError);
    expect(run).toThrow("Unknown function 'my/includes-ci?'");
  });
});

describe("until when an answer holds", () => {
  test("is the least of what the functions it called say, those in its rules too", () => {
    const recent = "[?n :node/created-at ?c] [(my/days-ago 7) ?from] [(<= ?from ?c)]";
    expect(rowsOf(facts, `[:find ?n :where ${recent}]`)).toEqual([["a"]]);
    expect(until(`[:find ?n :where ${recent}]`)).toBe(NOW + 86_400_000);
    expect(until(`[:find ?n :where ${recent} [(my/now) ?now]]`)).toBe(NOW + 1000);
    expect(until("[:find ?n :in $ % :where (r ?n)]", `[[(r ?n) ${recent}]]`)).toBe(
      NOW + 86_400_000,
    );
  });

  test("is until the graph moves where none of them says, and none is asked", () => {
    expect(until('[:find ?n :where [?n :node/text ?t] [(my/includes-ci? ?t "a")]]')).toBeNull();
    let asked = 0;
    const lent = { ...FUNCTIONS, "my/now": { ...takes("", () => ""), until: () => (asked += 1) } };
    const program = programOf(parse("[:find ?n :where [?n :node/id _]]"), DIALECT);
    expect(answerProgram(program, { facts, functions: lent }).holdsUntilMs).toBeNull();
    expect(asked).toBe(0);
  });
});
