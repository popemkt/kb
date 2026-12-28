/**
 * The rows of a graph as its readers hold them: by id, by the definition they
 * name, and by what changed from one snapshot's to a later one's.
 */
import type { WireNode } from "@kb/contracts";
import { movesTrash, trashedIn, typeRefsOf } from "@kb/model";
import { shownNodeId } from "./contextual-ref";
import { sameIds } from "./graph-view";
import { type NodeMap, type OutlineNode, WORKSPACE_ROOT_ID } from "./types";

/** Whether `node` names one of `definitions`: it is of that tag, or holds a value of that field. */
export function names(
  node: Pick<OutlineNode, "props"> | undefined,
  definitions: ReadonlySet<string>,
): boolean {
  return (
    typeRefsOf(node).some((id) => definitions.has(id)) ||
    Object.keys(node?.props ?? {}).some((field) => definitions.has(field))
  );
}

/**
 * The rows of a whole graph: each by its id, what each shows, and those that
 * name a definition. A reader asks for the least it needs, and depends on
 * that alone: one of a tag's nodes, or a field's holders, never walks the
 * graph for them.
 */
export interface GraphRows extends NodeMap {
  /**
   * The rows that name `definition`, in the graph's order: each of that tag,
   * or holding a value of that field. One list until one of them changes, or
   * another row comes to name it.
   */
  naming(definition: string): readonly OutlineNode[];
  /**
   * The id of the node row `id` shows (`shownNodeId`), or undefined when the
   * graph has no such row. It stands whatever else that row comes to say, its
   * children included.
   */
  shownIdOf(id: string): string | undefined;
  /** The rows in Trash, each with its root (`trashedIn`): one map until one goes in or comes out. */
  trashed(): ReadonlyMap<string, string>;
}

/** Whether two maps hold the same values by the same keys. */
function sameEntries(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  return a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);
}

/**
 * A point in a table's life: after it the table was moved, or was not yet.
 * It holds what each row the move changed was before it (undefined: no row).
 */
interface Point {
  next: { readonly was: ReadonlyMap<string, OutlineNode | undefined>; readonly to: Point } | null;
}

/**
 * How many moves one table takes before the next version has a table of its
 * own. Whoever still holds an old version (a component React may show again)
 * keeps alive what has changed since, and this bounds it.
 */
const TABLE_MOVES = 1000;

/**
 * One version of a graph's rows, which reads the same whatever comes after.
 * Versions share one table, which stands as the newest says: an older one
 * reads what has changed since from the moves after it, and the rest from
 * the table. So a version costs what it changed, and the page, which reads
 * the newest, reads a table.
 */
export class RowMap implements GraphRows {
  readonly #table: Map<string, OutlineNode>;
  /** The snapshot these are the rows of, which is their order. */
  readonly #wire: readonly WireNode[];
  /** How many moves the table had taken. */
  readonly #moves: number;
  readonly #at: Point = { next: null };
  /** The lists asked for so far, by definition. */
  readonly #naming = new Map<string, readonly OutlineNode[]>();
  /** What was in Trash when a version was last asked, and whether that still stands in this one. */
  #trashed: { readonly roots: ReadonlyMap<string, string>; readonly stands: boolean } | null = null;

  constructor(
    table: Map<string, OutlineNode> = new Map(),
    wire: readonly WireNode[] = [],
    moves = 0,
  ) {
    this.#table = table;
    this.#wire = wire;
    this.#moves = moves;
  }

  /** Whether `rows` is a version, and not a view over one (`lib/graph-read.ts`). */
  static is(rows: NodeMap): rows is RowMap {
    return #table in rows;
  }

