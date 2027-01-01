import {
  isUnder,
  kindsOf,
  own,
  refValuesOf,
  SYSTEM_IDS,
  trashRootOf,
  walkUp,
  withValue,
  type KbNode,
  type NodeGraph,
  type NodeId,
  type OnTagged,
} from "@kb/model";
import { fillFields, templatePlan } from "./template.ts";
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

export const onTagged: OnTagged = ({ nodes, node, parent, gained, source, before, ownFields }) => {
  if (isUnder(nodes, parent ?? node.id, TAG_IDS.templates)) return { node };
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
  const tags = [...new Set([...gained, ...inherited])];
  props = fillFields(nodes, props, tags, (field) => {
    const from = refValuesOf(nodes.get(field), TAG_IDS.fillFromField)[0];
    if (from === undefined) return undefined;
    return (accepts) => {
      for (const at of walkUp(parent, (id) => nodes.parentOf(id))) {
        const held = own(nodes.get(at)?.props, from)?.filter(accepts);
        if (held && held.length) return held;
      }
      return [];
    };
  });
  const filled = { ...node, props };
  return source === "import"
    ? { node: filled }
    : templatePlan(nodes, filled, { before, gained: tags, ownFields }, node.updatedAt);
};
