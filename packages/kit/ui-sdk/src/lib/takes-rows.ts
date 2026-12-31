/**
 * Which frames a person makes and arranges rows in, by hand. In Trash there
 * is nothing to make and nothing to arrange: what is there was put there by a
 * delete, which wrote down where it was (DESIGN-UI.md → Trash). Nor is there
 * at a root that lists leave out: what stands there is kept for its family,
 * as a tag's template is, and a row moved out to it would be lost to its page. This is the
 * one reading of it, for every gesture that makes a row or gives one another
 * place: a key, the node menu, a drag, a paste, a strip that adds a row.
 */
import { SYSTEM_IDS } from "@kb/model";
import { browserHost } from "../host";
import type { SchemaIndex } from "./schema";

/** Whether a row can be made in the frame `frameId` (null: the top level), or given a place there, by hand. */
export const takesNewRows = (frameId: string | null): boolean =>
  frameId === null ||
  (frameId !== SYSTEM_IDS.trash && !browserHost().rules.unlisted.includes(frameId));

/** The rows as they stand, each with the row it is under. */
interface Placed {
  get(id: string): { readonly parentId: string | null } | undefined;
}

const parentIn = (rows: Placed, id: string): string | null => rows.get(id)?.parentId ?? null;

/** Whether row `id` may be arranged where it stands: indented, moved past a sibling, split, or joined to the row beside it. */
export const arrangesRow = (rows: Placed, id: string): boolean => takesNewRows(parentIn(rows, id));

/** Whether row `id` may be moved out a level, which gives it a place beside its parent. */
export function outdentsRow(rows: Placed, id: string): boolean {
  const parent = parentIn(rows, id);
  return takesNewRows(parent) && (parent === null || arrangesRow(rows, parent));
}

/**
 * Whether the rows `moved` can be dropped under `parent` (null: the top
 * level): where a row can be made by hand, and under no node in Trash but the
 * one they are in already, which would take them along when it is deleted for
 * good.
 */
export function mayDropUnder(
  schema: Pick<SchemaIndex, "trashRootOf">,
  moved: ReadonlySet<string>,
  parent: string | null,
): boolean {
  if (!takesNewRows(parent)) return false;
  const root = parent === null ? undefined : schema.trashRootOf(parent);
  return root === undefined || [...moved].every((id) => schema.trashRootOf(id) === root);
}
