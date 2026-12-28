import type { WireNode } from "@kb/contracts";
import { present, SYSTEM_IDS } from "@kb/model";
import { useGraphStore } from "@/stores/graph.store";
import { trashNodes } from "./trash-nodes";

/** `nodes` in a store that keeps what is deleted in Trash (`on`), or deletes it. */
export function withTrash(nodes: readonly WireNode[], on: boolean): WireNode[] {
  const shipped = trashNodes(on);
  const ids = new Set(shipped.map(({ id }) => id));
  return [...shipped, ...nodes.filter(({ id }) => !ids.has(id))];
}

/** What is in Trash by itself, in its order there. */
export const inTrash = (): readonly string[] =>
  present(
    useGraphStore.getState().wireNodes.find(({ id }) => id === SYSTEM_IDS.trash),
    "Trash",
  ).children;
