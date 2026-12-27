import {
  contextualTargetOf,
  extractMentions,
  fieldsInOrder,
  isSysPrefixed,
  type RefState,
  relationInverseOf,
  type KbNode,
  SYSTEM_IDS,
} from "@kb/model";
import {
  refNameIn,
  refStateIn,
  type EdnRunner,
  type NodeIndex,
  queryBacklinks,
  rowTitle,
  type SchemaIndex,
  shownNode,
  type TagBadge,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { crumbsTo, type Crumb } from "./crumbs";

/**
 * A typed relation the referrer holds to the node, worded from the node's
 * side: the field's inverse label when it names one ("influenced by"),
 * else "as" and the field's name ("as rule").
 */
export interface BacklinkRelation {
  readonly field: string;
  /** What stands before the name: "as " before a field's, nothing before an inverse label. */
  readonly lead: string;
  /** The inverse label, or the field's name. */
  readonly name: string;
  /** Whether the field is there (`RefName`): a referrer's value outlives a field deleted since. */
  readonly state: RefState;
}

/** A relation in words. */
export const relationWords = ({ lead, name }: BacklinkRelation): string => `${lead}${name}`;

export interface BacklinkRow {
  readonly id: string;
  readonly text: string;
  readonly tags: readonly TagBadge[];
  /**
   * The fields the referrer points here through, whichever carrier reads
   * them: a ref value, a `[[id]]` token in a text value, a date for its
   * day.
   */
  readonly relations: readonly BacklinkRelation[];
  /**
   * Whether the referrer points here in a way no relation names: its own
   * text does, it holds a reference to the node as a row, or only a system
   * field of it does (a canvas that places the node, a tag that has the field).
   */
  readonly mentions: boolean;
}

/** Where a referrer's references are read, field by field (`NodeIndex.referenceFields`). */
export type ReferenceReader = Pick<NodeIndex, "getNode" | "referenceFields">;

/**
 * Other nodes that reference `nodeId`, excluding self-references.
 * Shared by References and Unlinked mentions.
 */
export function otherBacklinks(
  run: EdnRunner,
  nodeId: string,
): Array<{ id: string; text: string }> {
  return queryBacklinks(run, nodeId).filter((b) => b.id !== nodeId);
}

/** Ancestor breadcrumbs above `nodeId` in `schema`, outermost first (home omitted). */
export function rowBreadcrumbs(schema: SchemaIndex, nodeId: string): Crumb[] {
  const parentId = schema.get(nodeId)?.parentId ?? null;
  if (parentId === null || parentId === WORKSPACE_ROOT_ID) return [];
  return crumbsTo(parentId, WORKSPACE_ROOT_ID, schema, schema);
}

/**
 * Nodes that reference `nodeId`, resolved to rows ready to render.
 *
 * The query itself belongs to the query seam (`@kb/ui-sdk`) — one owner for "what references X" — and
 * this is the layer above it that the References section consumes, so the seam
 * keeps one set of callers instead of gaining a component. Which fields a
 * reference comes through is the index's answer (`references`), read by the
 * same carriers that made the reference, so a row never shows a reference
 * without saying where it is.
 *
 * Text comes from the referring node, read from the schema so a referrer
 * outside the current scope is still named, under the same display rule as an
 * outline row, by its title (DESIGN.md → Display text). A contextual
 * reference to the node reads as the node itself, which its page already
 * says, so the row is the place that holds it: the row it is written under,
 * or Home. One the node holds itself is in the page's own rows, and a node
 * tagged with this one is among the instances a tag's page lists.
 */
export function backlinkRows(
  run: EdnRunner,
  schema: SchemaIndex,
  references: ReferenceReader | null,
  nodeId: string,
): BacklinkRow[] {
  const rows = new Map<string, BacklinkRow>();
  // A row that holds a reference to the node may point here itself too: it is one row.
  const add = (
    id: string,
    relations: readonly BacklinkRelation[],
    mentions: boolean,
    text = "",
  ) => {
    const had = rows.get(id);
    const node = schema.get(id);
    rows.set(id, {
      id,
      text: node === undefined ? text : rowTitle(node, schema),
      tags: node === undefined ? [] : shownNode(node, schema).tags,
      relations: [...(had?.relations ?? []), ...relations],
      mentions: mentions || had?.mentions === true,
    });
  };
  for (const { id, text } of otherBacklinks(run, nodeId)) {
    const referrer = references?.getNode(id);
    if (references === null || referrer === undefined) {
      add(id, [], true, text);
      continue;
    }
    const fields = references.referenceFields(referrer, nodeId);
    const relations = relationsThrough(referrer, fields, schema);
    if (contextualTargetOf(referrer) === nodeId) {
      const holder = schema.get(id)?.parentId ?? WORKSPACE_ROOT_ID;
      if (holder !== nodeId) add(holder, [], true);
      if (relations.length > 0) add(id, relations, false, text);
      continue;
    }
    const named = extractMentions(referrer.text).includes(nodeId);
    const onlyTagged = fields.size === 1 && fields.has(SYSTEM_IDS.typeField);
    if (named || !onlyTagged) add(id, relations, named || relations.length === 0, text);
  }
  return [...rows.values()];
}

/**
 * The relations `referrer` holds through `fields`, in the order its fields
 * are listed in (`fieldsInOrder`), each worded as {@link BacklinkRelation}
 * says. A system field (a tag, a view) is scaffolding, not a relation a
 * person named.
 */
function relationsThrough(
  referrer: KbNode,
  fields: ReadonlySet<string>,
  schema: SchemaIndex,
): BacklinkRelation[] {
  return fieldsInOrder(referrer, (id) => schema.get(id)).flatMap((field) => {
    if (isSysPrefixed(field) || !fields.has(field)) return [];
    const inverse = relationInverseOf(schema.get(field));
    const named =
      inverse === null
        ? { lead: "as ", name: refNameIn(schema, field) }
        : { lead: "", name: inverse };
    return [{ field, ...named, state: refStateIn(schema, field) }];
  });
}
