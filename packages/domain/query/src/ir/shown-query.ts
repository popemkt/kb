/**
 * A query and what is in Trash (DESIGN.md → Removal): a person is shown its
 * rows asked without it, the one place a query is made to know of Trash, and
 * a program is given them as it asks, with which of the nodes they name are
 * there.
 */
import { leavingOut, programOf, readEdn, type Program } from "@kb/datalog";
import { SYSTEM_IDS, type NodeId } from "@kb/model";
import type { NodeIndex } from "../index/index.ts";
import { KB_DIALECT, parseEdn } from "./kb-dialect.ts";
import { namedIn } from "./query-references.ts";

/** What a query about Trash names: the place, or a field that says where a node in it was. */
const TRASH: ReadonlySet<string> = new Set([
  SYSTEM_IDS.trash,
  SYSTEM_IDS.trashAtField,
  SYSTEM_IDS.trashFromField,
  SYSTEM_IDS.trashRankField,
]);

const IN_TRASH = {
  id: ":node/id",
  member: KB_DIALECT.listing.member,
  top: SYSTEM_IDS.trash,
};

/** Every text of `value`, a query's inputs or its rows as JSON. */
function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(textsIn) : [];
}

/** Whether `text`, a query, or an input of one, names Trash: an id alone, or EDN that has it. */
function namesTrash(text: string): boolean {
  if (TRASH.has(text)) return true;
  const form = readEdn(text);
  return form !== null && namedIn(form).some((id) => TRASH.has(id));
}

/**
 * `edn`, asked with `inputs`, as a person is shown its rows: nothing in Trash
 * is in them (`leavingOut` says how). A query that itself names Trash, or one
 * of the fields that say where a node there was, asks about it and is left as
 * it is written. A program is given what it asks, so it does not ask through
 * this.
 */
export function shownQuery(edn: string, inputs: readonly unknown[]): Program {
  const program = programOf(parseEdn(edn), KB_DIALECT, inputs);
  return [edn, ...textsIn(inputs)].some(namesTrash) ? program : leavingOut(program, IN_TRASH);
}

/**
 * The nodes in Trash that `rows` name by id, each once: in a column, a list or
 * a pull. A row that holds no id of a node, but its text or a count of it, names none.
 */
export function trashedAmong(
  { trashed }: Pick<NodeIndex, "trashed">,
  rows: readonly unknown[],
): NodeId[] {
  if (trashed.size === 0) return [];
  return [...new Set(textsIn(rows))].filter((text) => trashed.has(text));
}
