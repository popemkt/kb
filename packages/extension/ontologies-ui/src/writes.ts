import { closesCycle, refValuesOf } from "@kb/model";
import { ONTOLOGY_IDS as ids } from "@kb/ontologies";
import { browserHost, toast, type PageWrites } from "@kb/ui-sdk";

export function defineOntology(writes: PageWrites) {
  return writes.addMatchingNode({
    text: "New ontology",
    parent: null,
    tags: [ids.ontologyTag],
    props: [],
  });
}

/** A veto and the removal of a contradictory pin are one undo step. */
export function excludeMember(root: string, member: string) {
  const { writes, schema } = browserHost();
  const node = schema().get(root);
  const value = { t: "ref", v: member } as const;
  return writes.together(async (tx) => {
    await tx.updateProp(root, ids.ontoExcludeField, value);
    if (node && refValuesOf(node, ids.ontoMemberField).includes(member)) {
      await tx.removeProp(root, ids.ontoMemberField, value);
    }
  });
}

export async function extendOntology(root: string, parent: string) {
  const { schema, writes } = browserHost();
  const nodes = schema();
  if (closesCycle((id) => nodes.get(id), ids.ontoExtendsField, root, parent)) {
    toast("That would make an ontology extend itself");
    return;
  }
  await writes.updateProp(root, ids.ontoExtendsField, { t: "ref", v: parent });
}

export function setDefinition(root: string, field: string, text: string) {
  const { schema, writes } = browserHost();
  const old = schema().get(root)?.props[field]?.[0];
  return text
    ? writes.updateProp(root, field, { t: "str", v: text }, old)
    : writes.removeProp(root, field, old);
}
