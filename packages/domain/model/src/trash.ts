/**
 * Trash (DESIGN.md → Removal): the place `sys.trash`, and what being in it
 * means. A node is in Trash when `sys.trash` is above it, which is read off
 * the outline and never stored; the child of `sys.trash` it is, or is under,
 * is its root, and the root says where it came from. This module is the one
 * owner of both readings.
 */
import { walkUp } from "./forest.ts";
import { parseDay } from "./local-date.ts";
import { SYSTEM_IDS, type KbNode, type NodeId } from "./model.ts";
import { refValuesOf, strValueOf, type NodeLike } from "./node-like.ts";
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
  const [from = null] = refValuesOf(root, SYSTEM_IDS.trashFromField);
  return { at, from, rank: strValueOf(root, SYSTEM_IDS.trashRankField) };
}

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
