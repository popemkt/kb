import type { KbNode, NodeId } from "./model.ts";
import type { StoredGraph } from "./store-state.ts";

/** Read the final nodes without copying the rest of the graph. */
export function nodesAfter(
  before: (id: NodeId) => KbNode | undefined,
  tx: { readonly upserts: readonly KbNode[]; readonly deletes: readonly NodeId[] },
) {
  const deleted = new Set(tx.deletes);
  const written = new Map(tx.upserts.map((node) => [node.id, node]));
  const get = (id: NodeId) => written.get(id) ?? (deleted.has(id) ? undefined : before(id));
  return { written, deleted, get };
}

/**
 * A state with a transaction laid over it, read in place: what `applyTx`
 * would leave (deletes first, then upserts, a node written twice as it is
 * written last) without a copy of the nodes the transaction does not reach.
 * What a commit asks of the state it is about to make, whether it stays a
 * forest, which groups need ranks and what its values may be, is asked here,
 * so it costs the transaction and what it reaches.
 */
export class TxOver {
  readonly base: StoredGraph;
  readonly get: (id: NodeId) => KbNode | undefined;
  /** The nodes the transaction writes, as it leaves them. */
  readonly written: ReadonlyMap<NodeId, KbNode>;
  readonly #deleted: ReadonlySet<NodeId>;
  /** The nodes the transaction puts back, as a store held them. */
  readonly #putBack: ReadonlyMap<NodeId, KbNode>;
  /** Each child a written node lists, by the last to list it. */
  readonly #placed = new Map<NodeId, NodeId>();
  /** Whether the written nodes list one child more than once, between them. */
  readonly listsTwice: boolean;

  constructor(
    base: StoredGraph,
    tx: { readonly upserts: readonly KbNode[]; readonly deletes: readonly NodeId[] },
    putBack: readonly KbNode[] = [],
  ) {
    this.base = base;
    this.#putBack = new Map(putBack.map((node) => [node.id, node]));
    const { written, deleted, get } = nodesAfter((id) => base.get(id), tx);
    this.written = written;
    this.#deleted = deleted;
    this.get = get;
    let listed = 0;
    for (const { id, children } of this.written.values()) {
      for (const child of children) this.#placed.set(child, id);
      listed += children.length;
    }
    this.listsTwice = listed > this.#placed.size;
  }

  /** The node as a store last held it: before the transaction, or before the delete it takes back. */
  heldOf(id: NodeId): KbNode | undefined {
    return this.#putBack.get(id) ?? this.base.get(id);
  }

  has(id: NodeId): boolean {
    return this.written.has(id) || (!this.#deleted.has(id) && this.base.has(id));
  }

  /** The parent `id` still has from the base: one the transaction neither rewrites nor removes. */
  keptParentOf(id: NodeId): NodeId | undefined {
    const parent = this.base.parentOf(id);
    return parent === undefined || this.written.has(parent) || this.#deleted.has(parent)
      ? undefined
      : parent;
  }

  parentOf(id: NodeId): NodeId | undefined {
    return this.#placed.get(id) ?? this.keptParentOf(id);
  }

  /** The nodes no other lists, in no promised order. */
  roots(): KbNode[] {
    const candidates = new Set<NodeId>([...this.written.keys(), ...this.released()]);
    const stored = this.base.roots();
    for (let i = 0; i < stored.length; i++) {
      const root = stored.at(i);
      if (root !== undefined) candidates.add(root.id);
    }
    return [...candidates].flatMap((id) =>
      this.parentOf(id) === undefined ? (this.get(id) ?? []) : [],
    );
  }

  /** The nodes the transaction makes roots without writing them: their parent lets go of them, or is gone. */
  *released(): IterableIterator<NodeId> {
    for (const id of [...this.written.keys(), ...this.#deleted])
      for (const child of this.base.get(id)?.children ?? [])
        if (!this.written.has(child) && this.has(child) && this.parentOf(child) === undefined)
          yield child;
  }

  /** Every node, in the order `applyTx` leaves them. */
  *values(): IterableIterator<KbNode> {
    for (const node of this.base.values())
      if (!this.#deleted.has(node.id)) yield this.written.get(node.id) ?? node;
    for (const node of this.written.values())
      if (this.#deleted.has(node.id) || !this.base.has(node.id)) yield node;
  }

  /**
   * What was under the nodes the transaction deletes, and it neither deletes
   * with them nor writes, whether or not it stands. One it writes stands by the
   * write: a node taken to the top level says no new parent anywhere else.
   */
  *underDeleted(): IterableIterator<NodeId> {
    const seen = new Set(this.#deleted);
    const above = [...this.#deleted];
    for (let id = above.pop(); id !== undefined; id = above.pop()) {
      for (const child of this.base.get(id)?.children ?? []) {
        if (seen.has(child)) continue;
        seen.add(child);
        above.push(child);
        if (!this.written.has(child)) yield child;
      }
    }
  }

  /** Whether a node the transaction removes is still listed by one it leaves alone. */
  get leavesListed(): boolean {
    for (const id of this.#deleted)
      if (!this.written.has(id) && this.keptParentOf(id) !== undefined) return true;
    return false;
  }
}
