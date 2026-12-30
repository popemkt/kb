/**
 * Three-way merge of the node store, by node id and, within a node, by
 * concern: existence, content and position. The rules are stated once, in
 * DESIGN.md → Merge; this file is their one implementation.
 *
 * ULIDs cluster newly created nodes at the tail of `nodes.jsonl`, so two
 * branches that each add a node collide on adjacent lines and git's line-based
 * merge reports a conflict that is not one. The store is a set of nodes keyed
 * by id, and that is the unit a merge reasons about.
 */
import { canonicalJson } from "./canonical.ts";
import {
  creationOf,
  creationProps,
  withoutCreationFields,
  type CreationRecord,
} from "./creation.ts";
import {
  declaredLocksOf,
  placedByHolder,
  joinDeclarations,
  joinLocks,
  encodeLockDeclaration,
  encodeLockRelease,
  encodePlacedLock,
  lockReleaseOf,
  unreadableLockOn,
} from "./lock-record.ts";
import { walkUp } from "./forest.ts";
import { formatDay, type LocalDate } from "./local-date.ts";
import { LOCK_FIELDS, SYSTEM_IDS, type KbNode, type NodeId } from "./model.ts";
import { compareRootOrder } from "./order.ts";
import { rankTx } from "./rank-tx.ts";
import { StoreState } from "./store-state.ts";
import {
  provenanceProps,
  splitProvenance,
  trashedIn,
  trashProvenanceOf,
  type TrashProvenance,
} from "./trash.ts";
import { writtenIn } from "./written.ts";

/** Why two sides could not be reconciled for one node id. */
type MergeConflictReason =
  | "deleted-and-modified"
  | "modified-both-same-stamp"
  | "modified-both-lock"
  | "modified-both-position";

interface MergeConflict {
  id: string;
  reason: MergeConflictReason;
}

export interface MergeResult {
  /**
   * The merged node set — always a complete, loadable, well-ranked store. A
   * conflicted id keeps one side's value (ours when both have one), so a
   * conflict never silently loses content; it asks a human to choose again.
   */
  nodes: KbNode[];
  /** Empty when the merge is clean. */
  conflicts: MergeConflict[];
}

type Props = KbNode["props"];

/** Where a node sits, one concern: its parent, its rank and, in Trash, where it was before. */
interface Position {
  readonly parent: NodeId | null;
  readonly order: string | undefined;
  /** Its values that say where it was ({@link splitProvenance}), as stored. */
  readonly was: Props;
}

type Content = Omit<KbNode, "order" | "children" | "updatedAt">;

/** A living node while the merge is deciding it. */
interface Merged {
  content: Content;
  updatedAt: string;
  position: Position;
  creation: CreationRecord | null;
}

/** One side as the store would commit it: ranked, with each node's parent. */
class Side {
  readonly nodes: ReadonlyMap<NodeId, KbNode>;
  readonly parents: ReadonlyMap<NodeId, NodeId>;
  /** The nodes in Trash, each with its root there. */
  readonly trashed: ReadonlyMap<NodeId, NodeId>;

  constructor(nodes: readonly KbNode[]) {
    const ranked = new Map(
      rankTx(StoreState.of([]), { upserts: [...nodes], deletes: [] }).upserts.map((n) => [n.id, n]),
    );
    const parents = new Map<NodeId, NodeId>();
    for (const node of ranked.values()) {
      for (const child of node.children) if (ranked.has(child)) parents.set(child, node.id);
    }
    this.nodes = ranked;
    this.parents = parents;
    this.trashed = trashedIn(ranked);
  }

  /** Whether the node is here and not in Trash. */
  isLive(id: NodeId): boolean {
    return this.nodes.has(id) && !this.trashed.has(id);
  }

  /** Since when the node is in Trash, by its root; undefined when it is not, or no day is known. */
  trashedAt(id: NodeId): string | undefined {
    const root = this.trashed.get(id);
    return root === undefined ? undefined : trashProvenanceOf(this.nodes.get(root))?.at;
  }

  /** The node as this side has it, by concern. */
  read(id: NodeId): Merged | undefined {
    const node = this.nodes.get(id);
    if (node === undefined) return undefined;
    const { order, children: _children, updatedAt, props, ...rest } = node;
    const { was, held } = splitProvenance(props);
    const creation = creationOf({ props: held });
    const contentProps = withoutCreationFields({ props: held }).props;
    return {
      content: { ...rest, props: contentProps },
      updatedAt,
      position: { parent: this.parents.get(id) ?? null, order, was },
      creation,
    };
  }
}

