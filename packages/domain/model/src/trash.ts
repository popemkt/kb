/**
 * Trash (DESIGN.md → Removal): the place `sys.trash`, and what being in it
 * means. A node is in Trash when `sys.trash` is above it, which is read off
 * the outline and never stored; the child of `sys.trash` it is, or is under,
 * is its root, and the root says where it came from. This module is the one
 * owner of both readings, and of whether a store's deletes go there. What a
 * write does there, and how a root goes back, is `trash-write.ts`'s, which
 * stands on how a node is moved; what a delete writes is `removal.ts`'s.
 */
import { walkUp } from "./forest.ts";
import { parseDay } from "./local-date.ts";
import { extensionNodeId, SYSTEM_IDS, type KbNode, type NodeId } from "./model.ts";
import { firstBool } from "./node-config.ts";
import { refValuesOf, strValueOf, type NodeLike } from "./node-like.ts";
import type { RankSlot } from "./order.ts";
import { own } from "./own.ts";
import type { StoredGraph } from "./store-state.ts";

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
 * Whether a write to `written` can move what is in Trash, which was
 * `trashed`: a node goes in or comes out by a write to one that is there, or
 * by being made, since a parent there may list it before it is.
 */
export function movesTrash(
  trashed: ReadonlyMap<NodeId, NodeId>,
  { written, made }: { readonly written: Iterable<NodeId>; readonly made: boolean },
): boolean {
  if (made) return true;
  for (const id of written) if (id === SYSTEM_IDS.trash || trashed.has(id)) return true;
  return false;
}

/**
 * Those of `named`, the nodes that carry one name, that the name means: the
 * ones not in Trash, or all of them when every one is there. So a name a
 * person types is a live node's first, and still finds one in Trash.
 */
export function meantBy<N extends { readonly id: NodeId }>(
  nodes: Pick<StoredGraph, "parentOf">,
  named: readonly N[],
): readonly N[] {
  if (named.length < 2) return named;
  const live = named.filter(({ id }) => trashRootOf(nodes, id) === undefined);
  return live.length === 0 ? named : live;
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

/** A store's empty `sys.trash` node, stamped `at`. */
export function emptyTrashNode(at: string): KbNode {
  return {
    id: SYSTEM_IDS.trash,
    text: "Trash",
    props: {},
    children: [],
    createdAt: at,
    updatedAt: at,
  };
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

/** Where a node in Trash stands: the root it is there by, and what that one says of where it came from. */
export interface InTrash {
  readonly root: NodeId;
  /** The day the root was put there; null when it does not say. */
  readonly at: string | null;
  /** The parent the root left; null when it was at the top level, or says no day. */
  readonly from: NodeId | null;
}

/** How `id` is in Trash, as every answer about such a node says it; undefined when it is not there. */
export function inTrashOf(
  nodes: Pick<StoredGraph, "get" | "parentOf">,
  id: NodeId,
): InTrash | undefined {
  const root = trashRootOf(nodes, id);
  if (root === undefined) return undefined;
  const { at = null, from = null } = trashProvenanceOf(nodes.get(root)) ?? {};
  return { root, at, from };
}

/** The place `root` says it held: its parent there, and its rank under it. */
export function placeSaidBy(
  root: Pick<NodeLike, "props"> | undefined,
): Pick<TrashProvenance, "from" | "rank"> {
  const [from = null] = refValuesOf(root, SYSTEM_IDS.trashFromField);
  return { from, rank: strValueOf(root, SYSTEM_IDS.trashRankField) };
}

/**
 * The root in Trash that has to come out before `root`, another, can go back
 * where it was: the one its place there is in Trash by. Undefined where there
 * is none in its way.
 */
export function comesOutBefore(
  root: Pick<NodeLike, "id" | "props"> | undefined,
  rootOf: (id: NodeId) => NodeId | undefined,
): NodeId | undefined {
  const from = trashProvenanceOf(root)?.from ?? null;
  const outer = from === null ? undefined : rootOf(from);
  return outer === root?.id ? undefined : outer;
}

/**
 * What comes out of Trash for `root`, one there by itself, to go back where it
 * was: every root in its way ({@link comesOutBefore}), the outermost first,
 * and `root` last. Two roots can each have been moved into the other, so the
 * first may have no place to go back to.
 */
export const comesOutWith = (
  root: NodeId | undefined,
  nodeOf: (id: NodeId) => Pick<NodeLike, "id" | "props"> | undefined,
  rootOf: (id: NodeId) => NodeId | undefined,
): NodeId[] => [...walkUp(root, (at) => comesOutBefore(nodeOf(at), rootOf))].toReversed();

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
