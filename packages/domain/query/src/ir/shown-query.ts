/**
 * A query as a person is shown its rows (DESIGN.md → Removal → Out of
 * sight): the query itself, and that no node it answers with is in Trash.
 * The one place a query is made to name Trash.
 */
import { alsoWhere, answerNodes, queryForm } from "@kb/datalog";
import { SYSTEM_IDS } from "@kb/model";
import { KB_DIALECT } from "./kb-dialect.ts";
import { namedIn } from "./query-references.ts";

/** What a query about Trash names: the place, or a field that says where a node in it was. */
const TRASH: ReadonlySet<string> = new Set([
  SYSTEM_IDS.trash,
  SYSTEM_IDS.trashAtField,
  SYSTEM_IDS.trashFromField,
  SYSTEM_IDS.trashRankField,
]);

const NAMING = { id: ":node/id", ...KB_DIALECT.listing };

/** That Trash is not above `node`, or, given `held`, the node `node` is the id of. */
const notInTrash = (node: string, held = node): string =>
  `(not-join [${node}] [?sys.trash :node/id "${SYSTEM_IDS.trash}"] (reach ?sys.trash :node/child ${held})${held === node ? "" : ` [${held} :node/id ${node}]`})`;

function shown(edn: string): string {
  const query = queryForm(edn);
  if (query === null || namedIn(query).some((id) => TRASH.has(id))) return edn;
  const { nodes, unread } = answerNodes(query, NAMING);
  const clauses = [
    ...nodes.map((node) => notInTrash(node)),
    ...unread.map((name) => notInTrash(name, "?sys.trash.held")),
  ];
  return clauses.length === 0 ? edn : alsoWhere(query, clauses);
}

/** How many queries are kept as they were last shown, the first of them forgotten first. */
const KEPT = 256;
const kept = new Map<string, string>();

/**
 * `edn` as a person is shown its rows: no node it answers with is in Trash
 * (`answerNodes` says which those are). A query that itself names Trash, or
 * one of the fields that say where a node there was, asks about it and is
 * left alone; so is text that is no query, for the engine to refuse. A
 * program is given what it asks, so it does not ask through this.
 */
export function shownQuery(edn: string): string {
  const known = kept.get(edn);
  if (known !== undefined) return known;
  const query = shown(edn);
  for (const [oldest] of kept) {
    if (kept.size < KEPT) break;
    kept.delete(oldest);
  }
  kept.set(edn, query);
  return query;
}
