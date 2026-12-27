/**
 * Standard queries shared by CLI / surface mappers.
 * Keep query syntax here so surface/map.ts stays a flag→action adapter.
 */
import type { IrQuery } from "@kb/datalog";

/** Nodes that reference the `id` input, with id binding outside query text. */
export const BACKLINKS_IR = {
  kind: "query",
  find: [
    { kind: "var", name: "from" },
    { kind: "var", name: "text" },
  ],
  in: ["id"],
  where: [
    { kind: "pattern", entity: "e", attr: ":node/mentions", value: { t: "var", name: "m" } },
    { kind: "pattern", entity: "e", attr: ":node/id", value: { t: "var", name: "from" } },
    { kind: "pattern", entity: "e", attr: ":node/text", value: { t: "var", name: "text" } },
    { kind: "pattern", entity: "m", attr: ":node/id", value: { t: "var", name: "id" } },
  ],
} satisfies IrQuery;

/** All field nodes: id + text. */
export const LIST_FIELDS_QUERY = `[:find ?id ?text
               :where [?n :node/id ?id]
                      [?n :node/text ?text]
                      [?n :f/sys.f.type ?t]
                      [?t :node/id "sys.field"]]`;

/** All tag nodes: id + text. */
export const LIST_TAGS_QUERY = `[:find ?id ?text
               :where [?n :node/id ?id]
                      [?n :node/text ?text]
                      [?n :f/sys.f.type ?t]
                      [?t :node/id "sys.tag"]]`;

/** All nodes with text — CLI filters substring client-side. */
export const LIST_ALL_NODES_QUERY = `[:find ?id ?text
               :where [?n :node/id ?id]
                      [?n :node/text ?text]]`;

const MENTION_SOURCES = `[?e :node/mentions ?m]
                      [?e :node/id ?from]`;

/** Nodes that reference `id` through the carrier-independent mention relation. */
export function backlinksQuery(id: string): string {
  return `[:find ?from ?text
               :where ${MENTION_SOURCES}
                      [?e :node/text ?text]
                      [?m :node/id ${JSON.stringify(id)}]]`;
}
