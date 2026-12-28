/**
 * A store's kept state is an optimisation, never a source of truth: moved by
 * the transactions a store commits, it answers every question exactly as a
 * state built afresh from the nodes those transactions leave, and rank
 * settling over it — the transaction laid over the stored state — settles
 * exactly as it would over that state already applied. The part it says a
 * transaction can change (`around`) holds all of what that transaction does.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { SYSTEM_IDS, type KbNode, type NodeId } from "../src/model.ts";
import { IndexedNodes } from "../src/node-graph.ts";
import { rankTx } from "../src/rank-tx.ts";
import { StoreState } from "../src/store-state.ts";
import { applyTx, type StoreTx } from "../src/tx.ts";

const AT = "2026-01-01T00:00:00.000Z";

function node(id: NodeId, children: NodeId[], order?: string, text = id): KbNode {
  return {
    id,
    text,
    props: {},
    children,
    ...(order === undefined ? {} : { order }),
    createdAt: AT,
    updatedAt: AT,
  };
}

const TEXTS = ["a", "b", "c"] as const;
const FIELD: KbNode["props"] = { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }] };

/**
 * A forest over `n` nodes: node i's parent is an earlier node or none, some
 * ranked, some fields, their texts shared.
 */
const forestArb = fc
  .array(fc.record({ parent: fc.option(fc.nat()), ranked: fc.boolean(), field: fc.boolean() }), {
    minLength: 1,
    maxLength: 12,
  })
  .map((specs) => {
    const ids = specs.map((_, i) => `n${String(i).padStart(2, "0")}`);
    const children = new Map<NodeId, NodeId[]>(ids.map((id) => [id, []]));
    specs.forEach((spec, i) => {
      if (i === 0 || spec.parent === null) return;
      children.get(ids[spec.parent % i] ?? "")?.push(ids[i] ?? "");
    });
    return specs.map((spec, i) => {
      const id = ids[i] ?? "";
      const order = spec.ranked ? `a${String(i)}` : undefined;
      const made = node(id, children.get(id) ?? [], order, TEXTS[i % TEXTS.length]);
      return spec.field ? { ...made, props: FIELD } : made;
    });
  });

type Step =
  | { kind: "edit"; at: number; text: string; field: boolean }
  | { kind: "add"; under: number | null; serial: number }
  | { kind: "move"; at: number; to: number | null }
  | { kind: "drop"; at: number; tidy: boolean }
  | { kind: "unwrap"; at: number }
  | { kind: "release"; at: number };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({
    kind: fc.constant("edit" as const),
    at: fc.nat(),
    text: fc.constantFrom(...TEXTS),
    field: fc.boolean(),
  }),
  fc.record({ kind: fc.constant("add" as const), under: fc.option(fc.nat()), serial: fc.nat() }),
  fc.record({ kind: fc.constant("move" as const), at: fc.nat(), to: fc.option(fc.nat()) }),
  fc.record({ kind: fc.constant("drop" as const), at: fc.nat(), tidy: fc.boolean() }),
  fc.record({ kind: fc.constant("unwrap" as const), at: fc.nat() }),
  fc.record({ kind: fc.constant("release" as const), at: fc.nat() }),
);

function parentIn(nodes: Map<NodeId, KbNode>, id: NodeId): KbNode | undefined {
  for (const n of nodes.values()) if (n.children.includes(id)) return n;
  return undefined;
}

function within(nodes: Map<NodeId, KbNode>, root: NodeId, id: NodeId): boolean {
  if (root === id) return true;
  return (nodes.get(root)?.children ?? []).some((c) => within(nodes, c, id));
}

const NOTHING: StoreTx = { upserts: [], deletes: [] };

function addTx(nodes: Map<NodeId, KbNode>, under: NodeId | null, serial: number): StoreTx {
  const id = `new${String(serial)}`;
  const parent = under === null ? undefined : nodes.get(under);
  return {
    upserts: [
      node(id, []),
      ...(parent === undefined ? [] : [{ ...parent, children: [...parent.children, id] }]),
    ],
    deletes: [],
  };
}

