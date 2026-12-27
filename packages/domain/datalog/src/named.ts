/**
 * What a query says in so many words, for a host that keeps queries and asks
 * what they name. Read from the EDN itself and not the IR, so a query outside
 * the IR's subset is read too.
 */
import { readEdn, type Edn } from "./edn.ts";

/** A query is a vector that opens with `:find`, or a map that holds it. */
const FIND = ":find";
const isFind = (form: Edn | undefined): boolean => form?.k === "kw" && form.v === FIND;

/**
 * `text` as one query, or null when it is not one: prose that quotes a
 * clause is not, nor is a query still being written. Most text holds no
 * `:find` at all and is not read further, so it is cheap to ask of any.
 */
export function queryForm(text: string): Edn | null {
  if (!text.includes(FIND)) return null;
  const form = readEdn(text);
  if (form?.k === "vec") return isFind(form.v[0]) ? form : null;
  return form?.k === "map" && form.v.some(([key]) => isFind(key)) ? form : null;
}

/** The forms `form` holds, in the order they are written: a map's are each key and its value. */
function partsOf(form: Edn): readonly Edn[] {
  if (form.k === "map") return form.v.flat();
  return form.k === "vec" || form.k === "list" || form.k === "set" ? form.v : [];
}

/** Every form `form` is made of, itself first, in the order they are written. */
export function* formsIn(form: Edn): Generator<Edn, void> {
  const left = [form];
  for (let next = left.pop(); next !== undefined; next = left.pop()) {
    yield next;
    for (const part of partsOf(next).toReversed()) left.push(part);
  }
}

/**
 * The calls that hold a value to others as they stand, or give a variable
 * its values; contains, starts-with and ends-with are search.
 */
const SAMENESS = new Set([
  "=",
  "==",
  "not=",
  "!=",
  "identical?",
  "contains?",
  "ground",
  "identity",
]);

/** A text a query compares an attribute with, and what compares them: a `pattern`, a `lookup` ref, or the function it calls (`=`). */
interface Comparison {
  readonly by: string;
  readonly text: string;
}

/**
 * The value term of `[?e <attr> x]` or `[$src ?e <attr> x]`, a pattern, and
 * of `[<attr> x]`, a lookup ref; null for any other form.
 */
function valueOf(form: Edn, attr: string): { readonly by: string; readonly value: Edn } | null {
  if (form.k !== "vec") return null;
  const at = form.v.findIndex((item) => item.k === "kw" && item.v === attr);
  if (at < 0 || at > 2 || form.v.length !== at + 2) return null;
  if (at === 2 && form.v[0]?.k !== "sym") return null;
  const value = form.v[at + 1];
  return value === undefined ? null : { by: at === 0 ? "lookup" : "pattern", value };
}

/** Which of {@link SAMENESS} the clause `form` calls, as `[(= a b)]` and `[(ground a) ?x]` do; null for any other form. */
function samenessOf(form: Edn): string | null {
  const call = form.k === "vec" ? form.v[0] : undefined;
  const fn = call?.k === "list" ? call.v[0] : undefined;
  return fn?.k === "sym" && SAMENESS.has(fn.v) ? fn.v : null;
}

/**
 * What `query` compares `attr` with by equality: `"todo"` in
 * `[?n <attr> "todo"]`, in a lookup ref, `[<attr> "todo"]`, and in
 * `[(= ?t "todo")]`, `[(contains? #{"todo"} ?t)]` or their like where a
 * pattern binds `?t` to `attr`. A variable is matched wherever the query
 * binds it, inside `or` and `not` too, so the answer errs towards finding.
 */
export function comparisonsWith(query: Edn, attr: string): Comparison[] {
  const found: Comparison[] = [];
  const bound = new Set<string>();
  const calls: { readonly by: string; readonly clause: Edn }[] = [];
  for (const form of formsIn(query)) {
    const matched = valueOf(form, attr);
    if (matched?.value.k === "str") found.push({ by: matched.by, text: matched.value.v });
    else if (matched?.value.k === "sym" && matched.value.v.startsWith("?"))
      bound.add(matched.value.v);
    const by = samenessOf(form);
    if (by !== null) calls.push({ by, clause: form });
  }
  for (const { by, clause } of calls) {
    const forms = [...formsIn(clause)];
    if (!forms.some((form) => form.k === "sym" && bound.has(form.v))) continue;
    for (const form of forms) if (form.k === "str") found.push({ by, text: form.v });
  }
  return found;
}
