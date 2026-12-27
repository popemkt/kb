/**
 * What a stored query points at (DESIGN.md → Refs): each node it names by id
 * and each field it reads. A value is a query when it reads as one, in
 * whichever field it is: every field that holds one is a text field, so the
 * field cannot say it, as it cannot say which texts hold a `[[id]]` token.
 */
import { comparisonsWith, formsIn, queryForm, type Edn } from "@kb/datalog";
import type { NodeId, PropValue } from "@kb/model";
import type { ValueRefCarrier } from "../index/derived.ts";
import { fieldOf } from "./kb-dialect.ts";

/** The ids `query` compares nodes' ids with, then the fields it reads. */
export function namedIn(query: Edn): NodeId[] {
  const fields = [...formsIn(query)].flatMap((form) =>
    form.k === "kw" ? (fieldOf(form.v) ?? []) : [],
  );
  return [...comparisonsWith(query, ":node/id").map(({ text }) => text), ...fields];
}

/** What `value` names where it is a query; none for any other text. */
function queryReferences(value: PropValue): NodeId[] {
  const query = value.t === "str" ? queryForm(value.v) : null;
  return query === null ? [] : namedIn(query);
}

/** Every stored query as a carrier of the reference relation: what core declares. */
export const QUERY_CARRIER: ValueRefCarrier = {
  refsOf: queryReferences,
  writes: "id",
};
