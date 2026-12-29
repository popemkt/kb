import type { KbNode, NodeId } from "./model.ts";
import { present } from "./present.ts";
import { typeRefsOf } from "./node-like.ts";
import { compareRootOrder, type SiblingGroups, type Slots } from "./order.ts";
import type { NamedNodes } from "./resolve.ts";
import { SortedList } from "./sorted-list.ts";
import { StoreState, type StoredGraph } from "./store-state.ts";

/**
 * A node set a write plan reads and writes into (DESIGN.md → The plan
 * graph): a node by id, the nodes of a type by text (name resolution,
 * {@link NamedNodes}), each node's parent, and every sibling group by
 * position (`SiblingGroups`), kept current as the plan writes. A plan writes
 * a node whole (`put`, as a store upsert does) or files a new child under a
 * parent (`insertChild`), and reads every node back with what was written.
 *
 * **Precondition: the set is a forest after every write** — no node is a
 * child of two nodes. A move therefore puts the old parent (child removed)
 * before the new one (child added), as `planNodeMove` does; `insertChild`
 * files only a node that has no parent yet. A child id may name no node (a dangling child): it is never a group member.
 *
 * There is no `delete`: a plan only adds nodes or moves them. A removal takes
 * the node out of the lists that name it and answers the ids that go
 * (`planRemoval`), which are the commit's to delete: the graph still holds them.
 *
 * Nothing a reader is handed can change the graph: a node is a value nobody
 * writes into, and a group is a read-only view. **A view is valid until the next
 * write**: it reads the graph's own lists rather than a copy, so reading one
 * after a write would see a group that has moved under it, and it throws
 * instead. A reader that writes asks for the group again.
 *
 * {@link IndexedNodes} meets it from the indexes the session's state keeps,
 * with what the plan wrote laid over them (`node-graph.contract.test.ts`).
 */
export interface NodeGraph extends NamedNodes, SiblingGroups<KbNode> {
  get(id: NodeId): KbNode | undefined;
  has(id: NodeId): boolean;
  typedNamed(typeId: NodeId, text: string): readonly KbNode[];
  parentOf(id: NodeId): NodeId | undefined;
  /** Every node that lists `id` as a child, as `StoredGraph` answers it: its one parent, or two in a set a hand edit left. */
  parentsOf(id: NodeId): readonly KbNode[];
  /** A sibling group, as a view valid until the next write (it throws after one). */
  slots(parent: NodeId | null, excluding?: NodeId): Slots<KbNode>;
  /** Every node, in no promised order. */
  values(): Iterable<KbNode>;
  put(node: KbNode): void;
  /**
   * File `child` under `parent` at `position` (the end when omitted or past
   * it), the parent stamped `at`. `parent` is a node of the graph; `child`
   * has no parent and need not be put yet.
   */
  insertChild(parent: NodeId, child: NodeId, position: number | undefined, at: string): void;
}

/**
 * A positional view over `length` members read by `at`, valid while
 * `written()` still returns `version`.
 */
function view<N>(
  length: number,
  at: (index: number) => N | undefined,
  version: number,
  written: () => number,
): Slots<N> {
  const current = (): void => {
    if (written() !== version) throw new Error("a sibling group view was read after a write");
  };
  return {
    get length() {
      current();
      return length;
    },
    at: (index) => {
      current();
      return at(index);
    },
  };
}

const nameKey = (typeId: NodeId, text: string): string => `${typeId}\u0000${text}`;

/** What `IndexedNodes` holds of a node it wrote: everything but its children, which it keeps apart. */
type Shell = Omit<KbNode, "children">;

/**
 * {@link NodeGraph} over a state already indexed ({@link StoreState}): what
 * the plan wrote is held here, and everything else is read from the state it
 * was made over, which it never writes. So a plan pays for what it writes
 * and asks, not for the graph it writes into.
 *
 * The state is read, not copied, so a graph is good until that state moves.
 * After that every question throws, rather than answer half from before the
 * move and half from after it; a plan made over a state that moved is
 * planned again (`persistPlannedEffect`).
 *
 * A written node is held as two halves that never disagree: its shell
 * (everything but its children) and its children list, the only record of
 * them. `get` is the one place they are joined, and the joined node is kept
 * until the next write to either half, so no read can see children the graph
 * no longer holds.
 *
 * What a plan pays, per node it adds: filing it under a parent appends to
 * that parent's list, copied once (amortised O(1); a position mid-list moves
 * the rest), and reading a neighbour's rank reads one slot of a view. A
 * parent's node is joined once when it is next read, not once per child. The
 * roots are the state's own until a write moves one; from then they are a
 * {@link SortedList} in visible order, and placing a node there costs
 * O(log R).
 */
