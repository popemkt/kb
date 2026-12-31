/**
 * What a merge promises with Trash in it (DESIGN.md → Merge → Trash in a
 * merge), over random pairs of edits to a random base: nothing one side made
 * or changed is lost unless the rules say so, no work goes into Trash
 * unsaid, both ways round give one node set but where "ours" decides, and a
 * merge made again changes nothing.
 *
 * What the merge did is judged from the four node sets alone, by walks of
 * this file, not by the reading of Trash or of written ids the merge uses.
 */
import { expect, test } from "bun:test";
import fc from "fast-check";
import { canonicalJson, canonicalJsonl } from "../src/canonical.ts";
import { forestError } from "../src/forest.ts";
import { mergeNodeSets, type MergeResult } from "../src/merge.ts";
import { SYSTEM_IDS, type KbNode, type NodeId, type PropValue } from "../src/model.ts";
import { rankTx } from "../src/rank-tx.ts";
import { present } from "../src/present.ts";
import { StoreState } from "../src/store-state.ts";
import { TRASH_FIELDS } from "../src/trash.ts";
import { TxOver } from "../src/tx-over.ts";
import { Clone, REF_FIELD, TRASH, WEAK_FIELD } from "./trash-clone.ts";

const TODAY = { year: 2026, month: 12, day: 27 };
const TODAY_TEXT = "2026-12-27";
const DAYS = ["2026-10-01", "2026-10-02", "2026-11-03"] as const;
/** When the base was last written, and when the clones were: never before it. */
const BASE_STAMPS = ["2026-01-15T00:00:00.000Z"] as const;
const CLONE_STAMPS = ["2026-02-01T00:00:00.000Z", "2026-03-01T00:00:00.000Z"] as const;

type Op =
  | { kind: "edit" | "add" | "move" | "trash" | "restore" | "purge"; at: number; to: number }
  | { kind: "refer"; at: number; to: number; way: number };

const pick = <T>(from: readonly T[], at: number): T => present(from[at % from.length], "a choice");

/** Each way one node names another, and one way that keeps nothing. */
const WAYS: readonly ((id: NodeId) => readonly [NodeId, PropValue])[] = [
  (id) => [REF_FIELD, { t: "ref", v: id }],
  (id) => [id, { t: "str", v: "yes" }],
  (id) => [
    SYSTEM_IDS.queryField,
    { t: "str", v: `[:find ?n :where [?n :f/${REF_FIELD} ?t] [?t :node/id "${id}"]]` },
  ],
  (id) => [WEAK_FIELD, { t: "ref", v: id }],
];

/** One write to `store`, by `who`; nothing when it names no node it can write. */
function write(store: Clone, op: Op, who: string, serial: number): void {
  const ids = store.nodes.map((node) => node.id).filter((id) => id.startsWith("01KN"));
  if (ids.length === 0) return;
  const id = pick(ids.toSorted(), op.at);
  const other = pick(ids.toSorted(), op.to);
  const stamp = pick(who === "B" ? BASE_STAMPS : CLONE_STAMPS, op.to);
  switch (op.kind) {
    case "edit":
      return store.edit(id, `${store.get(id).text} ${who}${serial}`, stamp);
    case "refer": {
      if (op.way === WAYS.length)
        return store.edit(id, `${store.get(id).text} [[${other}]]`, stamp);
      const [field, value] = pick(WAYS, op.way)(other);
      return store.set(id, field, value, stamp);
    }
    case "add":
      return store.add(`01KN${who}${serial}`, "New", op.to % 4 === 0 ? null : id);
    case "move": {
      const parent = op.to % 5 === 0 ? null : other;
      if (parent !== null && store.isUnder(parent, id)) return;
      return store.move(id, parent, op.to % 3 === 0 ? 0 : undefined);
    }
    case "trash":
      return store.trash(id, pick(DAYS, op.to));
    case "restore": {
      const root = store.rootInTrash(id);
      if (root !== undefined) store.restore(root);
      return;
    }
    case "purge":
      // Only what is in Trash is deleted for good, but for the odd write that is older than Trash.
      if (store.rootInTrash(id) !== undefined || op.to % 4 === 0) store.purge(id);
      return;
    default:
      op satisfies never;
  }
}

const plain = fc.record({
  kind: fc.constantFrom("edit", "add", "move", "restore", "purge"),
  at: fc.nat({ max: 60 }),
  to: fc.nat({ max: 60 }),
});
const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 4, arbitrary: plain },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("trash" as const),
      at: fc.nat({ max: 60 }),
      to: fc.nat({ max: 60 }),
    }),
  },
  {
    weight: 2,
    arbitrary: fc.record({
      kind: fc.constant("refer" as const),
      at: fc.nat({ max: 60 }),
      to: fc.nat({ max: 60 }),
      way: fc.nat({ max: WAYS.length }),
    }),
  },
);

