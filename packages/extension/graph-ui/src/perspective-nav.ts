/** The Graph section's list: the graph view nodes, as sidebar items. */
import { refName } from "@kb/model";
import type { EdnRunner, SchemaIndex, SidebarNavItem } from "@kb/ui-sdk";
import { listPerspectiveNodes } from "./graph-lens";

/** The graph view nodes (view nodes whose view is a renderer), for the Graph section. */
export function listPerspectiveNavItems(run: EdnRunner, schema: SchemaIndex): SidebarNavItem[] {
  return listPerspectiveNodes(run, schema).map((n) => ({
    id: n.id,
    label: refName(n.id, undefined, (id) => schema.get(id)),
  }));
}
