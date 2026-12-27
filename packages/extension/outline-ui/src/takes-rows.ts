/** Which frames take new rows, and which pages take them as they are typed. */
import { isQueryNode, type NodeLike, SYSTEM_IDS } from "@kb/model";
import { projectsRows, type FrameViewKey } from "@kb/views";

/** Whether a row can be made in the frame `frameId`: what is in Trash was put there (DESIGN-UI.md → Trash). */
export const takesNewRows = (frameId: string): boolean => frameId !== SYSTEM_IDS.trash;

/**
 * Whether a page takes rows typed into it: a node shown as a list, not in a
 * projected view (a table, a board), and not a query, whose rows are its
 * results. Such a page offers the strip that adds a row at its end, and
 * Enter from its title opens a first row.
 */
export function takesRows(node: NodeLike, view: FrameViewKey | null): boolean {
  return takesNewRows(node.id) && !projectsRows(view) && !isQueryNode(node);
}