const after = (store: Clone, ops: readonly Op[], who: string): Clone =>
  store.with((clone) => ops.forEach((op, serial) => write(clone, op, who, serial)));

/** A base of up to seven nodes, some of it in Trash already, and two clones of it, each written to. */
const scenario = fc
  .tuple(
    fc.array(fc.integer({ min: -1, max: 5 }), { minLength: 2, maxLength: 7 }),
    fc.array(opArb, { maxLength: 4 }),
    fc.array(opArb, { maxLength: 4 }),
    fc.array(opArb, { maxLength: 4 }),
  )
  .map(([parents, before, one, other]) => {
    const bare = new Clone().with((store) =>
      parents.forEach((parent, at) =>
        store.add(`01KN${at}`, `Node ${at}`, parent >= 0 && parent < at ? `01KN${parent}` : null),
      ),
    );
    const base = after(bare, before, "B");
    return { base, ours: after(base, one, "O"), theirs: after(base, other, "T") };
  });

const merge = (base: Clone, ours: Clone, theirs: Clone): MergeResult =>
  mergeNodeSets(base.nodes, ours.nodes, theirs.nodes, TODAY, []);

/** A node set as this file reads it: what it holds, where, and whether that is in Trash. */
class Read {
  readonly nodes: ReadonlyMap<NodeId, KbNode>;
  readonly parents: ReadonlyMap<NodeId, NodeId>;

  constructor(nodes: readonly KbNode[]) {
    this.nodes = new Map(nodes.map((node) => [node.id, node]));
    this.parents = new Map(nodes.flatMap((n) => n.children.map((child) => [child, n.id] as const)));
  }

  has(id: NodeId): boolean {
    return this.nodes.has(id);
  }

  /** `id`, then what is above it. */
  above(id: NodeId): NodeId[] {
    const parent = this.parents.get(id);
    return parent === undefined ? [id] : [id, ...this.above(parent)];
  }

  under(id: NodeId): NodeId[] {
    return [id, ...(this.nodes.get(id)?.children ?? []).flatMap((child) => this.under(child))];
  }

  /** The child of Trash `id` is or is under. */
  root(id: NodeId): NodeId | undefined {
    const path = this.above(id);
    const at = path.indexOf(TRASH);
    return at > 0 ? path[at - 1] : undefined;
  }

  inTrash(id: NodeId): boolean {
    return this.root(id) !== undefined;
  }

  since(id: NodeId): string {
    const [day] = this.nodes.get(this.root(id) ?? "")?.props[SYSTEM_IDS.trashAtField] ?? [];
    return day?.t === "str" ? day.v : "";
  }

  /** What it says: its text and its values, but not where it was. */
  content(id: NodeId): string | undefined {
    const node = this.nodes.get(id);
    if (node === undefined) return undefined;
    const held = Object.entries(node.props).filter(([f]) => !TRASH_FIELDS.includes(f));
    return canonicalJson([node.text, Object.fromEntries(held)]);
  }

  place(id: NodeId): string | undefined {
    const node = this.nodes.get(id);
    if (node === undefined) return undefined;
    const was = TRASH_FIELDS.map((field) => node.props[field] ?? null);
    return canonicalJson([this.parents.get(id) ?? null, node.order ?? null, was]);
  }

  /** Where `node` names `id`: its text, or the field it does it in. */
  names(node: NodeId, id: NodeId): string[] {
    const { text = "", props = {} } = this.nodes.get(node) ?? {};
    const fields = Object.entries(props)
      .filter(([field]) => field !== WEAK_FIELD && field !== SYSTEM_IDS.trashFromField)
      .filter(([field, values]) => field === id || canonicalJson(values).includes(id));
    return [...(text.includes(id) ? ["its text"] : []), ...fields.map(([field]) => field)];
  }
}

interface Judged {
  readonly base: Read;
  readonly sides: readonly (readonly [Read, Read])[];
  readonly merged: Read;
  readonly conflicts: MergeResult["conflicts"];
}

function judged({ base, ours, theirs }: { base: Clone; ours: Clone; theirs: Clone }): Judged {
  const { nodes, conflicts } = merge(base, ours, theirs);
  const [here, there] = [new Read(ours.nodes), new Read(theirs.nodes)];
  return {
    base: new Read(base.nodes),
    sides: [
      [here, there],
      [there, here],
    ],
    merged: new Read(nodes),
    conflicts,
  };
}

/** Whether `side` made `id`, or left it otherwise than `base` has it: in what it holds, its place, or in Trash or not. */
const touched = (base: Read, side: Read, id: NodeId): boolean =>
  side.has(id) &&
  (!base.has(id) ||
    base.content(id) !== side.content(id) ||
    base.place(id) !== side.place(id) ||
    base.inTrash(id) !== side.inTrash(id));