function moveTx(nodes: Map<NodeId, KbNode>, current: KbNode, to: KbNode | undefined): StoreTx {
  const id = current.id;
  if (to !== undefined && within(nodes, id, to.id)) return NOTHING;
  const from = parentIn(nodes, id);
  const upserts: KbNode[] = [];
  if (from !== undefined)
    upserts.push({ ...from, children: from.children.filter((c) => c !== id) });
  const target = to === undefined ? undefined : (upserts.find((n) => n.id === to.id) ?? to);
  if (target !== undefined) {
    const moved = { ...target, children: [...target.children.filter((c) => c !== id), id] };
    const at = upserts.findIndex((n) => n.id === moved.id);
    if (at >= 0) upserts[at] = moved;
    else upserts.push(moved);
  }
  upserts.push(current);
  return { upserts, deletes: [] };
}

/** A leaf deleted, its parent tidied or left naming it. */
function dropTx(nodes: Map<NodeId, KbNode>, current: KbNode, tidy: boolean): StoreTx {
  if (current.children.length > 0) return NOTHING;
  const from = parentIn(nodes, current.id);
  const tidied =
    tidy && from !== undefined
      ? [{ ...from, children: from.children.filter((c) => c !== current.id) }]
      : [];
  return { upserts: tidied, deletes: [current.id] };
}

/**
 * A node deleted and its children handed to its parent (or the roots),
 * written as they are: their stored parent is the one gone.
 */
function unwrapTx(nodes: Map<NodeId, KbNode>, current: KbNode): StoreTx {
  const upserts = current.children.flatMap((c) => nodes.get(c) ?? []);
  const from = parentIn(nodes, current.id);
  if (from !== undefined) {
    const at = from.children.indexOf(current.id);
    const children = [
      ...from.children.slice(0, at),
      ...current.children,
      ...from.children.slice(at + 1),
    ];
    upserts.push({ ...from, children });
  }
  return { upserts, deletes: [current.id] };
}

/** A parent lets go of a child without the child being written: a root now. */
function releaseTx(current: KbNode): StoreTx {
  const child = current.children[0];
  if (child === undefined) return NOTHING;
  return {
    upserts: [{ ...current, children: current.children.filter((c) => c !== child) }],
    deletes: [],
  };
}

/** A transaction a person could make of `nodes`, keeping it a forest. */
function txOf(nodes: Map<NodeId, KbNode>, step: Step, serial: number): StoreTx {
  const ids = [...nodes.keys()];
  const pick = (i: number) => ids[i % ids.length] ?? "";
  if (step.kind === "add" || ids.length === 0) {
    const under =
      step.kind === "add" && step.under !== null && ids.length > 0 ? pick(step.under) : null;
    return addTx(nodes, under, serial);
  }
  const current = nodes.get(pick(step.at));
  if (current === undefined) return NOTHING;
  switch (step.kind) {
    case "edit":
      return {
        upserts: [{ ...current, text: step.text, props: step.field ? FIELD : {} }],
        deletes: [],
      };
    case "move":
      return moveTx(nodes, current, step.to === null ? undefined : nodes.get(pick(step.to)));
    case "drop":
      return dropTx(nodes, current, step.tidy);
    case "unwrap":
      return unwrapTx(nodes, current);
    case "release":
      return releaseTx(current);
    default:
      return NOTHING;
  }
}

function rootIds(state: StoreState): (NodeId | undefined)[] {
  const roots = state.roots();
  return Array.from({ length: roots.length }, (_, i) => roots.at(i)?.id);
}

const idsOf = (nodes: readonly KbNode[]) => nodes.map((n) => n.id).toSorted();

