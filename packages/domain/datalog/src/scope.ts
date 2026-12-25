/**
 * Which clauses speak about a conjunction's own variables. A plain `or`'s
 * branches share every variable with the scope around them, and must all use
 * the same ones; an `or-join` shares only its join vector, so its branches
 * keep the rest private; a `not` binds nothing outside itself.
 */
import type { Clause } from "./ir.ts";

/** `where`'s clauses, each plain `or` in it replaced by the clauses of its branches, at any depth. */
export function ownClauses(where: readonly Clause[]): Clause[] {
  return where.flatMap((c) =>
    c.kind === "or" && c.join === undefined ? c.branches.flatMap(ownClauses) : [c],
  );
}

/** The variables `where` binds in its own scope; one bound only inside a `not`, or an `or-join` branch off its join, is not. */
export function boundVars(where: readonly Clause[]): Set<string> {
  return new Set(ownClauses(where).flatMap(bindsOf));
}

function bindsOf(c: Clause): readonly string[] {
  switch (c.kind) {
    case "pattern":
      return c.value.t === "var" ? [c.entity, c.value.name] : [c.entity];
    case "children":
      return [c.parent, c.child];
    case "reach":
      return [c.from, c.to];
    case "rule":
      return c.args.flatMap((a) => (a.t === "var" ? [a.name] : []));
    case "predicate":
      return c.bind === undefined ? [] : [c.bind];
    case "or":
      return c.join ?? [];
    case "not":
      return [];
    default: {
      const _exhaustive: never = c;
      return _exhaustive;
    }
  }
}
