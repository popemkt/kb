import {
  cardinalityOf,
  conformsToType,
  fieldTypeOf,
  kindsOf,
  own,
  refValuesOf,
  SYSTEM_IDS,
  templateFieldsOf,
  trashRootOf,
  walkUp,
  withValue,
  type KbNode,
  type NodeGraph,
  type NodeId,
  type OnTagged,
  type PropValue,
} from "@kb/model";
import { templatePlan } from "./template.ts";
import { TAG_IDS } from "./ids.ts";

/**
 * The tags a node added under `parent` also gets: each child tag its kinds
 * name (`sys.f.tag.childTag`), nearest kind first, each once. A tag in Trash
 * gives none, and is given to none: nothing there acts (DESIGN.md → Removal).
 */
function childTagsOf(nodes: NodeGraph, parent: Pick<KbNode, "props"> | undefined): NodeId[] {
  const nodeOf = (id: NodeId) => nodes.get(id);
  const acts = (tag: NodeId) => trashRootOf(nodes, tag) === undefined;
  const given = kindsOf(parent, nodeOf)
    .filter(acts)
    .flatMap((kind) => refValuesOf(nodeOf(kind), TAG_IDS.tagChildTagField));
  return [...new Set(given)].filter(acts);
}

/** The values of `source` on the nearest of `from` and its ancestors that holds ones `type` accepts. */
function nearestValues(
  nodes: NodeGraph,
  from: NodeId | undefined,
  source: NodeId,
  accepts: (value: PropValue) => boolean,
): PropValue[] {
  for (const at of walkUp(from, (id) => nodes.parentOf(id))) {
    const held = (own(nodes.get(at)?.props, source) ?? []).filter(accepts);
    if (held.length > 0) return held;
  }
  return [];
}

/**
 * `props` with each field the `gained` tags template filled from the
 * node's ancestors, where the node holds none of it and the field names a
 * field to fill from (`sys.f.fillFrom`): the values of the nearest
 * ancestor, from `parent` up, holding values of that field the field can
 * hold, the first only for a one-valued field. A field in Trash fills
 * nothing. `props` is left as it was; the same object comes back when
 * nothing fills.
 */
function fillOnTagging(
  nodes: NodeGraph,
  props: Readonly<Record<NodeId, PropValue[]>>,
  parent: NodeId | undefined,
  gained: readonly NodeId[],
): Record<NodeId, PropValue[]> {
  const nodeOf = (id: NodeId) => nodes.get(id);
  const filled: [NodeId, PropValue[]][] = [];
  for (const field of templateFieldsOf(gained, nodeOf)) {
    if ((own(props, field)?.length ?? 0) > 0) continue;
    const fieldNode = nodes.get(field);
    const source = refValuesOf(fieldNode, TAG_IDS.fillFromField)[0];
    if (source === undefined || trashRootOf(nodes, field) !== undefined) continue;
    const type = fieldTypeOf(fieldNode?.props, nodeOf);
    const values = nearestValues(
      nodes,
      parent,
      source,
      // An empty string is a field cleared, not a value to copy.
      (value) => !(value.t === "str" && value.v === "") && conformsToType(type, value),
    );
    if (values.length === 0) continue;
    const single = cardinalityOf(fieldNode?.props, nodeOf) === "one";
    filled.push([field, single ? values.slice(0, 1) : values.reduce<PropValue[]>(withValue, [])]);
  }
  return filled.length === 0 ? props : { ...props, ...Object.fromEntries(filled) };
}

export const onTagged: OnTagged = ({ nodes, node, parent, gained, source, before, ownFields }) => {
  const inherited =
    source === "update" || parent === undefined ? [] : childTagsOf(nodes, nodes.get(parent));
  let props = node.props;
  if (inherited.length) {
    const key = SYSTEM_IDS.typeField;
    const values = inherited.reduce(
      (held, id) => withValue(held, { t: "ref", v: id }),
      props[key] ?? [],
    );
    props = { ...props, [key]: values };
  }
  props = fillOnTagging(nodes, props, parent, [...new Set([...gained, ...inherited])]);
  const filled = { ...node, props };
  return source === "import"
    ? { node: filled }
    : templatePlan(nodes, filled, parent, { before, ownFields }, node.updatedAt);
};
