/**
 * Who names each view node, read from the whole graph (DESIGN.md → View
 * nodes): the reverse read a view node's title takes.
 */
import { SYSTEM_IDS, viewHostsOf, type ViewHostOf } from "@kb/model";
import type { SchemaIndex } from "./schema";
import type { OutlineNode } from "./types";

type Trashed = ReturnType<SchemaIndex["trashed"]>;

const hostsByRows = new WeakMap<
  readonly OutlineNode[],
  { readonly trashed: Trashed; readonly hosts: ViewHostOf }
>();

/** Who names each view node, one in Trash only where no other does, read of the rows that name any once while they stand. */
function hostsAmong(rows: readonly OutlineNode[], trashed: Trashed): ViewHostOf {
  const kept = hostsByRows.get(rows);
  if (kept?.trashed === trashed) return kept.hosts;
  const live = rows.filter(({ id }) => !trashed.has(id));
  const hosts = viewHostsOf([...live, ...rows]);
  hostsByRows.set(rows, { trashed, hosts });
  return hosts;
}

/**
 * Who names each view node in `schema` (`viewHostsOf`), read when a view
 * node is asked about, so a reader that names none depends on no host.
 * Every surface that names a node from the whole graph passes it to the
 * title, so a view node reads as what it is a view of.
 */
export function viewHostsIn(schema: SchemaIndex): ViewHostOf {
  return (view) => hostsAmong(schema.naming(SYSTEM_IDS.viewsField), schema.trashed())(view);
}
