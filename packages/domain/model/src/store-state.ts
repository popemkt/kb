import { keepsForest, rootsReachAll } from "./forest.ts";
import { sameIds } from "./kept-order.ts";
import { SYSTEM_IDS, type KbNode, type NodeId } from "./model.ts";
import { typeRefsOf } from "./node-like.ts";
import { compareRootOrder, isWellRanked, type Slots } from "./order.ts";
import { own } from "./own.ts";
import type { StoreTx } from "./tx.ts";
import { TxOver } from "./tx-over.ts";

/** Where each node sits: who lists it as a child, and the nodes nobody does. */
interface Places {
  readonly parentOf: Map<NodeId, NodeId>;
  readonly roots: Set<NodeId>;
  /** The roots in visible order, once asked for; dropped by a write that could move them. */
  ordered: KbNode[] | null;
  /** The sibling groups found well ranked, by parent (null: the roots); a write that could unrank one drops it. */
  readonly ranked: Set<NodeId | null>;
  /** Whether it is a forest: false when a child is listed twice or is no node, else null until it is asked. */
  forest: boolean | null;
}

/**
 * The node set a store holds, as it stands between commits: each node by id,
 * its parent, the forest roots, and whether the outline is sound (a forest,
 * each sibling group well ranked), moved by applying the transactions the
 * store commits (`apply`, deletes first and then upserts, as `applyTx` does).
 * What it knows beyond the nodes is read off them when it is first asked,
 * and kept by every write after, so a set that is only read by id costs a
 * map, and a write is checked against what it reaches, not proved again
 * from every node. Only a set a hand edit left with a child listed twice, or
 * one that is no node, has its places read again after a write.
 *
 * A store keeps one under the fingerprint of the state it holds, so a commit
 * that lands on that state settles its ranks (`rankTx`) without reading the
 * store again; a commit that finds another fingerprint reads the store and
 * starts a new one. An index keeps one as the stored half of its nodes. It is
 * never the truth: dropping it costs one read.
 *
 * Nodes are held as given, not copied: a node is a value, replaced whole by
 * an upsert, and nothing writes into one.
 */
export class StoreState {
  readonly #nodes = new Map<NodeId, KbNode>();
  /** How many nodes carry placed locks or a lock declaration: the one cheap look. */
  #locks = 0;
  #places: Places | null = null;
  /** For each type asked about by name, the ids of its nodes by their text. */
  readonly #named = new Map<NodeId, Map<string, Set<NodeId>>>();
  /** For each field asked about, the ids of the nodes that hold it. */
  readonly #holding = new Map<NodeId, Set<NodeId>>();
  #version = 0;

  static of(nodes: Iterable<KbNode>): StoreState {
    const state = new StoreState();
    for (const node of nodes) {
      state.#nodes.set(node.id, node);
      if (carriesLocks(node)) state.#locks += 1;
    }
    return state;
  }

  /** Moves with every {@link apply}, so a reader that must not outlive the state it read can tell. */
  get version(): number {
    return this.#version;
  }

  get size(): number {
    return this.#nodes.size;
  }

  /** Whether any node in the store carries a lock entry or declaration. */
  get hasLocks(): boolean {
    return this.#locks > 0;
  }

  get(id: NodeId): KbNode | undefined {
    return this.#nodes.get(id);
  }

  has(id: NodeId): boolean {
    return this.#nodes.has(id);
  }

  parentOf(id: NodeId): NodeId | undefined {
    return this.#placed().parentOf.get(id);
  }

