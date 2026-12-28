/**
 * What a write does in Trash (DESIGN.md → Removal): what it takes there, what
 * the commit says of a node that goes there or leaves, and where a root goes
 * back to. What being in Trash means is `trash.ts`'s.
 */
import { Effect } from "effect";
import { walkUp } from "./forest.ts";
import { sameIds } from "./kept-order.ts";
import { formatDay } from "./local-date.ts";
import { currentLocalDate, SYSTEM_IDS, type KbNode, type NodeId } from "./model.ts";
import type { NodeGraph } from "./node-graph.ts";
import { planNodeMove } from "./node-write.ts";
import { positionOf } from "./order.ts";
import { present } from "./present.ts";
import type { StoredGraph } from "./store-state.ts";
import {
  placeSaidBy,
  provenanceProps,
  splitProvenance,
  trashProvenanceOf,
  trashRootOf,
} from "./trash.ts";
import type { StoreTx } from "./tx.ts";
import { TxOver } from "./tx-over.ts";

/** A node set as far as being in Trash is read from it. */
type Placed = Pick<StoredGraph, "get" | "has" | "parentOf">;

/** Whether `nodes` holds `id` outside Trash. */
const isElsewhere = (nodes: Placed, id: NodeId): boolean =>
  nodes.has(id) && id !== SYSTEM_IDS.trash && trashRootOf(nodes, id) === undefined;

/**
 * Whether `tx` moves nodes in Trash: it changes the list of `sys.trash`, or of
 * a node under it, or deletes one. No other write takes a node there or out of
 * it: of the lists it changes above one that is there after it, the topmost is
 * that of a node that was there before it, or of `sys.trash`. It is asked first,
 * so a write that changes no list costs nothing, and one elsewhere a step for
 * each list it changes and each node above them.
 */
function movesInTrash({ upserts, deletes }: StoreTx, before: Placed): boolean {
  const named = [...deletes];
  for (const { id, children } of upserts)
    if (!sameIds(before.get(id)?.children ?? [], children)) named.push(id);
  if (named.includes(SYSTEM_IDS.trash)) return true;
  if ((before.get(SYSTEM_IDS.trash)?.children.length ?? 0) === 0) return false;
  // What is above a node is the same for all under it, so no node is passed twice.
  const passed = new Set<NodeId>();
  for (const id of named)
    for (let at: NodeId | undefined = id; at !== undefined; at = before.parentOf(at)) {
      if (at === SYSTEM_IDS.trash) return true;
      if (passed.has(at)) break;
      passed.add(at);
    }
  return false;
}

/**
 * The nodes in Trash in `here` and elsewhere in `there`, the two sides of a
 * write of the nodes `written`. The first of a subtree to cross has another
 * parent in `there`, so one of `written` lists it here; what is under it on
 * both sides crosses with it.
 */
function crossed(written: Iterable<NodeId>, here: Placed, there: Placed): ReadonlySet<NodeId> {
  const under = (id: NodeId): readonly NodeId[] => here.get(id)?.children ?? [];
  const found = new Set<NodeId>();
  for (const holder of written) {
    if (holder !== SYSTEM_IDS.trash && trashRootOf(here, holder) === undefined) continue;
    for (const id of under(holder))
      if (there.parentOf(id) !== holder && isElsewhere(there, id)) found.add(id);
  }
  // A set gives what is added while it is walked, so this goes down to the leaves.
  for (const id of found)
    for (const child of under(id))
      if (there.parentOf(child) === id && there.has(child)) found.add(child);
  return found;
}

/**
 * Every node `tx`, laid over `before`, takes from the person: those it
 * deletes, and those it moves into Trash, each with everything under it.
 * What a rule about a removal is asked of, so a move into Trash is no way
 * around one.
 */
export function removedBy(tx: StoreTx, before: StoredGraph): readonly NodeId[] {
  if (!movesInTrash(tx, before)) return tx.deletes;
  const after = new TxOver(before, tx);
  return [...tx.deletes, ...crossed(after.written.keys(), after, before)];
}

/** A write as the rules about it judge it: the nodes it writes, and those it removes ({@link removedBy}). */
export interface JudgedWrite {
  readonly upserts: readonly KbNode[];
  readonly removes: readonly NodeId[];
}

/** `tx` over `before` as the rules about it judge it. */
export function judgedWrite(tx: StoreTx, before: StoredGraph): JudgedWrite {
  return { upserts: tx.upserts, removes: removedBy(tx, before) };
}

/** What the commit says of where nodes were: the fields of Trash each of them then holds, none for one that left. */
export type Provenances = ReadonlyMap<NodeId, KbNode["props"]>;

/**
 * What the commit of `tx` over `before` says of the nodes it takes over the
 * edge of Trash (DESIGN.md → Removal): one that becomes a root from outside
 * was where it was, since today, whatever day the write gave it; one new to
 * the store keeps the place it came with, since today; and one that leaves
 * says nothing. Of a node that goes deeper into Trash, or from one place there
 * to another, the commit says nothing new, so it is not among them.
 */