const reported = ({ conflicts }: Judged, id: NodeId, reason?: string): boolean =>
  conflicts.some((c) => c.id === id && (reason === undefined || c.reason === reason));

function holdsOver(
  runs: number,
  holds: (sides: Judged) => void,
  replay?: { seed: number; path: string },
): void {
  fc.assert(
    fc.property(scenario, (stores) => holds(judged(stores))),
    { numRuns: runs, ...replay },
  );
}

test("the result is a store, a root in Trash says where it was, and nothing outside Trash does", () => {
  holdsOver(600, ({ merged }) => {
    const upserts = [...merged.nodes.values()];
    const tx = { upserts, deletes: [] };
    // Not every check of a commit: a merge can leave a reference to a node a side deleted, as a delete can.
    expect(forestError(new TxOver(StoreState.of([]), tx))).toBeNull();
    const settled = rankTx(StoreState.of([]), tx).upserts;
    expect(canonicalJsonl(settled)).toBe(canonicalJsonl(upserts));
    for (const { id, props } of upserts) {
      // A root that went under another in Trash says what it said, until it leaves.
      if (merged.inTrash(id) && merged.root(id) !== id) continue;
      const says = TRASH_FIELDS.some((field) => props[field] !== undefined);
      expect([id, says]).toEqual([id, merged.inTrash(id)]);
    }
  });
});

test("no node one side made or changed is lost, and one that entered or left Trash comes back whole", () => {
  holdsOver(600, ({ base, sides, merged }) => {
    for (const [side, other] of sides)
      for (const id of side.nodes.keys()) {
        if (!touched(base, side, id)) continue;
        expect([id, merged.has(id)]).toEqual([id, true]);
        if (!base.has(id) || base.inTrash(id) === side.inTrash(id) || other.has(id)) continue;
        for (const under of side.under(id))
          expect([under, merged.has(under)]).toEqual([under, true]);
      }
  });
});

test("no value one side changed is lost: only a later edit of the same node takes its place", () => {
  holdsOver(600, (all) => {
    const { base, sides, merged } = all;
    for (const [side, other] of sides)
      for (const id of side.nodes.keys()) {
        if (base.has(id) && base.content(id) === side.content(id)) continue;
        if (merged.content(id) === side.content(id)) continue;
        expect(merged.content(id)).toBe(other.content(id));
        expect(other.content(id)).not.toBe(base.content(id));
        const [mine, its] = [side, other].map((s) => present(s.nodes.get(id), id).updatedAt);
        if (mine === its) expect(reported(all, id, "modified-both-same-stamp")).toBe(true);
        else expect((its ?? "") > (mine ?? "")).toBe(true);
      }
  });
});

test("a node is gone only when one side deleted what the other left alone, and nothing new names it in Trash", () => {
  holdsOver(600, ({ base, sides, merged }) => {
    for (const [side, other] of sides)
      for (const id of side.nodes.keys()) {
        if (merged.has(id)) continue;
        expect(other.has(id)).toBe(false);
        expect(touched(base, side, id)).toBe(false);
        if (!side.inTrash(id)) continue;
        for (const by of merged.nodes.keys())
          expect(merged.names(by, id).filter((way) => !other.names(by, id).includes(way))).toEqual(
            [],
          );
      }
  });
});

function reportsHiddenWork(all: Judged) {
  const { base, sides, merged, conflicts } = all;
  for (const [side, other] of sides)
    for (const id of merged.nodes.keys()) {
      if (!merged.inTrash(id) || !side.has(id) || side.inTrash(id)) continue;
      const edited =
        base.content(id) !== side.content(id) && other.content(id) !== side.content(id);
      const moved = base.place(id) !== side.place(id) && other.place(id) !== side.place(id);
      if (!edited && !moved) continue;
      if (other.inTrash(id)) {
        // A shared edit leaves only the move in dispute. A position conflict
        // covers that move, but it cannot cover a separate edit.
        const positionOnly = !edited && reported(all, id, "modified-both-position");
        expect([id, positionOnly || reported(all, id, "deleted-and-modified")]).toEqual([id, true]);
      } else {
        expect([id, merged.above(id).some((at) => reported(all, at))]).toEqual([id, true]);
      }
    }
  for (const { id, reason } of conflicts)
    if (reason === "deleted-and-modified")
      expect([id, sides.some(([side]) => !side.has(id) || side.inTrash(id))]).toEqual([id, true]);
}

test("work of one side is never put in Trash unsaid, and what is reported was deleted or trashed", () => {
  holdsOver(600, reportsHiddenWork);
});