export class IndexedNodes implements NodeGraph {
  readonly #base: StoredGraph;
  /** The base's version this graph was made over. */
  readonly #over: number;
  /** The nodes it was made with ({@link over}). */
  readonly #made: NodeId[] = [];
  readonly #shells = new Map<NodeId, Shell>();
  /** Each written node's children, written in place by `insertChild`: the only record of them. */
  readonly #children = new Map<NodeId, NodeId[]>();
  /** Each written node joined with its children, as last read; dropped by any write to either half. */
  readonly #joined = new Map<NodeId, KbNode>();
  /** The nodes written here, by type and text: every one of {@link #shells}, and no other. */
  readonly #named = new Map<string, Set<NodeId>>();
  /** The parent of each node a write moved; null for a root. */
  readonly #parentOf = new Map<NodeId, NodeId | null>();
  /** For each parent asked about or written, how many of its children name no node. */
  readonly #dangling = new Map<NodeId, number>();
  /** The nodes that joined or left the roots, or were written there, while the roots are the base's. */
  readonly #rootsMoved = new Set<NodeId>();
  /** The roots in visible order, once a write moved one and they were asked for. */
  #ordered: SortedList<Shell> | null = null;
  /** Bumped by every write: a view handed out before it is no longer valid. */
  #version = 0;

  private constructor(base: StoredGraph) {
    this.#base = base;
    this.#over = base.version;
  }

  /**
   * A graph over `stored`, valid until `stored` next moves, with the nodes
   * `made` for the plan put already: it sees them, and they land with what it
   * writes ({@link upserts}).
   */
  static over(stored: StoredGraph, made: readonly KbNode[] = []): IndexedNodes {
    const nodes = new IndexedNodes(stored);
    for (const node of made) {
      nodes.put(node);
      nodes.#made.push(node.id);
    }
    return nodes;
  }