function sameState(kept: StoreState, fresh: StoreState, ids: Iterable<NodeId>): void {
  expect([...kept.values()].map((n) => n.id).toSorted()).toEqual(
    [...fresh.values()].map((n) => n.id).toSorted(),
  );
  for (const id of ids) {
    expect(kept.get(id)).toEqual(fresh.get(id));
    expect(kept.parentOf(id)).toBe(fresh.parentOf(id));
    expect(idsOf(kept.parentsOf(id))).toEqual(idsOf(fresh.parentsOf(id)));
  }
  expect(rootIds(kept)).toEqual(rootIds(fresh));
  for (const text of TEXTS)
    expect(idsOf(kept.typedNamed(SYSTEM_IDS.field, text))).toEqual(
      idsOf(fresh.typedNamed(SYSTEM_IDS.field, text)),
    );
  expect(idsOf([...kept.holding(SYSTEM_IDS.typeField)])).toEqual(
    idsOf([...fresh.values()].filter((n) => n.props[SYSTEM_IDS.typeField] !== undefined)),
  );
}

/** What `tx` writes, whatever order it names the nodes in: which of two groups is settled first says nothing. */
const written = ({ upserts, deletes }: StoreTx) => ({
  upserts: new Map(upserts.map((n) => [n.id, n])),
  deletes: deletes.toSorted(),
});

/** Whether every child listed is a node, as a commit asks. */
function isWhole(nodes: Map<NodeId, KbNode>): boolean {
  return [...nodes.values()].every((n) => n.children.every((child) => nodes.has(child)));
}

/** A state as it stands now, whole and its `part` alone. */
function sideOf(state: StoreState, part: ReadonlySet<NodeId>) {
  return {
    whole: new Map([...state.values()].map((n) => [n.id, n])),
    graph: IndexedNodes.of(state.values()),
    part: IndexedNodes.of(state.nodesOf(part)),
  };
}

function groupIn(graph: IndexedNodes, parent: NodeId | null): (NodeId | undefined)[] {
  const slots = graph.slots(parent);
  return Array.from({ length: slots.length }, (_, at) => slots.at(at)?.id);
}