test("replay a shared edit and conflicting places", () => {
  holdsOver(1, reportsHiddenWork, {
    seed: 1877132134,
    path: "14:3:2:2:2:4:4:4:6:6:9:10:10:10:14:13:18:19:19:18:21:24",
  });
});

test("both rename a note, one trashes it and the other moves it to the top level", () => {
  const id = "01KNOTE";
  const base = new Clone().with((store) => {
    store.add("01KHOME", "Home", null);
    store.add(id, "Note", "01KHOME");
  });
  const ours = base.with((store) => {
    store.edit(id, "Plan");
    store.trash(id, "2026-10-01");
  });
  for (const name of ["Plan", "Draft"]) {
    const theirs = base.with((store) => {
      store.edit(id, name, "2026-03-01T00:00:00.000Z");
      store.move(id, null);
    });
    const all = judged({ base, ours, theirs });
    expect(all.merged.inTrash(id)).toBe(true);
    expect(all.merged.nodes.get(id)?.text).toBe(name);
    const expected: MergeResult["conflicts"] = [{ id, reason: "modified-both-position" }];
    if (name !== "Plan") expected.push({ id, reason: "deleted-and-modified" });
    expect(all.conflicts).toEqual(expected);
    reportsHiddenWork(all);
  }
});

test("a root is in Trash since the later of the two days when both sides had it there, and all in it, else since today", () => {
  holdsOver(600, ({ sides, merged }) => {
    for (const root of merged.nodes.get(TRASH)?.children ?? []) {
      const there = sides.every(
        ([side]) =>
          side.inTrash(root) && merged.under(root).every((id) => !side.has(id) || side.inTrash(id)),
      );
      const days = sides.map(([side]) => side.since(root)).toSorted();
      expect([root, merged.since(root)]).toEqual([root, there ? (days.at(-1) ?? "") : TODAY_TEXT]);
    }
  });
});

test("what is in Trash on both sides is no conflict of place, but for a cycle", () => {
  holdsOver(600, (all) => {
    const { sides, merged } = all;
    const places = all.conflicts.filter(({ reason }) => reason === "modified-both-position");
    for (const { id } of places) {
      if (!sides.every(([side]) => side.inTrash(id))) continue;
      // Ours decides a cycle, so the node is where ours has it and theirs has not.
      const [[ours, theirs] = []] = sides;
      expect(merged.parents.get(id)).toBe(ours?.parents.get(id));
      expect(theirs?.place(id)).not.toBe(ours?.place(id));
    }
  });
});

/** The conflicts whose node is as ours has it, for want of a better reason. */
const OURS_DECIDES: ReadonlySet<string> = new Set([
  "modified-both-position",
  "modified-both-same-stamp",
]);

test("both ways round give one node set, but where ours decides", () => {
  fc.assert(
    fc.property(scenario, ({ base, ours, theirs }) => {
      const [forward, reverse] = [merge(base, ours, theirs), merge(base, theirs, ours)];
      expect(forward.conflicts.length === 0).toBe(reverse.conflicts.length === 0);
      if (forward.conflicts.some(({ reason }) => OURS_DECIDES.has(reason))) return;
      expect(canonicalJsonl(forward.nodes)).toBe(canonicalJsonl(reverse.nodes));
    }),
    { numRuns: 600 },
  );
});

test("a merge made again changes nothing", () => {
  fc.assert(
    fc.property(scenario, ({ base, ours, theirs }) => {
      const result = merge(base, ours, theirs);
      const merged = new Clone(result.nodes);
      const settled = canonicalJsonl(result.nodes);
      // As git asks it: from the side that was merged, which is the ancestor once its commit is in, and from the result.
      for (const [from, here, there] of [
        [theirs, merged, theirs],
        [theirs, theirs, merged],
        [ours, merged, ours],
        [ours, ours, merged],
        [merged, merged, merged],
      ] as const)
        expect(canonicalJsonl(merge(from, here, there).nodes)).toBe(settled);
    }),
    { numRuns: 600 },
  );
});

/** The bytes of `nodes`, but for the days their roots are in Trash since. */
const dayless = (nodes: readonly KbNode[]): string =>
  canonicalJsonl(
    nodes.map((node) => ({ ...node, props: { ...node.props, [SYSTEM_IDS.trashAtField]: [] } })),
  );

test("a side merged with an untouched base is that side, but for the day of what it put in Trash", () => {
  fc.assert(
    fc.property(scenario, ({ base, ours }) => {
      for (const [here, there] of [
        [ours, base],
        [base, ours],
      ] as const) {
        const { nodes, conflicts } = merge(base, here, there);
        expect(conflicts).toEqual([]);
        expect(dayless(nodes)).toBe(dayless(ours.nodes));
      }
      expect(canonicalJsonl(merge(base, ours, ours).nodes)).toBe(canonicalJsonl(ours.nodes));
    }),
    { numRuns: 600 },
  );
});