  get(id: string): OutlineNode | undefined {
    for (let { next } = this.#at; next !== null; next = next.to.next)
      if (next.was.has(id)) return next.was.get(id);
    return this.#table.get(id);
  }

  has(id: string): boolean {
    return this.get(id) !== undefined;
  }

  get size(): number {
    return this.#whole().size;
  }

  // A walk is over the rows as they stood when it began, so a move made during it changes nothing.
  values() {
    return [...this.#whole().values()].values();
  }

  keys() {
    return [...this.#whole().keys()].values();
  }

  entries() {
    return [...this.#whole()].values();
  }

  [Symbol.iterator]() {
    return this.entries();
  }

  forEach(each: (row: OutlineNode, id: string, rows: NodeMap) => void): void {
    for (const [id, row] of this) each(row, id, this);
  }

  naming(definition: string): readonly OutlineNode[] {
    let rows = this.#naming.get(definition);
    if (rows === undefined) {
      const one = new Set([definition]);
      rows = [...this.#whole().values()].filter((row) => names(row, one));
      this.#naming.set(definition, rows);
    }
    return rows;
  }

  shownIdOf(id: string): string | undefined {
    const row = this.get(id);
    return row === undefined ? undefined : shownNodeId(row);
  }

  trashed(): ReadonlyMap<string, string> {
    const was = this.#trashed;
    if (was?.stands === true) return was.roots;
    const now = trashedIn(this);
    const roots = was !== null && sameEntries(was.roots, now) ? was.roots : now;
    this.#trashed = { roots, stands: true };
    return roots;
  }

  /** The rows of `to` that are not `from`'s objects, or null when no moves lead from one to the other. */
  static changed(from: RowMap, to: RowMap): readonly OutlineNode[] | null {
    const ids = new Set<string>();
    for (let at = from.#at; at !== to.#at; at = at.next.to) {
      if (at.next === null) return null;
      for (const id of at.next.was.keys()) ids.add(id);
    }
    return [...ids].flatMap((id) => to.get(id) ?? []).filter((row) => row !== from.get(row.id));
  }

  /**
   * The version after this, the newest one: the rows of `wire`, which are
   * these but for `rows`, undefined for one that is gone. It keeps the lists
   * this one was asked for: a list no changed row is in is the same list, one
   * whose rows only changed holds them as they are, and one that gained or
   * lost a row is read again when it is asked for. What is in Trash is kept so
   * too, until `rows` can move it.
   */
  followedBy(
    rows: ReadonlyMap<string, OutlineNode | undefined>,
    wire: readonly WireNode[],
  ): RowMap {
    const full = this.#moves === TABLE_MOVES;
    const table = full ? new Map(this.#table) : this.#table;
    const was = new Map<string, OutlineNode | undefined>();
    for (const [id, row] of rows) {
      const before = table.get(id);
      if (before === row) continue;
      was.set(id, before);
      if (row === undefined) table.delete(id);
      else table.set(id, row);
    }
    const next = new RowMap(table, wire, full ? 0 : this.#moves + 1);
    if (!full) this.#at.next = { was, to: next.#at };
    if (this.#trashed !== null) {
      const { roots, stands } = this.#trashed;
      const made = [...was.values()].includes(undefined);
      const moved = movesTrash(roots, { written: was.keys(), made });
      next.#trashed = { roots, stands: stands && !moved };
    }
    for (const [definition, listed] of this.#naming) {
      const one = new Set([definition]);
      const gone = [...was].filter(([, row]) => names(row, one)).map(([id]) => id);
      const come = [...was.keys()].filter((id) => names(next.get(id), one));
      if (!sameIds(gone, come)) continue;
      next.#naming.set(
        definition,
        come.length === 0 ? listed : listed.map((row) => next.get(row.id) ?? row),
      );
    }
    return next;
  }

  /** Every row by its id, in the order of the snapshot. */
  #whole(): ReadonlyMap<string, OutlineNode> {
    if (this.#at.next === null) return this.#table;
    const ids = [WORKSPACE_ROOT_ID, ...this.#wire.map((node) => node.id)];
    return new Map(
      ids.flatMap((id) => {
        const row = this.get(id);
        return row === undefined ? [] : [[id, row] as const];
      }),
    );
  }
}

/**
 * What changed from `from` to `to`, when moves lead from one to the other:
 * the rows of `to` that are not `from`'s objects. Every row the two share
 * then stands in the same order in both. Null when none do, and a reader
 * reads the whole.
 */
export function changedRows(from: NodeMap, to: NodeMap): readonly OutlineNode[] | null {
  return RowMap.is(from) && RowMap.is(to) ? RowMap.changed(from, to) : null;
}

/** `rows`, a map that holds a whole graph's, as its rows. */
export function graphRowsOf(rows: NodeMap): GraphRows {
  return RowMap.is(rows) ? rows : new RowMap(new Map(rows));
}
