/**
 * A clone of a store for the merge tests: written to as kb's own writes leave
 * one, so a side of a merge is always what a commit would hold. A node that
 * becomes a root in Trash says where it was and since when, one that goes from
 * place to place there says what it said, and all that leaves says nothing
 * (DESIGN.md → Removal).
 */
import { canonicalJsonl } from "../src/canonical.ts";
import { SYSTEM_IDS, type KbNode, type NodeId, type PropValue } from "../src/model.ts";
import { rankForInsert, rankTx, siblingSlots } from "../src/order.ts";
import { present } from "../src/present.ts";
import { StoreState } from "../src/store-state.ts";
import { TRASH_FIELDS, trashProvenanceOf, provenanceProps, trashRootOf } from "../src/trash.ts";
import { applyTx } from "../src/tx.ts";

const MADE = "2026-01-01T00:00:00.000Z";
const EDITED = "2026-02-01T00:00:00.000Z";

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

  #commit(upserts: KbNode[], deletes: NodeId[] = []): void {
    this.#nodes = applyTx(this.nodes, rankTx(StoreState.of(this.nodes), { upserts, deletes }));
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

  /** `id` and all under it, as they are once out of Trash. */
  #cleared(id: NodeId): [KbNode, ...KbNode[]] {
    const node = this.get(id);
    const held = Object.entries(node.props).filter(([field]) => !TRASH_FIELDS.includes(field));
    const under = node.children.flatMap((child) => this.#cleared(child));
    return [{ ...node, props: Object.fromEntries(held) }, ...under];
  }

  /** `id` under `parent` (null: the top level) at `position`, the end when none is said; on `day` when that is Trash. */
  move(id: NodeId, parent: NodeId | null, position?: number, day = ""): void {
    const before = this.get(id);
    const from = this.parentOf(id);
    const wasInTrash = this.rootInTrash(id) !== undefined;
    const toTrash = parent !== null && (parent === TRASH || this.rootInTrash(parent) !== undefined);
    const [moved, ...under] = wasInTrash && !toTrash ? this.#cleared(id) : [before];
    const says =
      parent === TRASH && !wasInTrash
        ? provenanceProps({ at: day, from, rank: before.order ?? null })
        : {};
    const siblings = siblingSlots(this.nodes, parent, id);
    const at = position ?? siblings.length;
    const order = rankForInsert(siblings, at, before.order);
    const placed = { ...moved, props: { ...moved.props, ...says }, order };
    const left = from === null ? [] : [this.get(from)];
    const unlisted = left.map((node) => ({
      ...node,
      children: node.children.filter((child) => child !== id),
    }));
    if (parent === null) return this.#commit([...unlisted, placed, ...under]);
    const children = siblings.map((sibling) => sibling.id).toSpliced(at, 0, id);
    this.#commit([
      ...unlisted.filter((node) => node.id !== parent),
      { ...this.get(parent), children },
      placed,
      ...under,
    ]);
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
