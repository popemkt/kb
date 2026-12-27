/**
 * Trash (DESIGN.md → Removal): the place `sys.trash`, and what being in it
 * means. A node is in Trash when `sys.trash` is above it, which is read off
 * the outline and never stored; the child of `sys.trash` it is, or is under,
 * is its root, and the root says where it came from. This module is the one
 * owner of both readings, of whether a store's deletes go there, of what a
 * write takes there, of what the commit says of a node that goes there or
 * leaves, and of where a root goes back to. What a delete itself writes is
 * `removal.ts`'s.
 */
import { Effect } from "effect";
import { walkUp } from "./forest.ts";
import { sameIds } from "./kept-order.ts";
import { formatDay, parseDay } from "./local-date.ts";
import {
  currentLocalDate,
  extensionNodeId,
  SYSTEM_IDS,
  type KbNode,
  type NodeId,
} from "./model.ts";
import { firstBool } from "./node-config.ts";
import { refValuesOf, strValueOf, type NodeLike } from "./node-like.ts";
import type { NodeGraph } from "./node-graph.ts";
import { planNodeMove } from "./node-write.ts";
import { positionOf, type RankSlot } from "./order.ts";
import { own } from "./own.ts";
import { present } from "./present.ts";
import type { StoredGraph } from "./store-state.ts";
import type { StoreTx } from "./tx.ts";
import { TxOver } from "./tx-over.ts";

/**
 * The root `id` is in Trash by: the child of `sys.trash` it is, or is under.
 * Undefined for a node that is not in Trash, `sys.trash` itself among them.
 */
export function trashRootOf(nodes: Pick<StoredGraph, "parentOf">, id: NodeId): NodeId | undefined {
  let under: NodeId | undefined;
  for (const at of walkUp(id, (node) => nodes.parentOf(node))) {
    if (at === SYSTEM_IDS.trash) return under;
    under = at;
  }
  return undefined;
}

/**
 * Every node in Trash, each with its root: {@link trashRootOf} for all of
 * them at once, read down from `sys.trash`. Empty where a store has none.
 */
export function trashedIn(nodes: {
  get(id: NodeId): Pick<NodeLike, "children"> | undefined;
}): ReadonlyMap<NodeId, NodeId> {
  const rootOf = new Map<NodeId, NodeId>();
  for (const root of nodes.get(SYSTEM_IDS.trash)?.children ?? []) {
    const open = [root];
    for (let id = open.pop(); id !== undefined; id = open.pop()) {
      const node = nodes.get(id);
      // A set edited by hand can list a node twice, one that is gone, or `sys.trash` under itself.
      if (node === undefined || rootOf.has(id) || id === SYSTEM_IDS.trash) continue;
      rootOf.set(id, root);
      for (const child of node.children) open.push(child);
    }
  }
  return rootOf;
}

/**
 * What a store that does not say means by it: Trash is off, and a delete is
 * final. The one place that decides it.
 */
const TRASH_UNLESS_SAID = false;

/** Whether what is deleted goes to Trash in the store that holds `nodes`: core's setting there. */
export function isTrashOn(nodes: Pick<StoredGraph, "get">): boolean {
  const core = nodes.get(extensionNodeId("core"));
  return firstBool(SYSTEM_IDS.trashEnabledField)(core?.props ?? {}) ?? TRASH_UNLESS_SAID;
}

/** Where a root in Trash came from, and when. */
export interface TrashProvenance {
  /** The day it was put there, `YYYY-MM-DD`. */
  readonly at: string;
  /** The parent it left; null when it was at the top level. */
  readonly from: NodeId | null;
  /** The rank it held among its siblings there; null when it held none. */
  readonly rank: string | null;
}

/**
 * Where `root`, a child of `sys.trash`, came from. Undefined when that is not
 * known: it holds no day, as when a hand edit or an older kb put it there, so
 * a parent it does not name may be one nobody wrote down.
 */
export function trashProvenanceOf(
  root: Pick<NodeLike, "props"> | undefined,
): TrashProvenance | undefined {
  const at = strValueOf(root, SYSTEM_IDS.trashAtField);
  if (at === null || parseDay(at) === null) return undefined;
  return { at, ...placeSaidBy(root) };
}

