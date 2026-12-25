import { outlineInstanceKey, WORKSPACE_ROOT_ID } from "@kb/ui-sdk";
import { NodeBlock, outlineNodes, useSelectionKeymap } from "@kb/outline-ui";
import { useGraphStore } from "@/stores/graph.store";

/** The forest's rows, each drawn with the rows under it, as a page draws them, and its selection's keys. */
export function ForestOutline() {
  useGraphStore((state) => state.wireNodes);
  useSelectionKeymap();
  const nodes = outlineNodes();
  const rows = (nodes.get(WORKSPACE_ROOT_ID)?.children ?? []).filter(
    (id) => !id.startsWith("sys.") && !id.startsWith("lens."),
  );
  return rows.map((id) => {
    const key = outlineInstanceKey(id, nodes);
    return <NodeBlock key={key} nodeId={id} instanceKey={key} depth={0} />;
  });
}
