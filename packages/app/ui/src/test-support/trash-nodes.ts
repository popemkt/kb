/**
 * Trash as kb ships it, for a test's graph that holds none: the node, its
 * setting and the fields a row there is written with.
 */
import { bundledSeed } from "@kb/bundled";
import { extensionNodeId, type KbNode, SYSTEM_IDS, TRASH_FIELDS } from "@kb/model";

const { trash, trashEnabledField } = SYSTEM_IDS;
const CORE = extensionNodeId("core");
const SHIPPED = new Set<string>([trash, trashEnabledField, ...TRASH_FIELDS, CORE]);

/** It in a store whose deletes go to Trash, or are final. */
export function trashNodes(isOn: boolean): KbNode[] {
  return bundledSeed("2026-01-01T00:00:00.000Z")
    .filter(({ id }) => SHIPPED.has(id))
    .map((node) =>
      node.id === CORE
        ? {
            ...node,
            children: [],
            props: { ...node.props, [trashEnabledField]: [{ t: "bool", v: isOn }] },
          }
        : node,
    );
}
