/**
 * The ranks a commit settles (DESIGN.md → Sibling ranks): what `order.ts` says
 * of one sibling group, asked of every group a transaction writes in, over the
 * state it lands on.
 */
import { sameIds } from "./kept-order.ts";
import type { KbNode, NodeId } from "./model.ts";
import { compareRootOrder, repairGroup } from "./order.ts";
import type { StoredGraph } from "./store-state.ts";
import type { StoreTx } from "./tx.ts";
import { TxOver } from "./tx-over.ts";

/**
 * `tx` as it commits: its upserts, plus whatever rank repairs the sibling
 * groups it touches need, so that every group a commit writes to is well
 * ranked in the state it lands in.
 *
 * Every store adapter runs this inside its own exclusion, against the state
 * it is about to merge into. That is what makes the rank of a node created
 * without one — or two siblings appended concurrently from the same stale
 * read — the store's to settle, once, rather than each writer's guess. A
 * group is touched when the tx upserts one of its members, or the parent
 * whose children array it is. Untouched groups are left exactly as stored.
 *
 * The state is read with `tx` laid over it ({@link TxOver}), and a group
 * the state holds well ranked is settled again only when the tx moves a
 * member or a rank in it, so what settling costs is what the tx changes, not
 * the size of the groups it writes in, and never the store.
 */
export function rankTx(base: StoredGraph, tx: StoreTx): StoreTx {
  if (tx.upserts.length === 0) return tx;
  const next = new TxOver(base, tx);

  const ranks = new Map<NodeId, string>();
  for (const parent of groupsToSettle(next)) {
    const members =
      parent === null
        ? next.roots().toSorted(compareRootOrder)
        : (next.get(parent)?.children ?? []).flatMap((id) => next.get(id) ?? []);
    for (const [id, rank] of repairGroup(members)) ranks.set(id, rank);
  }
  if (ranks.size === 0) return tx;

  const upserts = tx.upserts.map((node) => {
    const rank = ranks.get(node.id);
    return rank === undefined ? node : { ...node, order: rank };
  });
  for (const [id, rank] of ranks) {
    const node = next.get(id);
    if (node !== undefined && !next.written.has(id)) upserts.push({ ...node, order: rank });
  }
  return { upserts, deletes: tx.deletes };
}

/**
 * The sibling groups the transaction touches and may leave badly ranked, by
 * parent (null: the roots). One the base holds well ranked stays so while its
 * members, their order and their ranks are what they were.
 */
function groupsToSettle(next: TxOver): Set<NodeId | null> {
  const { base, written } = next;
  const sameChildren = ({ id, children }: KbNode): boolean =>
    sameIds(base.get(id)?.children ?? [], children);
  // The roots are the one group a node joins without itself or its parent being written there.
  const rootsGrow = next.released().next().done !== true;
  const groups = new Set<NodeId | null>();
  for (const node of written.values()) {
    const was = base.get(node.id);
    const parent = next.parentOf(node.id) ?? null;
    const stays =
      was !== undefined && was.order === node.order && (base.parentOf(node.id) ?? null) === parent;
    if (!stays || (parent === null && rootsGrow) || !base.isRanked(parent)) groups.add(parent);
    if (node.children.length > 0 && !(sameChildren(node) && base.isRanked(node.id)))
      groups.add(node.id);
  }
  return groups;
}
