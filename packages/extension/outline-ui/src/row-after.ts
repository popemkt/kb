import {
  browserHost,
  pageTitleInstanceKey,
  rowTextReadOnlyReason,
  schemaOf,
  WORKSPACE_ROOT_ID,
} from "@kb/ui-sdk";
import { outlineNodes, useOutlineStore } from "./outline.store";
import { outlineHostOf, outlineHostOfInstance, pageHostOf } from "./outline-hosts";
import type { InstanceRef } from "./visible-instances";

/**
 * The row the keyboard goes on to from instance `instanceKey` of node
 * `nodeId`, drawn by outline host `host`: the next row of its walk. A
 * page's title is drawn by the page head, not by the walk of its rows, and
 * stands before them, so after it comes the page's first row. Null when
 * nothing follows.
 */
export function rowAfter(instanceKey: string, nodeId: string, host: string) {
  const s = useOutlineStore.getState();
  if (instanceKey === pageTitleInstanceKey(nodeId, host))
    return s.getVisibleInstances(host)[0] ?? null;
  return s.getNextVisibleInstance(instanceKey);
}

/**
 * The page's title, before its first row: where the keyboard goes back to
 * from the row at `instanceKey`. Null for any other row, at home, which has
 * no title, and for a title that is only read, which takes no keyboard.
 */
export function titleBefore(instanceKey: string): InstanceRef | null {
  const host = outlineHostOfInstance(instanceKey);
  // A section's outline has a heading, which is no row.
  if (host !== pageHostOf(host)) return null;
  const graph = browserHost().graph.state();
  const nodeId = outlineHostOf(host)?.root ?? graph.rootNodeId;
  const [first] = useOutlineStore.getState().getVisibleInstances(host);
  if (nodeId === WORKSPACE_ROOT_ID || first?.instanceKey !== instanceKey) return null;
  const virtual = (id: string) => graph.index?.isVirtual(id) ?? false;
  const node = outlineNodes().get(nodeId);
  if (rowTextReadOnlyReason(nodeId, node, schemaOf(graph), virtual) !== null) return null;
  return { nodeId, instanceKey: pageTitleInstanceKey(nodeId, host) };
}
