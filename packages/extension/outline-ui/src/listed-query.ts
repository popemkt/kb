/**
 * What a list on a node's page asks, as the conditions of a query that
 * answers the same rows (DESIGN-UI.md → Outline editor, "Open as query"),
 * and the name that says it. Tags, fields and nodes are named by id.
 */
import { extractMentions, type KbNode, SYSTEM_IDS, typeRefsOf } from "@kb/model";
import type { Condition, ConditionValue } from "@kb/query";
import { nameIn, type SchemaIndex } from "@kb/ui-sdk";
import type { ReferenceReader } from "./backlinks";
import type { RelationGroup } from "./reference-groups";

export interface ListedQuery {
  readonly conditions: readonly Condition[];
  /** The query node's name ("#gap · rule is Abstraction before addition"). */
  readonly text: string;
}

const tagged = (tag: string): Condition => ({
  kind: "field-is",
  field: SYSTEM_IDS.typeField,
  values: [{ t: "ref", v: tag }],
});

/** The nodes a tag is on, or the nodes that hold a value of a field. */
export function instancesQuery(
  schema: SchemaIndex,
  id: string,
  kind: "tag" | "field",
): ListedQuery {
  const name = nameIn(schema, id);
  return kind === "tag"
    ? { conditions: [tagged(id)], text: `#${name}` }
    : { conditions: [{ kind: "field-set", field: id }], text: `${name} is set` };
}

/** The nodes of `group`, which point at `nodeId` through its field. */
export function relationQuery(
  schema: SchemaIndex,
  references: ReferenceReader,
  nodeId: string,
  group: RelationGroup,
): ListedQuery {
  const referrers = group.rows.flatMap(({ id }) => references.getNode(id) ?? []);
  // A contextual reference wears its target's tags, which it does not hold.
  const tags = group.tags.filter((tag) =>
    referrers.every((node) => typeRefsOf(node).includes(tag.id)),
  );
  const field = nameIn(schema, group.field) || group.field;
  return {
    conditions: [
      ...tags.map((tag) => tagged(tag.id)),
      ...pointingAt(references, nodeId, group.field, referrers),
    ],
    text: [...tags.map((tag) => `#${tag.name}`), `${field} is ${nameIn(schema, nodeId)}`].join(
      " · ",
    ),
  };
}

/**
 * `field` names `nodeId`, as the values of `referrers` do: by a value that
 * reads as it (a ref, a day's date), or by a `[[id]]` token in a text value.
 */
function pointingAt(
  references: ReferenceReader,
  nodeId: string,
  field: string,
  referrers: readonly KbNode[],
): Condition[] {
  const values = new Map<string, ConditionValue>();
  let inText = false;
  for (const node of referrers)
    for (const value of node.props[field] ?? []) {
      const alone = { ...node, props: { [field]: [value] } };
      if (!references.referenceFields(alone, nodeId).has(field)) continue;
      if (value.t === "str" && extractMentions(value.v).includes(nodeId)) inText = true;
      else
        values.set(`${value.t}:${value.v}`, value.t === "date" ? { t: "str", v: value.v } : value);
    }
  const ways: Condition[] = [];
  if (values.size > 0) ways.push({ kind: "field-is", field, values: [...values.values()] });
  // A token is `[[id]]` or `[[id|label]]`.
  if (inText)
    for (const text of [`[[${nodeId}]]`, `[[${nodeId}|`])
      ways.push({ kind: "field-contains", field, text, exactCase: true });
  return ways.length > 1 ? [{ kind: "any-of", branches: ways.map((way) => [way]) }] : ways;
}