describe("StoreState", () => {
  test("moved by commits, it answers as a state built afresh, and settles ranks alike", () => {
    fc.assert(
      fc.property(forestArb, fc.array(stepArb, { maxLength: 8 }), (forest, steps) => {
        const kept = StoreState.of(forest);
        /** Moved alike, and asked nothing until the end. */
        const unasked = StoreState.of(forest);
        let nodes = new Map(forest.map((n) => [n.id, n]));
        steps.forEach((step, serial) => {
          const tx = txOf(nodes, step, serial);
          const applied = rankTx(kept, tx);
          // Laid over the stored state, or applied first: one settlement.
          const settledAfter = rankTx(StoreState.of(applyTx([...nodes.values()], tx).values()), tx);
          expect(written(applied)).toEqual(written(settledAfter));

          kept.apply(applied);
          nodes = applyTx([...nodes.values()], applied);
          const touched = new Set([...nodes.keys(), ...tx.deletes, ...tx.upserts.map((n) => n.id)]);
          sameState(kept, StoreState.of(nodes.values()), touched);
          unasked.apply(applied);
        });
        sameState(unasked, kept, nodes.keys());
      }),
      { numRuns: 400 },
    );
  });

  test("over any set, sound or edited by hand, it answers as a state built afresh after any write", () => {
    const idArb = fc.constantFrom("n1", "n2", "n3", "n4", "n5");
    const anyNode = fc
      .tuple(idArb, fc.array(idArb, { maxLength: 3 }), fc.constantFrom(undefined, "b", "c", "d"))
      .map(([id, children, order]) => node(id, children, order));
    const anyTx = fc.record({
      upserts: fc.array(anyNode, { maxLength: 3 }),
      deletes: fc.array(idArb, { maxLength: 2 }),
    });
    fc.assert(
      fc.property(
        fc.uniqueArray(anyNode, { selector: (n) => n.id }),
        fc.array(fc.tuple(anyTx, fc.boolean()), { maxLength: 6 }),
        (start, writes) => {
          const kept = StoreState.of(start);
          let nodes = start;
          for (const [tx, ask] of writes) {
            kept.apply(tx);
            nodes = [...applyTx(nodes, tx).values()];
            if (!ask) continue;
            const fresh = StoreState.of(nodes);
            const ids = ["n1", "n2", "n3", "n4", "n5"];
            expect(kept.isForest).toBe(fresh.isForest);
            sameState(kept, fresh, ids);
            for (const parent of [null, ...ids])
              expect(kept.isRanked(parent)).toBe(fresh.isRanked(parent));
          }
        },
      ),
      { numRuns: 2000 },
    );
  });

  test("parentsOf names every node that lists a child, in a set edited by hand too", () => {
    const state = StoreState.of([node("p", ["c", "gone"]), node("q", ["c"]), node("c", [])]);
    expect(idsOf(state.parentsOf("c"))).toEqual(["p", "q"]);
    expect(idsOf(state.parentsOf("gone"))).toEqual(["p"]);
    expect(state.parentsOf("p")).toEqual([]);
    state.apply({ upserts: [node("q", []), node("p", ["c"])], deletes: [] });
    expect(idsOf(state.parentsOf("c"))).toEqual(["p"]);
  });

  test("a node one transaction writes twice is what it writes last", () => {
    const state = StoreState.of([node("p", ["c"]), node("q", []), node("c", [])]);
    expect(state.parentOf("c")).toBe("p");
    state.apply({ upserts: [node("q", ["c"]), node("q", [])], deletes: [] });
    expect(state.parentOf("c")).toBe("p");
    expect(rootIds(state)).toEqual(["p", "q"]);
  });

  test("the part a transaction can change is all of what it does", () => {
    fc.assert(
      fc.property(forestArb, fc.array(stepArb, { maxLength: 8 }), (forest, steps) => {
        const state = StoreState.of(forest);
        steps.forEach((step, serial) => {
          const nodes = new Map([...state.values()].map((n) => [n.id, n]));
          const tx = rankTx(state, txOf(nodes, step, serial));
          // A commit refuses a list that names a node it deletes.
          if (!isWhole(applyTx([...nodes.values()], tx))) return;

          const part = state.around(tx);
          const sides = [sideOf(state, part)];
          state.apply(tx);
          sides.push(sideOf(state, part));
          const [was, is] = sides;
          if (was === undefined || is === undefined) return;

          for (const id of new Set([...was.whole.keys(), ...is.whole.keys()])) {
            if (!part.has(id)) expect(is.whole.get(id)).toBe(was.whole.get(id));
            for (const side of sides) {
              if (part.has(id)) expect(side.part.parentOf(id)).toBe(side.graph.parentOf(id));
            }
          }
          for (const parent of [null, ...was.whole.keys(), ...is.whole.keys()]) {
            const [before, after] = [groupIn(was.graph, parent), groupIn(is.graph, parent)];
            if (before.join() === after.join()) continue;
            expect(groupIn(was.part, parent)).toEqual(before);
            expect(groupIn(is.part, parent)).toEqual(after);
          }
        });
      }),
      { numRuns: 400 },
    );
  });

  test("a row's part is its own group, and the roots are in it only when one of them moves", () => {
    const state = StoreState.of([
      node("r", ["p", "x"], "a1"),
      node("p", ["a"]),
      node("a", []),
      node("x", ["y"]),
      node("y", []),
      node("s", [], "a2"),
    ]);
    const around = (upserts: KbNode[], deletes: NodeId[] = []): NodeId[] =>
      [...state.around({ upserts, deletes })].toSorted();
    expect(around([node("a", [], undefined, "typed")])).toEqual(["a", "p", "r"]);
    expect(around([node("p", ["a", "n"]), node("n", [])])).toEqual(["a", "n", "p", "r"]);
    expect(around([node("s", [], "a2", "typed")])).toEqual(["s"]);
    expect(around([node("s", [], "a0")])).toEqual(["r", "s"]);
    expect(around([node("p", [])])).toEqual(["a", "p", "r", "s"]);
    expect(around([node("p", [])], ["a"])).toEqual(["a", "p", "r"]);
  });
});
