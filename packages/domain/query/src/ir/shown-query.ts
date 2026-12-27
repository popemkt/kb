/**
 * A query as a person is shown its rows (DESIGN.md → Removal → Out of
 * sight): asked without what is in Trash. The one place a query is made to
 * know of Trash.
 */
import { leavingOut, programOf, readEdn, type Program } from "@kb/datalog";
import { SYSTEM_IDS } from "@kb/model";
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

/** Every text of `value`, a query's inputs as JSON. */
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
