import type { WireNode } from "@kb/contracts";
import { bundledSeed } from "@kb/bundled";
import { extensionNodeId, present, type PropValue, SYSTEM_IDS, TRASH_FIELDS } from "@kb/model";
import { useGraphStore } from "@/stores/graph.store";

const AT = "2026-01-01T00:00:00.000Z";
const TRASH: ReadonlySet<string> = new Set([
  SYSTEM_IDS.trash,
  extensionNodeId("core"),
  ...TRASH_FIELDS,
]);

/** `nodes` in a store that keeps what is deleted in Trash (`on`), or deletes it. */
export function withTrash(nodes: readonly WireNode[], on: boolean): WireNode[] {
  const setting: PropValue[] = [{ t: "bool", v: on }];
  const core = (node: WireNode): WireNode => ({
    ...node,
    children: [],
    props: { ...node.props, [SYSTEM_IDS.trashEnabledField]: setting },
  });
  const shipped = bundledSeed(AT).flatMap((node): WireNode[] => {
    if (!TRASH.has(node.id)) return [];
    return [node.id === extensionNodeId("core") ? core(node) : node];
  });
  return [...shipped, ...nodes.filter(({ id }) => !TRASH.has(id))];
}

/** What is in Trash by itself, in its order there. */
export const inTrash = (): readonly string[] =>
  present(
    useGraphStore.getState().wireNodes.find(({ id }) => id === SYSTEM_IDS.trash),
    "Trash",
  ).children;
