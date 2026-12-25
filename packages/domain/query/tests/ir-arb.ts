/**
 * A generator of queries as the IR holds them, over the few names and
 * attributes conditions are made of (`ir/conditions.ts`), so that many come
 * near one a condition lowers to and most are none. The IR at its widest is
 * drawn by `@kb/datalog`'s own tests, for its printer.
 */
import fc from "fast-check";
import { isCanonicalIr, PREDICATES, type Clause, type IrQuery, type Term } from "@kb/datalog";
import { KB_DIALECT } from "../src/ir/kb-dialect.ts";

const name = fc.constantFrom("n", "n", "id", "a", "v", "s", "o");
const variable = name.map((n) => ({ t: "var" as const, name: n }));
const literal = fc.oneof(
  fc.oneof(fc.constantFrom("a", "tag.todo", ""), fc.string()).map((value) => ({
    t: "str" as const,
    value,
  })),
  fc.constantFrom(-7, 0, 3, 1.5).map((value) => ({ t: "num" as const, value })),
  fc.boolean().map((value) => ({ t: "bool" as const, value })),
);
const term: fc.Arbitrary<Term> = fc.oneof(variable, literal, fc.constant({ t: "blank" as const }));
const attr = fc.constantFrom(
  ":node/id",
  ":node/is",
  ":node/text",
  ":node/child",
  ":node/mentions",
  ":node/created-at",
  ":f/status",
  ":f/due",
);
const join = fc.option(fc.uniqueArray(name, { maxLength: 2 }), { nil: undefined });
const joined = <T extends object>(over: T, shared: string[] | undefined) => ({
  ...over,
  ...(shared === undefined ? {} : { join: shared }),
});

const clause: fc.Arbitrary<Clause> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("pattern" as const),
      entity: name,
      attr,
      value: term,
    }),
  },
  fc.record({ kind: fc.constant("children" as const), parent: name, child: name, order: name }),
  fc.record({ kind: fc.constant("reach" as const), from: name, to: name, edge: attr }),
  fc.record({
    kind: fc.constant("rule" as const),
    name: name,
    args: fc.array(term, { maxLength: 2 }),
  }),
  fc
    .record({
      fn: fc.constantFrom(...PREDICATES, ...KB_DIALECT.functions),
      args: fc.array(fc.oneof(variable, literal), { maxLength: 2 }),
      bind: fc.option(name, { nil: undefined }),
    })
    .map(({ bind, ...call }) => ({
      kind: "predicate" as const,
      ...call,
      ...(bind === undefined ? {} : { bind }),
    })),
);

function conjunction(depth: number): fc.Arbitrary<Clause[]> {
  if (depth === 0) return fc.array(clause, { minLength: 1, maxLength: 3 });
  const inner = conjunction(depth - 1);
  const group: fc.Arbitrary<Clause> = fc.oneof(
    fc
      .tuple(fc.array(inner, { minLength: 1, maxLength: 3 }), join)
      .map(([branches, shared]) => joined({ kind: "or" as const, branches }, shared)),
    fc
      .tuple(inner, join)
      .map(([clauses, shared]) => joined({ kind: "not" as const, clauses }, shared)),
  );
  return fc.array(fc.oneof(clause, clause, group), { minLength: 1, maxLength: 4 });
}

/** Queries of one column, as the canonical domain has them (`isCanonicalIr`). */
export const irArb: fc.Arbitrary<IrQuery> = conjunction(2)
  .map((where): IrQuery => ({ kind: "query", find: [{ kind: "var", name: "id" }], where }))
  .filter((ir) => isCanonicalIr(ir, KB_DIALECT));
