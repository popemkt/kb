import type { WireNode } from "@kb/contracts";

/** Stable wire-node order: ULID id ascending (time-sortable). */
function compareWireNodeId(a: WireNode, b: WireNode): number {
  return a.id.localeCompare(b.id);
}

export function sortWireNodes(nodes: WireNode[]): WireNode[] {
  return [...nodes].toSorted(compareWireNodeId);
}

// GAP [[01MANMNZYWMKG2JMGNZK0RN989]]: a plan reads the whole graph for the few nodes it needs.
export function wireById(nodes: WireNode[]): Map<string, WireNode> {
  return new Map(nodes.map((n) => [n.id, n]));
}

export function findParentWire(nodes: WireNode[], childId: string): WireNode | null {
  return nodes.find((n) => n.children.includes(childId)) ?? null;
}
