import {
  diffTx,
  isWeakField,
  movesTrash,
  StoreState,
  SYSTEM_IDS,
  tagAncestors,
  trashedIn,
  typeRefsOf,
  type FieldType,
  type KbNode,
  type NodeId,
  type StoredGraph,
  type StoreTx,
} from "@kb/model";
import {
  derivedTargets,
  fieldTypesIn,
  keyHolders,
  keysOf,
  nodeRefs,
  referenceFields,
  refersTo,
  type DerivedRef,
  type FieldTypes,
  type GraphReads,
  type KeyRef,
} from "./derived.ts";
import type { NodeIndex } from "./index.ts";
import { Pointers } from "./pointers.ts";
import { ReadMemo } from "./read-memo.ts";
import { TextSearch, type TextCandidates } from "./text-search.ts";

/** A key as one string, for the maps keyed by key. */
function keyName(key: KeyRef): string {
  return JSON.stringify([key.field, key.value]);
}

/**
 * What one transaction changed in the table, for a query engine kept over
 * it: the ids that appeared and vanished, and every node the carriers read
 * otherwise now ({@link GraphReads}): the upserts, and each node holding a
 * field whose type changed, since a carrier reads a value with its field's
 * type (`FieldTypes`). A type changes when anything its reading looked up
 * does: the field's choice of option, or the option node it chooses
 * appearing, vanishing or naming another type. And each node of a tag whose
 * chain changed (`GraphReads.ancestors`), since a node is each tag on its
 * tags' chains: a tag on it changed what it extends, appeared or vanished.
 * And each node that asked who holds a key (`GraphReads.holders`) whose
 * holders changed: a node took the key, gave it up, or was deleted. A node
 * whose facts name an id that appeared or vanished is not listed: the engine
 * knows which ids it looked up.
 */
export interface NodeChange {
  readonly created: readonly NodeId[];
  readonly removed: readonly NodeId[];
  readonly restated: readonly KbNode[];
  /** The nodes it upserted, as they now stand. */
  readonly now: readonly KbNode[];
}

/**
 * The node set an index answers over, and its point reads: the stored nodes
 * plus the virtual ones, what each points at, and text search. It is the
 * {@link NodeIndex} half of every index, with no query engine: a
 * `GraphIndex` runs datalog over one, and a host whose
 * engine runs elsewhere reads its node set from one here.
 */
export class NodeTable implements NodeIndex {
  #generation = 0;
  #stored = new StoreState();
  /** The stored nodes as a list, once asked for; dropped by any write to them. */
  #storedList: KbNode[] | null = null;
  /** The nodes that are not the store's, by id: none has the id of a stored one. */
  readonly #virtual = new Map<NodeId, KbNode>();
  readonly #text: TextSearch;
  /** What is in Trash, once asked for; dropped by a change that can move it. */
  #trashed: ReadonlyMap<NodeId, NodeId> | null = null;
  #derived: readonly DerivedRef[];

