/** Shown results leave out the contents of Trash and the roots a family names. Program queries see everything. */
import { leavingOut, programOf, readEdn, type Program } from "@kb/datalog";
import { SYSTEM_IDS, subtreesOf, type NodeId } from "@kb/model";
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

const TREE = {
  id: ":node/id",
  member: KB_DIALECT.listing.member,
};

/** Every text of `value`, a query's inputs or its rows as JSON. */
function textsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return typeof value === "object" && value !== null ? Object.values(value).flatMap(textsIn) : [];
}

/** The ids a query or input names, as an id alone or in EDN. */
function namesIn(text: string): string[] {
  const form = readEdn(text);
  return form === null ? [text] : [text, ...namedIn(form)];
}

/** A query that names a root includes its contents. Naming a Trash provenance field asks about Trash too. */
export function shownQuery(
  edn: string,
  inputs: readonly unknown[],
  roots: readonly NodeId[],
): Program {
  const program = programOf(parseEdn(edn), KB_DIALECT, inputs);
  const named = new Set([edn, ...textsIn(inputs)].flatMap(namesIn));
  const tops = roots.filter((id) => !named.has(id));
  if (![...TRASH].some((id) => named.has(id))) tops.push(SYSTEM_IDS.trash);
  return tops.length === 0 ? program : leavingOut(program, { ...TREE, tops });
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

/** What listings and search omit, before counting hits. */
export function omitted(
  index: Pick<NodeIndex, "unlistedRoots" | "trashed"> & {
    stored: Parameters<typeof subtreesOf>[0];
  },
  withTrash = false,
) {
  const children = index.unlistedRoots.flatMap((id) => index.stored.get(id)?.children ?? []);
  const hidden = subtreesOf(index.stored, children);
  return { has: (id: NodeId) => hidden.has(id) || (!withTrash && index.trashed.has(id)) };
}