  /** What the plan's write upserts: the nodes made for it, then those of `wrote`, each as it is held now. */
  upserts(wrote: Iterable<NodeId>): KbNode[] {
    return [...new Set([...this.#made, ...wrote])].map((id) =>
      present(this.get(id), "a written node is in the graph"),
    );
  }

  /** A graph over a node set nobody has indexed. */
  static of(nodes: Iterable<KbNode>): IndexedNodes {
    return new IndexedNodes(StoreState.of(nodes));
  }

  get(id: NodeId): KbNode | undefined {
    this.#mustHold();
    const shell = this.#shells.get(id);
    if (shell === undefined) return this.#base.get(id);
    const joined = this.#joined.get(id);
    if (joined !== undefined) return joined;
    const node: KbNode = { ...shell, children: [...(this.#children.get(id) ?? [])] };
    this.#joined.set(id, node);
    return node;
  }

  has(id: NodeId): boolean {
    this.#mustHold();
    return this.#shells.has(id) || this.#base.has(id);
  }

  typedNamed(typeId: NodeId, text: string): KbNode[] {
    this.#mustHold();
    const kept = this.#base.typedNamed(typeId, text).filter(({ id }) => !this.#shells.has(id));
    const own = [...(this.#named.get(nameKey(typeId, text)) ?? [])];
    return [...kept, ...own.flatMap((id) => this.get(id) ?? [])];
  }

  parentOf(id: NodeId): NodeId | undefined {
    this.#mustHold();
    const moved = this.#parentOf.get(id);
    return moved === undefined ? this.#base.parentOf(id) : (moved ?? undefined);
  }

  parentsOf(id: NodeId): readonly KbNode[] {
    this.#mustHold();
    if (!this.#base.isForest)
      return Array.from(this.values()).filter((node) => node.children.includes(id));
    const parent = this.parentOf(id);
    return parent === undefined ? [] : [present(this.get(parent), "a parent is a node")];
  }

  slots(parent: NodeId | null, excluding?: NodeId): Slots<KbNode> {
    this.#mustHold();
    let ids: { readonly length: number; at(index: number): NodeId | undefined };
    if (parent === null) {
      const roots = this.#roots();
      ids = { length: roots.length, at: (i) => roots.at(i)?.id };
    } else {
      const list = this.#childrenOf(parent);
      ids = this.#danglingIn(parent) > 0 ? list.filter((id) => this.has(id)) : list;
    }
    if (
      excluding !== undefined &&
      this.has(excluding) &&
      this.parentOf(excluding) === (parent ?? undefined)
    ) {
      const all = ids;
      ids = Array.from({ length: all.length }, (_, i) => all.at(i)).filter(
        (id) => id !== excluding,
      );
    }
    const members = ids;
    return view(
      members.length,
      (i) => {
        const id = members.at(i);
        return id === undefined ? undefined : this.get(id);
      },
      this.#version,
      () => this.#version,
    );
  }

  values(): Iterable<KbNode> {
    this.#mustHold();
    const kept = [...this.#base.values()].filter((node) => !this.#shells.has(node.id));
    return [...kept, ...[...this.#shells.keys()].flatMap((id) => this.get(id) ?? [])];
  }

  put(node: KbNode): void {
    const old = this.get(node.id);
    this.#version++;
    this.#unroot(node.id);
    if (old === undefined) {
      // A child some parent already listed now names a node.
      const parent = this.parentOf(node.id);
      if (parent !== undefined) this.#dangling.set(parent, this.#danglingIn(parent) - 1);
    } else {
      const kept = new Set(node.children);
      for (const child of old.children) {
        if (kept.has(child) || this.parentOf(child) !== node.id) continue;
        this.#parentOf.set(child, null);
        this.#root(child);
      }
    }
    const { children, ...shell } = node;
    this.#hold(shell);
    this.#children.set(node.id, [...children]);
    this.#dangling.delete(node.id);
    for (const child of children) this.#file(child, node.id);
    if (this.parentOf(node.id) === undefined) this.#root(node.id);
  }

  insertChild(parent: NodeId, child: NodeId, position: number | undefined, at: string): void {
    const held = this.get(parent);
    if (held === undefined) return;
    const { children, ...shell } = held;
    const list = this.#children.get(parent) ?? [...children];
    const dangling = this.#danglingIn(parent) + (this.has(child) ? 0 : 1);
    this.#version++;
    if (position === undefined || position >= list.length) list.push(child);
    else list.splice(Math.max(0, position), 0, child);
    this.#children.set(parent, list);
    this.#hold({ ...shell, updatedAt: at });
    this.#dangling.set(parent, dangling);
    this.#file(child, parent);
  }

  /** The state this graph is over must stand where it stood: what it answers is half read from there. */
  #mustHold(): void {
    if (this.#base.version !== this.#over)
      throw new Error("a plan graph was used after the state it was made over moved");
  }

  #childrenOf(id: NodeId): readonly NodeId[] {
    return this.#children.get(id) ?? this.#base.get(id)?.children ?? [];
  }

  #danglingIn(parent: NodeId): number {
    const known = this.#dangling.get(parent);
    if (known !== undefined) return known;
    // A forest lists only nodes, and nothing here deletes one.
    const count =
      this.#base.isForest && !this.#children.has(parent)
        ? 0
        : this.#childrenOf(parent).filter((child) => !this.has(child)).length;
    this.#dangling.set(parent, count);
    return count;
  }

  /** Hold `shell` as a node written here, under its names in place of those it was written with before. */
  #hold(shell: Shell): void {
    const { id } = shell;
    const was = this.#shells.get(id);
    if (was !== undefined)
      for (const typeId of typeRefsOf(was)) this.#named.get(nameKey(typeId, was.text))?.delete(id);
    for (const typeId of typeRefsOf(shell)) {
      const key = nameKey(typeId, shell.text);
      const named = this.#named.get(key);
      if (named === undefined) this.#named.set(key, new Set([id]));
      else named.add(id);
    }
    this.#shells.set(id, shell);
    this.#joined.delete(id);
  }

  #file(child: NodeId, parent: NodeId): void {
    if (this.parentOf(child) === parent) return;
    this.#unroot(child);
    this.#parentOf.set(child, parent);
  }

  /** The roots in visible order: the base's own until a write moves one. */
  #roots(): Slots<Shell> {
    if (this.#ordered !== null) return this.#ordered;
    const held = this.#base.roots();
    if (this.#rootsMoved.size === 0) return held;
    const kept: Shell[] = [];
    for (let i = 0; i < held.length; i++) {
      const root = held.at(i);
      if (root !== undefined && !this.#rootsMoved.has(root.id)) kept.push(root);
    }
    this.#ordered = new SortedList(compareRootOrder, kept);
    for (const id of this.#rootsMoved) {
      const node = this.get(id);
      if (node !== undefined && this.parentOf(id) === undefined) this.#ordered.insert(node);
    }
    return this.#ordered;
  }

  /** `id` is a root now, or one written again: put it in its place in the visible order. */
  #root(id: NodeId): void {
    const node = this.get(id);
    if (node === undefined) return;
    if (this.#ordered === null) this.#rootsMoved.add(id);
    else this.#ordered.insert(node);
  }

  /** Take `id` out of the roots, if it is one, finding it by the version the order holds. */
  #unroot(id: NodeId): void {
    if (this.parentOf(id) !== undefined) return;
    const node = this.get(id);
    if (node === undefined) return;
    if (this.#ordered === null) this.#rootsMoved.add(id);
    else this.#ordered.remove(node, (root) => root.id === id);
  }
}