  constructor(
    nodes: ReadonlyArray<KbNode>,
    derived: readonly DerivedRef[],
    textCandidates?: TextCandidates,
  ) {
    this.#derived = derived;
    this.#text = new TextSearch(
      () => this.allNodes(),
      (id) => this.getNode(id),
      (id) => this.trashed.has(id),
      textCandidates,
    );
    this.rebuild(nodes);
  }

  get generation(): number {
    return this.#generation;
  }

  /**
   * Each field's declared type, as read (`fieldTypesIn`), with every id
   * the reading looked up: the field itself and the type option it
   * chooses, which may be a person's own node naming a built-in type.
   */
  #types = new ReadMemo<FieldType>(
    (field, nodeOf) => fieldTypesIn(nodeOf)(field),
    (id) => this.getNode(id),
  );

  /**
   * Each field's declared type in the table as it stands, read as every
   * surface reads it (`fieldTypeOf`): what carriers are handed. Remembered
   * with what it read, so a change to any of it, however many hops from
   * the field, reads it again (`change`).
   */
  readonly fieldTypes: FieldTypes = (field) => this.#types.get(field);

  /**
   * Each tag's chain (`tagAncestors`), with every tag the walk looked up:
   * a change to any tag's `extends` on it reads it again, and the nodes of
   * the tag, and of a tag that extends it, are restated (`change`).
   */
  #chains = new ReadMemo<readonly NodeId[]>(
    (tag, nodeOf) => tagAncestors(tag, nodeOf),
    (id) => this.getNode(id),
    (a, b) => a.length === b.length && a.every((id, i) => id === b[i]),
  );

  /** Whether each field keeps what its values name (`isWeakField`): read by {@link referrersOf} alone. */
  #weak = new ReadMemo<boolean>(
    (field, nodeOf) => isWeakField(nodeOf(field)),
    (id) => this.getNode(id),
  );

  /** Each node and what it refers to (`refersTo`), once someone asks who refers to a node. */
  #refers: Pointers | null = null;

  /** Who holds each value of each key field asked about: field → value → holders. */
  #holders = new Map<NodeId, Map<string, Set<NodeId>>>();
  /** Each node whose carriers asked who holds a key, and the keys, each as one string (`keyName`). */
  #keyReads = new Pointers();

  /**
   * What carriers read of the table beyond the node (`GraphReads`), on
   * behalf of `reader`: each key it asks about is remembered against it,
   * so a change of that key's holders reads it again (`change`). A node
   * only planned, or a question with no node behind it, is asked with no
   * reader and leaves nothing behind.
   */
  readsOf(reader: NodeId | null): GraphReads {
    return {
      fieldType: this.fieldTypes,
      ancestors: (tag) => this.#chains.get(tag),
      holders: (key) => {
        if (reader !== null) this.#keyReads.add(reader, keyName(key));
        return [...(this.#holdersOf(key.field).get(key.value) ?? [])];
      },
    };
  }

  /** Read references by another definition: the nodes stand, and what was read of them by the last one goes. */
  setDerived(derived: readonly DerivedRef[]): void {
    this.#derived = derived;
    this.#keyReads = new Pointers();
    this.#refers = null;
    this.#generation += 1;
  }

  rebuild(nodes: ReadonlyArray<KbNode>): void {
    this.#stored = StoreState.of(nodes);
    this.#storedList = null;
    this.#trashed = null;
    for (const id of this.#virtual.keys()) if (this.#stored.has(id)) this.#virtual.delete(id);
    this.#types.clear();
    this.#chains.clear();
    this.#weak.clear();
    this.#holders = new Map();
    this.#keyReads = new Pointers();
    this.#refers = null;
    this.#text.invalidate();
    this.#generation += 1;
  }

  applyTx(tx: StoreTx): void {
    this.change(tx);
  }

  /**
   * Apply `tx` to the stored set and say what it changed
   * ({@link NodeChange}); null, and no new generation, when it changes
   * nothing. A virtual node it stores or deletes is no longer virtual:
   * nothing brings it back.
   */
  change(tx: StoreTx): NodeChange | null {
    return this.#change(tx, () => {
      for (const id of tx.deletes) this.#virtual.delete(id);
      for (const node of tx.upserts) this.#virtual.delete(node.id);
      this.#stored.apply(tx);
      this.#storedList = null;
    });
  }

  withVirtual(nodes: ReadonlyArray<KbNode>): void {
    this.changeVirtual(nodes);
  }

  /**
   * Replace the virtual set with `nodes` and say what that changed, as
   * {@link change} does: the set's delta is one transaction over the
   * virtual nodes, so a query engine kept over the table follows it the way
   * it follows a stored one. A stored node keeps its id against a virtual
   * one, so a node of `nodes` under a stored id changes nothing.
   */
  changeVirtual(nodes: ReadonlyArray<KbNode>): NodeChange | null {
    const next = nodes.filter((n) => !this.#stored.has(n.id));
    const tx = diffTx([...this.#virtual.values()], next);
    return this.#change(tx, () => {
      for (const id of tx.deletes) this.#virtual.delete(id);
      for (const node of tx.upserts) this.#virtual.set(node.id, node);
    });
  }

  /** Move the nodes by `tx` (`apply`), and restate whatever the change reaches. */
  #change(tx: StoreTx, apply: () => void): NodeChange | null {
    // By id: a node written twice is what it is written last.
    const written = new Map(tx.upserts.map((n) => [n.id, n]));
    const created = [...written.keys()].filter((id) => this.getNode(id) === undefined);
    const removed = tx.deletes.filter((id) => !written.has(id) && this.getNode(id) !== undefined);
    if (written.size === 0 && removed.length === 0) return null;
    const touched = [...new Set([...written.keys(), ...tx.deletes])];
    const typed = this.#types.forget(touched);
    const chained = this.#chains.forget(touched);
    const weakened = this.#weak.forget(touched);
    const keysWere = new Map(touched.map((id) => [id, this.#keysHeld(this.getNode(id))]));

    const trashed = this.#trashed;
    if (trashed !== null && movesTrash(trashed, { written: touched, made: created.length > 0 }))
      this.#trashed = null;
    apply();
    this.#text.change(touched);
    const rekeyed = this.#moveKeys(keysWere);

    const restated = new Map<NodeId, KbNode>(written);
    for (const field of this.#types.changed(typed))
      for (const node of this.#having(field)) restated.set(node.id, node);
    for (const tag of this.#chains.changed(chained))
      for (const node of this.#having(SYSTEM_IDS.typeField))
        if (typeRefsOf(node).includes(tag)) restated.set(node.id, node);
    for (const reader of rekeyed) {
      const node = this.getNode(reader);
      if (node !== undefined) restated.set(reader, node);
    }
    // What they asked before, they ask again when they are read again.
    for (const id of [...removed, ...restated.keys()]) this.#keyReads.drop(id);
    if (this.#refers !== null) {
      for (const id of removed) this.#refers.drop(id);
      for (const node of restated.values()) this.#readRefers(this.#refers, node);
      for (const field of this.#weak.changed(weakened))
        for (const node of this.#having(field)) this.#readRefers(this.#refers, node);
    }
    this.#generation += 1;
    return { created, removed, restated: [...restated.values()], now: [...written.values()] };
  }

  /** The nodes with `field` among their props, and every virtual one, of which there are few. */
  *#having(field: NodeId): IterableIterator<KbNode> {
    yield* this.#stored.holding(field);
    yield* this.#virtual.values();
  }

  referencesOf(node: KbNode): ReadonlySet<NodeId> {
    return nodeRefs(node, this.#derived, this.readsOf(null));
  }

  related(id: NodeId, attr: DerivedRef["attr"]): readonly NodeId[] {
    const node = this.getNode(id);
    const entry = this.#derived.find((each) => each.attr === attr);
    if (node === undefined || entry === undefined) return [];
    const targets = new Set(
      derivedTargets(node, entry, this.readsOf(null)).map((carried) => carried.id),
    );
    return [...targets].filter((target) => this.getNode(target) !== undefined);
  }

  referenceFields(node: KbNode, target: NodeId): ReadonlySet<NodeId> {
    return referenceFields(node, target, this.#derived, this.readsOf(null));
  }

  referrersOf(id: NodeId): readonly NodeId[] {
    if (this.#refers === null) {
      this.#refers = new Pointers();
      for (const node of this.allNodes()) this.#readRefers(this.#refers, node);
    }
    return [...this.#refers.at(id)].toSorted();
  }

  refersTo(node: KbNode): ReadonlySet<NodeId> {
    return this.#refersTo(node, null);
  }

  /** Read what `node` refers to, in place of what it did. */
  #readRefers(refers: Pointers, node: KbNode): void {
    refers.drop(node.id);
    for (const ref of this.#refersTo(node, node.id)) refers.add(node.id, ref);
  }

  /** What `node` refers to, the graph it reads for that noted as read by `reader`, if anyone keeps it. */
  #refersTo(node: KbNode, reader: NodeId | null): ReadonlySet<NodeId> {
    return refersTo(node, this.#derived, this.readsOf(reader), (id) => this.#weak.get(id));
  }

  get stored(): StoredGraph {
    return this.#stored;
  }

  getNode(id: NodeId): KbNode | undefined {
    return this.#stored.get(id) ?? this.#virtual.get(id);
  }

  *allNodes(): IterableIterator<KbNode> {
    yield* this.#stored.values();
    yield* this.#virtual.values();
  }

  get trashed(): ReadonlyMap<NodeId, NodeId> {
    this.#trashed ??= trashedIn({ get: (id) => this.getNode(id) });
    return this.#trashed;
  }

  isVirtual(id: NodeId): boolean {
    return this.#virtual.has(id);
  }

  /** The virtual nodes still standing: those no stored node has since taken the id of. */
  virtualNodes(): readonly KbNode[] {
    return [...this.#virtual.values()];
  }

  storedNodes(): KbNode[] {
    this.#storedList ??= [...this.#stored.values()];
    return this.#storedList;
  }

  search(text: string, limit?: number): Array<KbNode> {
    return this.#text.search(text, limit);
  }

  /** Who holds each value of `field`, indexed the first time a carrier asks. */
  #holdersOf(field: NodeId): Map<string, Set<NodeId>> {
    let values = this.#holders.get(field);
    if (values === undefined) {
      const held = keyHolders(this.#having(field), field);
      values = new Map([...held].map(([value, ids]) => [value, new Set(ids)]));
      this.#holders.set(field, values);
    }
    return values;
  }

  /** The keys `node` holds in the key fields indexed so far, by `keyName`. */
  #keysHeld(node: KbNode | undefined): Map<string, KeyRef> {
    const held = new Map<string, KeyRef>();
    for (const field of this.#holders.keys())
      for (const value of keysOf(node, field))
        held.set(keyName({ field, value }), { field, value });
    return held;
  }

  /**
   * Bring the key index up to the nodes as they now stand, given the keys
   * each touched node held before (`was`), and say who asked about a key
   * whose holders changed.
   */
  #moveKeys(was: ReadonlyMap<NodeId, ReadonlyMap<string, KeyRef>>): Set<NodeId> {
    const readers = new Set<NodeId>();
    for (const [id, before] of was) {
      const after = this.#keysHeld(this.getNode(id));
      for (const [name, key] of before) {
        if (after.has(name)) continue;
        this.#holders.get(key.field)?.get(key.value)?.delete(id);
        for (const reader of this.#keyReads.at(name)) readers.add(reader);
      }
      for (const [name, key] of after) {
        if (before.has(name)) continue;
        const values = this.#holdersOf(key.field);
        const holders = values.get(key.value);
        if (holders === undefined) values.set(key.value, new Set([id]));
        else holders.add(id);
        for (const reader of this.#keyReads.at(name)) readers.add(reader);
      }
    }
    return readers;
  }
}
