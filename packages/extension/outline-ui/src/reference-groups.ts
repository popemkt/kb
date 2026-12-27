import { type SchemaIndex, type TagBadge, WORKSPACE_ROOT_ID } from "@kb/ui-sdk";
import {
  type BacklinkRelation,
  type BacklinkRow,
  relationWords,
  rowBreadcrumbs,
} from "./backlinks";
import type { Crumb } from "./crumbs";

/**
 * References written in one place: the rows that are children of one node
 * (DESIGN-UI.md → References). The place is where a reader would go to see
 * them in context, so a page's References read as that page's outline does,
 * place by place, and the path above a place is drawn once, not once per row.
 */
export interface ReferenceGroup<Row> {
  /** The node the rows are children of; null for rows at the top level. */
  readonly place: string | null;
  /** The path above the place, outermost first (home omitted). */
  readonly crumbs: readonly Crumb[];
  /** The rows, in the order the place holds them. */
  readonly rows: readonly Row[];
}

/**
 * References through one field: the nodes that hold this one as their
 * `field` (DESIGN-UI.md → References), and how they relate to it.
 */
export interface RelationGroup extends BacklinkRelation {
  /** The tags every row carries, which the heading says once for them all. */
  readonly tags: readonly TagBadge[];
  /** The rows, the newest edit first, each with the tags the others do not share. */
  readonly rows: readonly BacklinkRow[];
}

/**
 * `rows` by the field each points here through, the field most of them use
 * first. A row that points here through two fields is in both groups.
 */
export function groupByRelation(
  rows: readonly BacklinkRow[],
  schema: SchemaIndex,
): RelationGroup[] {
  const byField = new Map<string, { relation: BacklinkRelation; members: BacklinkRow[] }>();
  for (const row of rows)
    for (const relation of row.relations) {
      const group = byField.get(relation.field) ?? { relation, members: [] };
      group.members.push(row);
      byField.set(relation.field, group);
    }

  const editedAt = (row: BacklinkRow) => schema.get(row.id)?.updatedAt ?? "";
  return [...byField.values()]
    .map(({ relation, members }): RelationGroup => {
      const [first, ...others] = members;
      const tags = (first?.tags ?? []).filter((tag) =>
        others.every((row) => row.tags.some(({ id }) => id === tag.id)),
      );
      const shared = new Set(tags.map(({ id }) => id));
      return {
        ...relation,
        tags,
        rows: members
          .map((row) => ({ ...row, tags: row.tags.filter(({ id }) => !shared.has(id)) }))
          .toSorted((a, b) => editedAt(b).localeCompare(editedAt(a)) || a.id.localeCompare(b.id)),
      };
    })
    .toSorted(
      (a, b) => b.rows.length - a.rows.length || relationWords(a).localeCompare(relationWords(b)),
    );
}

/** The latest edit among `ids`, as the ISO stamp compares. */
function latestEdit(schema: SchemaIndex, ids: readonly string[]): string {
  let latest = "";
  for (const id of ids) {
    const at = schema.get(id)?.updatedAt ?? "";
    if (at > latest) latest = at;
  }
  return latest;
}

/**
 * `rows` grouped by their place, the place most recently written in first,
 * each group's rows in the place's own order. Ties keep the order the rows
 * came in.
 */
export function groupByPlace<Row>(
  rows: readonly Row[],
  idOf: (row: Row) => string,
  schema: SchemaIndex,
): ReferenceGroup<Row>[] {
  const byPlace = new Map<string | null, Row[]>();
  for (const row of rows) {
    const parent = schema.get(idOf(row))?.parentId ?? null;
    const place = parent === WORKSPACE_ROOT_ID ? null : parent;
    const group = byPlace.get(place) ?? [];
    group.push(row);
    byPlace.set(place, group);
  }

  const groups = [...byPlace].map(([place, members]) => {
    const order = place === null ? [] : (schema.get(place)?.children ?? []);
    const at = (row: Row) => {
      const index = order.indexOf(idOf(row));
      return index === -1 ? order.length : index;
    };
    return {
      group: {
        place,
        crumbs: place === null ? [] : rowBreadcrumbs(schema, place),
        rows: members.toSorted((a, b) => at(a) - at(b)),
      },
      latest: latestEdit(schema, members.map(idOf)),
    };
  });
  return groups
    .toSorted((a, b) => (a.latest === b.latest ? 0 : a.latest > b.latest ? -1 : 1))
    .map(({ group }) => group);
}