  /**
   * Every node that lists `id` as a child: its one parent in a forest. A set
   * edited by hand can hold two, and a move out of both is what mends it.
   */
  parentsOf(id: NodeId): readonly KbNode[] {
    if (!this.isForest) return [...this.#nodes.values()].filter((n) => n.children.includes(id));
    const parent = this.#nodes.get(this.parentOf(id) ?? "");
    return parent === undefined ? [] : [parent];
  }

  /** The nodes of `typeId` whose text is `text`. */
  typedNamed(typeId: NodeId, text: string): KbNode[] {
    let named = this.#named.get(typeId);
    if (named === undefined) {
      named = new Map();
      for (const node of this.#nodes.values())
        if (typeRefsOf(node).includes(typeId)) fileUnder(named, node);
      this.#named.set(typeId, named);
    }
    return [...(named.get(text) ?? [])].flatMap((id) => this.#nodes.get(id) ?? []);
  }

  /**
   * The nodes with `field` among their props. Lazy: a reader that finds
   * nothing to ask reads nothing.
   */
  *holding(field: NodeId): IterableIterator<KbNode> {
    let holders = this.#holding.get(field);
    if (holders === undefined) {
      holders = new Set();
      for (const node of this.#nodes.values()) if (holds(node, field)) holders.add(node.id);
      this.#holding.set(field, holders);
    }
    for (const id of holders) {
      const node = this.#nodes.get(id);
      if (node !== undefined) yield node;
    }
  }

  roots(): Slots<KbNode> {
    const places = this.#placed();
    places.ordered ??= [...places.roots]
      .flatMap((id) => this.#nodes.get(id) ?? [])
      .toSorted(compareRootOrder);
    const roots = places.ordered;
    return { length: roots.length, at: (i) => roots[i] };
  }

  values(): IterableIterator<KbNode> {
    return this.#nodes.values();
  }

  /** Whether every child is a node, listed once by one parent, and none is its own ancestor. */
  get isForest(): boolean {
    const places = this.#placed();
    places.forest ??= rootsReachAll(this);
    return places.forest;
  }

  /** The sibling group under `parent` (null: the roots) in visible order. */
  group(parent: NodeId | null): Slots<KbNode> {
    return parent === null ? this.roots() : this.nodesOf(this.#nodes.get(parent)?.children ?? []);
  }

  /** Whether the group under `parent` (null: the roots) is well ranked: a commit has nothing to settle in it. */
  isRanked(parent: NodeId | null): boolean {
    const { ranked } = this.#placed();
    if (ranked.has(parent)) return true;
    if (!isWellRanked(this.group(parent))) return false;
    ranked.add(parent);
    return true;
  }

  /** The nodes `ids` name here, in that order; an id that names none is left out. */
  nodesOf(ids: Iterable<NodeId>): KbNode[] {
    return Array.from(ids).flatMap((id) => this.get(id) ?? []);
  }

  /**
   * The ids of the part of the graph `tx` can change, asked before it is
   * applied: the nodes it writes and deletes, the children they had and will
   * have, the nodes above all of those, and every root when one joins the
   * roots, leaves them or takes another rank. A node outside it is the same
   * after `tx`, at the same place; a node in it stands under the same parent
   * in the part as in the whole, and among all its siblings where one of them
   * moved. So the part ({@link nodesOf}) before and after is all `tx` did.
   */
  around(tx: StoreTx): ReadonlySet<NodeId> {
    const written = new Map(tx.upserts.map((node) => [node.id, node]));
    const deleted = new Set(tx.deletes);
    const listed = new Set(tx.upserts.flatMap((node) => node.children));
    const wrote = [...deleted, ...written.keys()];
    const part = new Set([
      ...wrote,
      ...wrote.flatMap((id) => this.get(id)?.children ?? []),
      ...listed,
    ]);
    const lostParent = (id: NodeId): boolean => {
      const parent = this.parentOf(id);
      return parent === undefined || written.has(parent) || deleted.has(parent);
    };
    const movesAtTop = (id: NodeId): boolean => {
      const was = this.get(id);
      const is = written.get(id) ?? (deleted.has(id) ? undefined : was);
      const wasRoot = was !== undefined && this.parentOf(id) === undefined;
      const isRoot = is !== undefined && !listed.has(id) && lostParent(id);
      return wasRoot !== isRoot || (isRoot && was?.order !== is.order);
    };
    const roots = [...part].some(movesAtTop) ? this.roots() : [];
    for (let at = 0; at < roots.length; at++) {
      const root = roots.at(at);
      if (root !== undefined) part.add(root.id);
    }
    // A set gives what is added while it is walked, so this climbs to the top.
    for (const id of part) {
      const above = this.parentOf(id);
      if (above !== undefined) part.add(above);
    }
    return part;
  }

  apply(tx: StoreTx): void {
    const next = new TxOver(this, tx);
    // Places hold one parent for a node, so a write moves them only while each child is a node listed once.
    if (this.#places !== null && (this.#places.forest === false || !keepsForest(next)))
      this.#places = null;
    this.#version += 1;
    for (const id of tx.deletes) this.#delete(id);
    for (const node of next.written.values()) this.#put(node);
  }

  /** Move a node from the names and fields its last version had to those it has now. */
  #refile(old: KbNode | undefined, node: KbNode | undefined): void {
    for (const [field, holders] of this.#holding) {
      if (holds(node, field)) holders.add(node.id);
      else if (holds(old, field)) holders.delete(old.id);
    }
    if (old !== undefined)
      for (const typeId of typeRefsOf(old)) takeOut(this.#named.get(typeId), old);
    if (node === undefined) return;
    for (const typeId of typeRefsOf(node)) {
      const named = this.#named.get(typeId);
      if (named !== undefined) fileUnder(named, node);
    }
  }

  #placed(): Places {
    if (this.#places !== null) return this.#places;
    const parentOf = new Map<NodeId, NodeId>();
    let listed = 0;
    for (const node of this.#nodes.values()) {
      for (const child of node.children) parentOf.set(child, node.id);
      listed += node.children.length;
    }
    const roots = new Set<NodeId>();
    for (const id of this.#nodes.keys()) if (!parentOf.has(id)) roots.add(id);
    const eachOnce = listed === parentOf.size && roots.size + listed === this.#nodes.size;
    const forest = eachOnce ? null : false;
    this.#places = { parentOf, roots, ordered: null, ranked: new Set(), forest };
    return this.#places;
  }

  #put(node: KbNode): void {
    const old = this.#nodes.get(node.id);
    if (old !== undefined && carriesLocks(old)) this.#locks -= 1;
    if (carriesLocks(node)) this.#locks += 1;
    this.#nodes.set(node.id, node);
    this.#refile(old, node);
    const places = this.#places;
    if (places === null) return;
    this.#adopt(places, node, old);
    const parent = places.parentOf.get(node.id);
    if (old === undefined || old.order !== node.order) places.ranked.delete(parent ?? null);
    if (parent !== undefined) return;
    places.roots.add(node.id);
    places.ordered = null;
  }

  /** File `node`'s children under it, and let go of those `old`, its last version, had besides. */
  #adopt(places: Places, node: KbNode, old: KbNode | undefined): void {
    const were = old?.children ?? [];
    if (sameIds(were, node.children)) return;
    places.ranked.delete(node.id);
    const kept = new Set(node.children);
    for (const child of were)
      if (!kept.has(child) && places.parentOf.get(child) === node.id) this.#unparent(places, child);
    for (const child of node.children) {
      places.parentOf.set(child, node.id);
      if (places.roots.delete(child)) places.ordered = null;
    }
  }

  #delete(id: NodeId): void {
    const old = this.#nodes.get(id);
    if (old === undefined) return;
    if (carriesLocks(old)) this.#locks -= 1;
    this.#nodes.delete(id);
    this.#refile(old, undefined);
    const places = this.#places;
    if (places === null) return;
    places.ranked.delete(id);
    if (places.roots.delete(id)) places.ordered = null;
    for (const child of old.children)
      if (places.parentOf.get(child) === id) this.#unparent(places, child);
  }

  /** `child` no longer has the parent it had: a root, if it is a node. */
  #unparent(places: Places, child: NodeId): void {
    places.parentOf.delete(child);
    if (!this.#nodes.has(child)) return;
    places.roots.add(child);
    places.ordered = null;
    places.ranked.delete(null);
  }
}

/** Whether `node` has `field` among its props. */
function holds(node: KbNode | undefined, field: NodeId): node is KbNode {
  return own(node?.props, field) !== undefined;
}

/** Whether `node` holds a placed lock entry or a lock declaration. */
export function carriesLocks(node: KbNode): boolean {
  return (
    (node.props[SYSTEM_IDS.lockField]?.length ?? 0) > 0 ||
    (node.props[SYSTEM_IDS.extensionLocksField]?.length ?? 0) > 0
  );
}

/** File `node` in `named` under its text. */
function fileUnder(named: Map<string, Set<NodeId>>, node: KbNode): void {
  const ids = named.get(node.text);
  if (ids === undefined) named.set(node.text, new Set([node.id]));
  else ids.add(node.id);
}

/** Take `node` out of `named`, where it is filed under its text. */
function takeOut(named: Map<string, Set<NodeId>> | undefined, node: KbNode): void {
  const ids = named?.get(node.text);
  ids?.delete(node.id);
  if (ids?.size === 0) named?.delete(node.text);
}

/**
 * A {@link StoreState} as its readers hold it: all it answers, and no way to
 * move it. It is the owner's own state, not a copy, so it reads what the
 * owner's last write left.
 */
export type StoredGraph = Omit<StoreState, "apply">;
