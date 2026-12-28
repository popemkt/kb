/** Which pages take rows as they are typed. */
import { isQueryNode, type NodeLike } from "@kb/model";
import { takesNewRows } from "@kb/ui-sdk";
import { projectsRows, type FrameViewKey } from "@kb/views";

/**
 * Whether a page takes rows typed into it: a node shown as a list, not in a
 * projected view (a table, a board), and not a query, whose rows are its
 * results. Such a page offers the strip that adds a row at its end, and
 * Enter from its title opens a first row.
 */
export function takesRows(node: NodeLike, view: FrameViewKey | null): boolean {
  return takesNewRows(node.id) && !projectsRows(view) && !isQueryNode(node);
}
