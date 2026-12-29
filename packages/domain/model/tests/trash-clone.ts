/**
 * A clone of a store for the merge tests: every write takes the two steps of a
 * commit that write what the caller did not (`withProvenances`, `rankTx`), so a
 * side of a merge is always what a store would hold.
 */
import { Clock, Effect } from "effect";
import { canonicalJsonl } from "../src/canonical.ts";
import { SYSTEM_IDS, type KbNode, type NodeId, type PropValue } from "../src/model.ts";
import { rankForInsert, siblingSlots } from "../src/order.ts";
import { rankTx } from "../src/rank-tx.ts";
import { present } from "../src/present.ts";
import { StoreState, type StoredGraph } from "../src/store-state.ts";
import { provenancesOf, withProvenances } from "../src/trash-write.ts";
import { trashProvenanceOf, trashRootOf } from "../src/trash.ts";
import { applyTx, type StoreTx } from "../src/tx.ts";

const MADE = "2026-01-01T00:00:00.000Z";
const EDITED = "2026-02-01T00:00:00.000Z";

/** The clock at noon of a day. */
const noonOf = (day: string): Clock.Clock => {
  const ms = Date.parse(`${day}T12:00:00.000Z`);
  const ns = BigInt(ms) * 1_000_000n;
  return {
    currentTimeMillisUnsafe: () => ms,
    currentTimeMillis: Effect.succeed(ms),
    currentTimeNanosUnsafe: () => ns,
    currentTimeNanos: Effect.succeed(ns),
    monotonicTimeNanosUnsafe: () => ns,
    monotonicTimeNanos: Effect.succeed(ns),
    sleep: () => Effect.void,
  };
};

/** `tx` over `before` with what its commit says of where nodes were. */
export const withSaid = (tx: StoreTx, before: StoredGraph): Effect.Effect<StoreTx> =>
  Effect.map(provenancesOf(tx, before), (says) => withProvenances(tx, before, says));

export const TRASH = SYSTEM_IDS.trash;
/** A field whose values keep what they name, and one whose values do not. */
export const REF_FIELD = "01KFIELDREF";
export const WEAK_FIELD = "01KFIELDWEAK";

function bare(id: NodeId, text: string): KbNode {
  return { id, text, props: {}, children: [], createdAt: MADE, updatedAt: MADE };
}

/** What a store has before a person writes in it, as far as a merge asks: Trash, and the fields that keep nothing. */
const SEEDED: readonly KbNode[] = [
  bare(TRASH, "Trash"),
  bare(REF_FIELD, "about"),
  ...[SYSTEM_IDS.trashAtField, SYSTEM_IDS.trashFromField, WEAK_FIELD].map((id) => ({
    ...bare(id, "says where from"),
    props: { [SYSTEM_IDS.weakField]: [{ t: "bool" as const, v: true }] },
  })),
];

export class Clone {
  #nodes: ReadonlyMap<NodeId, KbNode>;

  constructor(nodes: Iterable<KbNode> = SEEDED) {
    this.#nodes = new Map([...nodes].map((node) => [node.id, node]));
  }

  get nodes(): KbNode[] {
    return [...this.#nodes.values()];
  }

  /** The bytes of what was written since it was seeded: how a failed property shows it. */
  toString(): string {
    const seeded = new Set(SEEDED.map(({ id }) => id).filter((id) => id !== TRASH));
    return `\n${canonicalJsonl(this.nodes.filter(({ id }) => !seeded.has(id)))}`;
  }

  /** The same store, changed by `write`. */
  with(write: (clone: Clone) => void): Clone {
    const clone = new Clone(this.nodes);
    write(clone);
    return clone;
  }

  get(id: NodeId): KbNode {
    return present(this.#nodes.get(id), id);
  }

  has(id: NodeId): boolean {
    return this.#nodes.has(id);
  }

  parentOf(id: NodeId): NodeId | null {
    return this.nodes.find((node) => node.children.includes(id))?.id ?? null;
  }

  rootInTrash(id: NodeId): NodeId | undefined {
    return trashRootOf(StoreState.of(this.nodes), id);
  }

  /** Whether `id` is `above` or under it. */
  isUnder(id: NodeId, above: NodeId): boolean {
    for (let at: NodeId | null = id; at !== null; at = this.parentOf(at))
      if (at === above) return true;
    return false;
  }

  /** Write as a store commits it on `day`. */
  #commit(upserts: KbNode[], deletes: NodeId[] = [], day = MADE.slice(0, 10)): void {
    const before = StoreState.of(this.nodes);
    const written = withSaid({ upserts, deletes }, before).pipe(
      Effect.provideService(Clock.Clock, noonOf(day)),
    );
    this.#nodes = applyTx(this.nodes, rankTx(before, Effect.runSync(written)));
  }

  add(id: NodeId, text: string, parent: NodeId | null): void {
    this.#commit([bare(id, text)]);
    this.move(id, parent);
  }

  edit(id: NodeId, text: string, at = EDITED): void {
    this.#commit([{ ...this.get(id), text, updatedAt: at }]);
  }

  set(id: NodeId, field: NodeId, value: PropValue, at = EDITED): void {
    const node = this.get(id);
    this.#commit([{ ...node, props: { ...node.props, [field]: [value] }, updatedAt: at }]);
  }

  /** `id` under `parent` (null: the top level) at `position`, the end when none is said, on `day`. */
  move(id: NodeId, parent: NodeId | null, position?: number, day?: string): void {
    const node = this.get(id);
    const from = this.parentOf(id);
    const siblings = siblingSlots(this.nodes, parent, id);
    const at = position ?? siblings.length;
    const placed = { ...node, order: rankForInsert(siblings, at, node.order) };
    const lists = new Map<NodeId, KbNode>();
    if (from !== null) {
      const left = this.get(from);
      lists.set(from, { ...left, children: left.children.filter((child) => child !== id) });
    }
    if (parent !== null) {
      const children = siblings.map((sibling) => sibling.id).toSpliced(at, 0, id);
      lists.set(parent, { ...this.get(parent), children });
    }
    this.#commit([...lists.values(), placed], [], day);
  }

  /** Into Trash, first in it, as a delete puts it there. */
  trash(id: NodeId, day: string): void {
    if (this.rootInTrash(id) === undefined) this.move(id, TRASH, 0, day);
  }

  /** Out of Trash: a root goes back where it was, or to the top level when that is gone. */
  restore(id: NodeId): void {
    const from = trashProvenanceOf(this.get(id))?.from ?? null;
    this.move(id, from !== null && this.has(from) && !this.isUnder(from, id) ? from : null);
  }

  /** `id` and all under it, deleted for good. */
  purge(id: NodeId): void {
    const gone = this.nodes.map((node) => node.id).filter((each) => this.isUnder(each, id));
    const parent = this.parentOf(id);
    const left = parent === null ? [] : [this.get(parent)];
    this.#commit(
      left.map((node) => ({ ...node, children: node.children.filter((child) => child !== id) })),
      gone,
    );
  }
}