/**
 * What one side deleted for good while the other holds it in Trash, or took
 * it out of there: a node and all under it, which goes or comes back whole.
 */
interface Item {
  readonly top: NodeId;
  readonly nodes: readonly NodeId[];
  readonly kept: Side;
  readonly goneOn: Side;
}

/** The items `goneOn` deleted for good and `kept` holds. */
function itemsOf(base: Side, kept: Side, goneOn: Side): Item[] {
  /** The highest node of Trash, there or before, that went with `id`. */
  const topOf = (id: NodeId): NodeId | undefined => {
    let top: NodeId | undefined;
    for (const at of walkUp(id, (node) => kept.parents.get(node))) {
      if (goneOn.nodes.has(at)) break;
      if (kept.trashed.has(at) || base.trashed.has(at)) top = at;
    }
    return top;
  };
  const byTop = new Map<NodeId, NodeId[]>();
  for (const id of kept.nodes.keys()) {
    const top = topOf(id);
    if (top === undefined) continue;
    const nodes = byTop.get(top) ?? [];
    nodes.push(id);
    byTop.set(top, nodes);
  }
  return [...byTop].map(([top, nodes]) => ({ top, nodes, kept, goneOn }));
}

function same(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/** Which side's value a concern takes: the one that changed it, or `both`. */
function changedBy(base: unknown, ours: unknown, theirs: unknown): "ours" | "theirs" | "both" {
  if (same(ours, theirs) || same(theirs, base)) return "ours";
  if (same(ours, base)) return "theirs";
  return "both";
}

/** The more careful answer of the two sides' creation records (DESIGN.md → Merge). */
function mergedCreation(
  ours: CreationRecord | null,
  theirs: CreationRecord | null,
): CreationRecord | null {
  if (ours !== null && theirs !== null)
    return ours.by === theirs.by ? { by: ours.by, changed: ours.changed || theirs.changed } : null;
  const one = ours ?? theirs;
  return one === null ? null : { by: one.by, changed: true };
}

/** Content timestamps decide only ordinary props. Each lock is its own concern. */
function withoutLocks(content: Content): Content {
  if (!LOCK_FIELDS.some((field) => field in content.props)) return content;
  const props = { ...content.props };
  for (const field of LOCK_FIELDS) delete props[field];
  return { ...content, props };
}

function extLock(side: Content | undefined) {
  return {
    declared: declaredLocksOf(side),
    release: lockReleaseOf(side),
  };
}

function mergeLocks(
  id: NodeId,
  base: Content | undefined,
  ours: Content,
  theirs: Content,
  conflict: () => void,
): Props {
  for (const side of [base, ours, theirs]) {
    if (unreadableLockOn(side)) {
      throw new Error(`${id} has a lock record this version of kb cannot read`);
    }
  }
  const choose = <T>(
    prior: T | undefined,
    a: T | undefined,
    b: T | undefined,
    join: (left: T, right: T) => T,
  ): T | undefined => {
    const side = changedBy(prior, a, b);
    if (side === "ours") return a;
    if (side === "theirs") return b;
    conflict();
    if (a === undefined) return b;
    return b === undefined ? a : join(a, b);
  };
  const prior = placedByHolder(base),
    left = placedByHolder(ours),
    right = placedByHolder(theirs);
  const props: Props = {};
  for (const holder of [...new Set([...left.keys(), ...right.keys()])].toSorted()) {
    const entry = choose(prior.get(holder), left.get(holder), right.get(holder), (a, b) => ({
      holder,
      ...joinLocks(a, b),
    }));
    if (entry !== undefined)
      (props[SYSTEM_IDS.lockField] ??= []).push({ t: "str", v: encodePlacedLock(entry) });
  }
  // Declaration and release mark are one lock: a release wins only when the other side left the declaration alone.
  const ext = choose(extLock(base), extLock(ours), extLock(theirs), (a, b) => ({
    declared:
      a.declared === null
        ? b.declared
        : b.declared === null
          ? a.declared
          : joinDeclarations(a.declared, b.declared),
    release:
      a.release === null || b.release === null
        ? null
        : {
            at: a.release.at < b.release.at ? a.release.at : b.release.at,
            count: Math.max(a.release.count, b.release.count),
          },
  }));
  if (ext?.declared)
    props[SYSTEM_IDS.extensionLocksField] = [{ t: "str", v: encodeLockDeclaration(ext.declared) }];
  if (ext?.release)
    props[SYSTEM_IDS.extensionLockReleaseField] = [{ t: "str", v: encodeLockRelease(ext.release) }];
  return props;
}
/** Conflicts in the order found, each (id, reason) once. */
class Conflicts {
  readonly list: MergeConflict[] = [];
  private readonly reported = new Map<NodeId, Set<MergeConflictReason>>();

  add(id: NodeId, reason: MergeConflictReason): void {
    if (this.has(id, reason)) return;
    this.list.push({ id, reason });
    this.reported.set(id, (this.reported.get(id) ?? new Set()).add(reason));
  }

  has(id: NodeId, reason?: MergeConflictReason): boolean {
    const reasons = this.reported.get(id);
    return reason === undefined ? reasons !== undefined : reasons?.has(reason) === true;
  }
}

/** One merge in progress: the living nodes, and what it could not decide. */
class NodeMerge {
  readonly living = new Map<NodeId, Merged>();
  readonly conflicts = new Conflicts();
  /** Gone nodes brought back for one that lives. */
  private readonly restored = new Set<NodeId>();
  /** Nodes a cycle already settled; each is settled at most once. */
  private readonly settled = new Set<NodeId>();

  private readonly base: Side;
  private readonly ours: Side;
  private readonly theirs: Side;
  private readonly items: readonly Item[];

  constructor(base: Side, ours: Side, theirs: Side) {
    this.base = base;
    this.ours = ours;
    this.theirs = theirs;
    this.items = [...itemsOf(base, ours, theirs), ...itemsOf(base, theirs, ours)];
  }

  /** Rule 1: existence, from the three sides alone. */
  decideExistence(): void {
    const ids = new Set([...this.base.nodes.keys(), ...this.ours.nodes.keys()]);
    for (const id of this.theirs.nodes.keys()) ids.add(id);
    for (const id of ids) {
      const before = this.base.read(id);
      const ours = this.ours.read(id);
      const theirs = this.theirs.read(id);
      if (ours !== undefined && theirs !== undefined) {
        this.living.set(id, this.mergeConcerns(id, before, ours, theirs));
        continue;
      }
      const kept = ours ?? theirs;
      if (kept === undefined) continue;
      if (before !== undefined) {
        if (same(before.content, kept.content) && same(before.position, kept.position)) continue;
        this.conflicts.add(id, "deleted-and-modified");
      }
      this.living.set(id, kept);
    }
  }

  /** Rule 2: content and position, each three-way, for a node both sides hold. */
  private mergeConcerns(
    id: NodeId,
    before: Merged | undefined,
    ours: Merged,
    theirs: Merged,
  ): Merged {
    const left = withoutLocks(ours.content);
    const right = withoutLocks(theirs.content);
    const prior = before === undefined ? undefined : withoutLocks(before.content);
    let contentFrom = changedBy(prior, left, right);
    if (contentFrom === "both") {
      if (ours.updatedAt === theirs.updatedAt) this.conflicts.add(id, "modified-both-same-stamp");
      contentFrom = theirs.updatedAt > ours.updatedAt ? "theirs" : "ours";
    }
    const chosen = contentFrom === "theirs" ? right : left;
    const content =
      left === ours.content && right === theirs.content
        ? chosen
        : {
            ...chosen,
            props: {
              ...chosen.props,
              ...mergeLocks(id, before?.content, ours.content, theirs.content, () =>
                this.conflicts.add(id, "modified-both-lock"),
              ),
            },
          };
    const later = theirs.updatedAt > ours.updatedAt ? theirs : ours;

    let positionFrom = changedBy(before?.position, ours.position, theirs.position);
    if (positionFrom === "both") {
      const bothInTrash = this.ours.trashed.has(id) && this.theirs.trashed.has(id);
      if (!bothInTrash) this.conflicts.add(id, "modified-both-position");
      positionFrom = bothInTrash ? this.laterInTrash(id, ours, theirs) : "ours";
    }
    return {
      content,
      updatedAt: same(left, right)
        ? later.updatedAt
        : (contentFrom === "theirs" ? theirs : ours).updatedAt,
      position: positionFrom === "theirs" ? theirs.position : ours.position,
      creation: mergedCreation(ours.creation, theirs.creation),
    };
  }

  /** Trash rule 1: the side that put a node there last. Of one day, the greater position, so neither side is "ours". */
  private laterInTrash(id: NodeId, ours: Merged, theirs: Merged): "ours" | "theirs" {
    const key = (side: Side, { position }: Merged): string =>
      canonicalJson([side.trashedAt(id) ?? "", position]);
    return key(this.theirs, theirs) > key(this.ours, ours) ? "theirs" : "ours";
  }

  /** Rule 4: bring back what a living node needs and break cycles, until neither applies. */
  closeForest(): void {
    for (;;) {
      this.restoreParents();
      if (this.restoreItems() || this.restoreReferred()) continue;
      const cycle = this.firstCycle();
      if (cycle === undefined) return;
      this.adoptOurs(cycle);
    }
  }

  private restoreParents(): void {
    const pending = [...this.living.keys()];
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
      const parent = this.living.get(id)?.position.parent;
      if (parent === null || parent === undefined || this.living.has(parent)) continue;
      if (!this.bringBack(parent)) continue;
      if (!this.conflicts.has(id) && !this.restored.has(id)) {
        this.conflicts.add(parent, "deleted-and-modified");
      }
      pending.push(parent);
    }
  }

  /** A gone node lives again, as the side that kept it has it; false when neither side holds it. */
  private bringBack(id: NodeId): boolean {
    const kept = this.ours.read(id) ?? this.theirs.read(id);
    if (kept === undefined) return false;
    this.restored.add(id);
    this.living.set(id, kept);
    return true;
  }

  /** The nodes of an item that are gone so far. */
  private goneOf({ nodes }: Item): NodeId[] {
    return nodes.filter((id) => !this.living.has(id));
  }

  /** Trash rule 3: an item comes back whole when a part of it lives, or entered or left Trash. */
  private restoreItems(): boolean {
    let restored = false;
    for (const item of this.items) {
      const { top, nodes, kept } = item;
      const gone = this.goneOf(item);
      if (gone.length === 0) continue;
      const crossed = nodes.some(
        (id) => this.base.nodes.has(id) && this.base.isLive(id) !== kept.isLive(id),
      );
      if (!crossed && gone.length === nodes.length) continue;
      if (!nodes.some((id) => this.conflicts.has(id)))
        this.conflicts.add(top, "deleted-and-modified");
      for (const id of gone) this.bringBack(id);
      restored = true;
    }
    return restored;
  }

  /**
   * Trash rule 5: a node comes back when what lives names it in a way the side
   * that deleted it does not, and by rule 3 its item with it.
   */
  private restoreReferred(): boolean {
    const gone = new Map(
      this.items.flatMap((item) => this.goneOf(item).map((id) => [id, item] as const)),
    );
    if (gone.size === 0) return false;
    const ids = new Set(gone.keys());
    const referred = writtenIn(this.nodes(), ids);
    if (referred.size === 0) return false;
    const onSide = new Map([this.ours, this.theirs].map((s) => [s, writtenIn(s.nodes, ids)]));
    let restored = false;
    for (const [id, item] of gone) {
      const held = onSide.get(item.goneOn)?.get(id);
      const anew = [...(referred.get(id) ?? [])].some(([by, fields]) =>
        [...fields].some((field) => held?.get(by)?.has(field) !== true),
      );
      if (!anew) continue;
      this.conflicts.add(id, "deleted-and-modified");
      restored = this.bringBack(id);
    }
    return restored;
  }

  private firstCycle(): NodeId[] | undefined {
    const done = new Set<NodeId>();
    for (const start of this.living.keys()) {
      const path: NodeId[] = [];
      const onPath = new Set<NodeId>();
      let at: NodeId | null | undefined = start;
      while (at !== null && at !== undefined && !done.has(at)) {
        if (onPath.has(at)) return path.slice(path.indexOf(at));
        path.push(at);
        onPath.add(at);
        at = this.living.get(at)?.position.parent;
      }
      for (const id of path) done.add(id);
    }
    return undefined;
  }

  private adoptOurs(cycle: readonly NodeId[]): void {
    let adopted = false;
    for (const id of cycle) {
      const ours = this.ours.read(id)?.position;
      const merged = this.living.get(id);
      if (this.settled.has(id) || ours === undefined || merged === undefined) continue;
      if (same(ours, merged.position)) continue;
      merged.position = ours;
      this.settled.add(id);
      this.conflicts.add(id, "modified-both-position");
      adopted = true;
    }
    if (adopted) return;
    // Every node on the cycle already sits where ours has it: ours is not a
    // forest. No store gets here; the least id becomes a root.
    const least = [...cycle].toSorted()[0];
    const merged = least === undefined ? undefined : this.living.get(least);
    if (least === undefined || merged === undefined) return;
    merged.position = { ...merged.position, parent: null };
    this.settled.add(least);
    this.conflicts.add(least, "modified-both-position");
  }

  /**
   * Trash rules 4 and 6, asked of the merged outline: work one side did in
   * what the other put in Trash is reported, each root says since when it is
   * there, and what left Trash no longer says it was there.
   */
  settleTrash(today: string): void {
    const trashed = trashedIn(this.nodes());
    /** The roots a side did not have, or had something of outside Trash. */
    const entered = new Set<NodeId>();
    for (const [id, root] of trashed) {
      for (const [here, there] of [
        [this.ours, this.theirs],
        [this.theirs, this.ours],
      ] as const) {
        if (here.isLive(id) || !here.nodes.has(root)) entered.add(root);
        if (here.isLive(id) && this.workedOn(id, here, there)) this.reportHidden(id, there);
      }
    }
    for (const root of new Set(trashed.values()))
      this.dateRoot(root, entered.has(root) ? today : undefined);
    for (const [id, merged] of this.living)
      if (!trashed.has(id) && (this.ours.trashed.has(id) || this.theirs.trashed.has(id)))
        merged.position = { ...merged.position, was: {} };
  }

  /** Whether `here` made, wrote or placed the node in a way `there` does not hold. */
  private workedOn(id: NodeId, here: Side, there: Side): boolean {
    const [before, now, other] = [this.base, here, there].map((side) => side.read(id));
    const changedHere = (concern: "content" | "position"): boolean =>
      !same(before?.[concern], now?.[concern]) && !same(other?.[concern], now?.[concern]);
    return (
      changedHere("content") ||
      (changedHere("position") && !this.conflicts.has(id, "modified-both-position"))
    );
  }

  /**
   * Report where in `there`'s Trash the work on `id` ended: on the node
   * itself, or, for one `there` has elsewhere or not at all, on the nearest
   * above it, unless `id` is reported already, which names the decision.
   */
  private reportHidden(id: NodeId, there: Side): void {
    for (const at of walkUp(id, (node) => this.living.get(node)?.position.parent)) {
      if (!there.trashed.has(at)) continue;
      if (at === id || !this.conflicts.has(id)) this.conflicts.add(at, "deleted-and-modified");
      return;
    }
  }

  /** Write since when a root is in Trash: `today` when it entered by this merge, else the later of the sides' days. */
  private dateRoot(root: NodeId, today: string | undefined): void {
    const merged = this.living.get(root);
    if (merged === undefined) return;
    const { position } = merged;
    const known = trashProvenanceOf({ props: position.was });
    const provenance = known ?? this.leftFrom(root);
    if (provenance === undefined) return;
    const at =
      today ??
      [this.ours, this.theirs]
        .map((side) => side.trashedAt(root) ?? "")
        .reduce((later, day) => (day > later ? day : later), provenance.at);
    if (at !== known?.at)
      merged.position = { ...position, was: provenanceProps({ ...provenance, at }) };
  }

  /** Where a root was, off the side it is live on: for one put in Trash with nothing said. */
  private leftFrom(root: NodeId): TrashProvenance | undefined {
    const position = [this.ours, this.theirs]
      .find((side) => side.isLive(root))
      ?.read(root)?.position;
    return position && { at: "", from: position.parent, rank: position.order ?? null };
  }

  /** The nodes that live. Rule 3: every parent's children, derived from the merged positions. */
  nodes(): Map<NodeId, KbNode> {
    const groups = new Map<NodeId, { id: NodeId; order: string | undefined }[]>();
    for (const [id, { position }] of this.living) {
      if (position.parent === null) continue;
      const group = groups.get(position.parent) ?? [];
      group.push({ id, order: position.order });
      groups.set(position.parent, group);
    }
    const nodes = new Map<NodeId, KbNode>();
    for (const [id, { content, updatedAt, position, creation }] of this.living) {
      const children = (groups.get(id) ?? []).toSorted(compareRootOrder).map((c) => c.id);
      const props = {
        ...content.props,
        ...position.was,
        ...(creation === null ? {} : creationProps(creation)),
      };
      const node: KbNode = { ...content, props, updatedAt, children };
      if (position.order !== undefined) node.order = position.order;
      nodes.set(id, node);
    }
    return nodes;
  }
}

/**
 * Merge `ours` and `theirs` against their common ancestor `base`, on the day
 * `today`: what a merge puts in Trash is there since then.
 *
 * The result is always a complete, valid node set, and the conflicting ids are
 * named for a human to reconcile.
 */
export function mergeNodeSets(
  base: readonly KbNode[],
  ours: readonly KbNode[],
  theirs: readonly KbNode[],
  today: LocalDate,
): MergeResult {
  const merge = new NodeMerge(new Side(base), new Side(ours), new Side(theirs));
  merge.decideExistence();
  merge.closeForest();
  merge.settleTrash(formatDay(today));
  // Rule 5: ranks settle as a commit's do.
  const upserts = [...merge.nodes().values()];
  const nodes = rankTx(StoreState.of([]), { upserts, deletes: [] }).upserts;
  return { nodes, conflicts: merge.conflicts.list };
}