export const provenancesOf = Effect.fnUntraced(function* (tx: StoreTx, before: StoredGraph) {
  const says = new Map<NodeId, KbNode["props"]>();
  if (!movesInTrash(tx, before)) return says;
  const after = new TxOver(before, tx);
  for (const id of crossed([...tx.deletes, ...after.written.keys()], before, after)) {
    const node = after.get(id);
    if (node !== undefined && splitProvenance(node.props).held !== node.props) says.set(id, {});
  }
  const entered = (after.written.get(SYSTEM_IDS.trash)?.children ?? []).filter(
    (id) =>
      after.has(id) &&
      (!before.has(id) || (before.parentOf(id) !== SYSTEM_IDS.trash && isElsewhere(before, id))),
  );
  if (entered.length === 0) return says;
  const at = formatDay(yield* currentLocalDate);
  for (const id of entered) {
    const was = before.get(id);
    const place =
      was === undefined
        ? placeSaidBy(after.get(id))
        : { from: before.parentOf(id) ?? null, rank: was.order ?? null };
    says.set(id, provenanceProps({ at, ...place }));
  }
  return says;
});

/**
 * `tx` over `before` with what the commit `says` laid over it. It may write a
 * node the caller did not: one whose parent alone was written. A write of which
 * it says nothing is given back as it is.
 */
export function withProvenances(tx: StoreTx, before: StoredGraph, says: Provenances): StoreTx {
  if (says.size === 0) return tx;
  const after = new TxOver(before, tx);
  const written = new Map(after.written);
  for (const [id, was] of says) {
    const node = after.get(id);
    if (node === undefined) continue;
    written.set(id, { ...node, props: { ...splitProvenance(node.props).held, ...was } });
  }
  return { upserts: [...written.values()], deletes: tx.deletes };
}

/**
 * Put `id`, a root, back where it was: under the parent it left, wherever that
 * is now, at the rank it had there. Written into `nodes`, it returns the ids it
 * wrote; null, with nothing written, when nothing says where it was, or its
 * parent is gone or in Trash.
 */
export function planReturn(nodes: NodeGraph, id: NodeId, at: string): NodeId[] | null {
  const root = nodes.get(id);
  const said = trashProvenanceOf(root);
  if (root === undefined || said === undefined) return null;
  const { from: parent, rank } = said;
  if (parent !== null && !isElsewhere(nodes, parent)) return null;
  const { order: _inTrash, ...unranked } = root;
  if (rank === null) return planNodeMove(nodes, unranked, { parent }, at);
  const position = positionOf(nodes.slots(parent, id), { id, order: rank });
  return planNodeMove(nodes, { ...unranked, order: rank }, { parent, position }, at);
}

/** One step of a way out of Trash: the root `id` goes back where it was, or, with `to`, to the top level. What `node.restore` takes. */
export interface WayOut {
  readonly id: NodeId;
  readonly to?: null;
}

/**
 * The way out of Trash of `id`, for a place kb chose: the root it is there by,
 * and before it the root that one's old place is there by, until none is left,
 * so the outermost comes first. Each goes back where it was; one with no place
 * to go back to goes to the top level. None for a node that is not in Trash.
 */
export function wayOutOfTrash(nodes: Placed, id: NodeId): readonly WayOut[] {
  const from = (root: NodeId) => trashProvenanceOf(nodes.get(root))?.from;
  /** The root that what `root` was under is in Trash by. Two roots can each have been moved into the other. */
  const outer = (root: NodeId): NodeId | undefined => {
    const parent = from(root) ?? undefined;
    return parent === undefined ? undefined : trashRootOf(nodes, parent);
  };
  const out = new Set<NodeId>();
  return Array.from(walkUp(trashRootOf(nodes, id), outer))
    .toReversed()
    .map((root) => {
      const parent = from(root);
      const above = outer(root);
      const goesBack =
        parent === null ||
        (parent !== undefined &&
          (isElsewhere(nodes, parent) || (above !== undefined && out.has(above))));
      out.add(root);
      return goesBack ? { id: root } : { id: root, to: null };
    });
}

/**
 * Take `id` its way out of Trash ({@link wayOutOfTrash}), written into `nodes`:
 * the roots that came out, the outermost first, and the ids it wrote.
 */
export function outOfTrash(
  nodes: NodeGraph,
  id: NodeId,
  at: string,
): { restored: NodeId[]; written: NodeId[] } {
  const way = wayOutOfTrash(nodes, id);
  const written = way.flatMap(({ id: root, to }) =>
    to === undefined
      ? present(planReturn(nodes, root, at), "a root goes back where it was")
      : planNodeMove(nodes, present(nodes.get(root), "a root is a node"), { parent: to }, at),
  );
  return { restored: way.map((step) => step.id), written };
}