/** The place `root` says it held: its parent there, and its rank under it. */
function placeSaidBy(
  root: Pick<NodeLike, "props"> | undefined,
): Pick<TrashProvenance, "from" | "rank"> {
  const [from = null] = refValuesOf(root, SYSTEM_IDS.trashFromField);
  return { from, rank: strValueOf(root, SYSTEM_IDS.trashRankField) };
}

/**
 * The places nodes in Trash hold in the group under `parent` (null: the top
 * level): each node that says it was there, with the rank it had. One that went
 * under another root holds its place still, as it may be a root again.
 */
export function placesIn(
  nodes: { get(id: NodeId): Pick<NodeLike, "children" | "props"> | undefined },
  parent: NodeId | null,
): RankSlot[] {
  return [...trashedIn(nodes).keys()].flatMap((id) => {
    const said = trashProvenanceOf(nodes.get(id));
    return said?.from === parent ? [{ id, order: said.rank ?? undefined }] : [];
  });
}

/** `node`, in Trash, saying it held `rank`: where its place is once the group it left is ranked anew. */
export const withPlaceRanked = (node: KbNode, rank: string): KbNode => ({
  ...node,
  props: { ...node.props, [SYSTEM_IDS.trashRankField]: [{ t: "str", v: rank }] },
});

/** `provenance` as the values a root holds, which {@link trashProvenanceOf} reads back. */
export const provenanceProps = ({ at, from, rank }: TrashProvenance): KbNode["props"] => ({
  [SYSTEM_IDS.trashAtField]: [{ t: "str", v: at }],
  ...(from === null ? {} : { [SYSTEM_IDS.trashFromField]: [{ t: "ref", v: from }] }),
  ...(rank === null ? {} : { [SYSTEM_IDS.trashRankField]: [{ t: "str", v: rank }] }),
});

/** The fields that say where a root was: what core writes as a node goes into Trash and clears as it leaves. */
export const TRASH_FIELDS: readonly NodeId[] = [
  SYSTEM_IDS.trashAtField,
  SYSTEM_IDS.trashFromField,
  SYSTEM_IDS.trashRankField,
];

/**
 * A node's values apart: what core says of where it `was`, which goes with its
 * place, and what it holds wherever it is.
 */
export function splitProvenance(props: KbNode["props"]): {
  readonly was: KbNode["props"];
  readonly held: KbNode["props"];
} {
  if (!TRASH_FIELDS.some((field) => own(props, field) !== undefined))
    return { was: {}, held: props };
  const of = (placed: boolean): KbNode["props"] =>
    Object.fromEntries(
      Object.entries(props).filter(([field]) => TRASH_FIELDS.includes(field) === placed),
    );
  return { was: of(true), held: of(false) };
}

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

/** What the commit says of where nodes were: the {@link TRASH_FIELDS} each of them then holds, none for one that left. */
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

/**
 * Bring `id` out of Trash, for a place kb chose: the root it is there by goes
 * back where it was ({@link planReturn}), and before it the root its parent is
 * there by, until none is left. A root with no place to go back to goes to the
 * top level. Written into `nodes`, it answers the roots it brought out, the
 * outermost first, and the ids it wrote; none for a node that is not in Trash.
 */
export function outOfTrash(
  nodes: NodeGraph,
  id: NodeId,
  at: string,
): { restored: NodeId[]; written: NodeId[] } {
  /** The root that what `root` was under is in Trash by. Two roots can each have been moved into the other. */
  const outer = (root: NodeId): NodeId | undefined => {
    const from = trashProvenanceOf(nodes.get(root))?.from ?? undefined;
    return from === undefined ? undefined : trashRootOf(nodes, from);
  };
  const restored = Array.from(walkUp(trashRootOf(nodes, id), outer)).toReversed();
  const written = restored.flatMap(
    (root) =>
      planReturn(nodes, root, at) ??
      planNodeMove(nodes, present(nodes.get(root), "a root is a node"), { parent: null }, at),
  );
  return { restored, written };
}
