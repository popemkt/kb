/**
 * The ranks a commit settles (DESIGN.md → Sibling ranks): what `order.ts` says
 * of one sibling group, asked of every group a transaction writes in, over the
 * state it lands on.
 */
import { sameIds } from "./kept-order.ts";
import type { KbNode, NodeId } from "./model.ts";
import { compareRootOrder, rankOf, repairGroup, type RankSlot } from "./order.ts";
import { present } from "./present.ts";
import type { StoredGraph } from "./store-state.ts";
import { placesIn, withPlaceRanked } from "./trash.ts";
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
 *
 * A node in Trash says where it was by the rank it had there (DESIGN.md →
 * Removal), so where a group is ranked anew that rank is written anew with it.
 * What is in Trash is read only then.
 */
export function rankTx(base: StoredGraph, tx: StoreTx): StoreTx {
  if (tx.upserts.length === 0) return tx;
  const next = new TxOver(base, tx);

  const settled = new Map<NodeId, KbNode>();
  for (const parent of groupsToSettle(next)) {
    const members =
      parent === null
        ? next.roots().toSorted(compareRootOrder)
        : (next.get(parent)?.children ?? []).flatMap((id) => next.get(id) ?? []);
    const slots = withTaken(next, parent, members);
    const counted = new Set(slots.map(({ id }) => id));
    const kept = () =>
      placesIn(next, parent).filter((place) => rankOf(place).ranked && !counted.has(place.id));
    const ranks = repairGroup(slots, kept);
    if (ranks.size === 0) continue;
    const inGroup = new Set(members.map(({ id }) => id));
    for (const [id, order] of ranks) {
      const node = present(settled.get(id) ?? next.get(id), "a slot is a node's");
      settled.set(id, inGroup.has(id) ? { ...node, order } : withPlaceRanked(node, order));
    }
  }
  if (settled.size === 0) return tx;

  const upserts = tx.upserts.map((node) => settled.get(node.id) ?? node);
  for (const [id, node] of settled) if (!next.written.has(id)) upserts.push(node);
  return { upserts, deletes: tx.deletes };
}

/**
 * `members`, the group under `parent`, with the nodes the write takes from it
 * into Trash still among them, each after the sibling it was after. Only for a
 * group the base holds unranked, as a hand edit or an older kb left it: a node
 * of one leaves no rank that says its place, so its place is ranked with the rest.
 */
function withTaken(next: TxOver, parent: NodeId | null, members: KbNode[]): readonly RankSlot[] {
  const { base } = next;
  if (base.isRanked(parent)) return members;
  const were = base.group(parent);
  const left = new Set(placesIn(next, parent).map(({ id }) => id));
  const stays = new Set(members.map(({ id }) => id));
  const after = new Map<NodeId | null, RankSlot[]>();
  let last: NodeId | null = null;
  for (let at = 0; at < were.length; at++) {
    const sibling = were.at(at);
    if (sibling === undefined) continue;
    if (stays.has(sibling.id)) last = sibling.id;
    else if (left.has(sibling.id)) after.set(last, [...(after.get(last) ?? []), sibling]);
  }
  const takenAfter = (id: NodeId | null) => after.get(id) ?? [];
  return [...takenAfter(null), ...members.flatMap((node) => [node, ...takenAfter(node.id)])];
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
