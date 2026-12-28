/**
 * Whether a transaction leaves the outline a forest is asked of what the
 * transaction reaches (`forestError`), and the answer is the one a naive
 * reading of the whole node set gives, for any transaction over any set,
 * whether the state was read whole or carried there by the transactions
 * before it.
 */
import { expect, test } from "bun:test";
import fc from "fast-check";
import { forestError, keepsForest } from "../src/forest.ts";
import type { KbNode, NodeId } from "../src/model.ts";
import { StoreState } from "../src/store-state.ts";
import { TxOver } from "../src/tx-over.ts";
import { applyTx, type StoreTx } from "../src/tx.ts";

const idArb = fc.constantFrom(...Array.from({ length: 8 }, (_, i) => `n${i}`));

const nodeOf = (id: NodeId, children: readonly NodeId[]): KbNode => ({
  id,
  text: id,
  props: {},
  children: [...children],
  createdAt: "",
  updatedAt: "",
});

/** A forest: each node's parent, when it has one, comes before it. */
const forestArb = fc.array(fc.option(fc.nat(7)), { minLength: 1, maxLength: 8 }).map((parents) =>
  parents.map((_, at) =>
    nodeOf(
      `n${at}`,
      parents.flatMap((parent, i) =>
        i > 0 && parent !== null && parent % i === at ? [`n${i}`] : [],
      ),
    ),
  ),
);

/** Any write, or one a person makes (a move, a subtree deleted), which mostly keeps a forest. */
type Write = (nodes: ReadonlyMap<NodeId, KbNode>) => StoreTx;
const without = (node: KbNode, child: NodeId) =>
  nodeOf(
    node.id,
    node.children.filter((id) => id !== child),
  );
const writeArb: fc.Arbitrary<Write> = fc.oneof(
  fc
    .record({
      upserts: fc.array(
        fc.tuple(idArb, fc.array(idArb, { maxLength: 3 })).map(([id, c]) => nodeOf(id, c)),
        { maxLength: 3 },
      ),
      deletes: fc.array(idArb, { maxLength: 2 }),
    })
    .map((tx) => () => tx),
  fc.tuple(idArb, fc.option(idArb)).map(
    ([id, to]): Write =>
      (nodes) => {
        const from = [...nodes.values()].find((n) => n.children.includes(id));
        const left = from === undefined ? [] : [without(from, id)];
        const target = left.find((n) => n.id === to) ?? nodes.get(to ?? "");
        if (target === undefined) return { upserts: left, deletes: subtree(nodes, id) };
        const joined = nodeOf(target.id, [...target.children, id]);
        return { upserts: [...left.filter((n) => n.id !== to), joined], deletes: [] };
      },
  ),
);

/** `id` and all under it, in a set that may hold a cycle. */
function subtree(nodes: ReadonlyMap<NodeId, KbNode>, id: NodeId): NodeId[] {
  const found = new Set([id]);
  for (const at of found) for (const child of nodes.get(at)?.children ?? []) found.add(child);
  return [...found];
}

/** Every child exists and is listed once, no node is above itself, and none outlives its subtree but one the write writes. */
function isForest(nodes: ReadonlyMap<NodeId, KbNode>, before: StoreState, tx: StoreTx): boolean {
  const listed = [...nodes.values()].flatMap((n) => n.children);
  if (listed.some((id) => !nodes.has(id)) || new Set(listed).size !== listed.length) return false;
  const parentOf = new Map(
    [...nodes.values()].flatMap((n) => n.children.map((child) => [child, n.id] as const)),
  );
  for (const start of nodes.keys()) {
    let at: NodeId | undefined = start;
    for (let steps = 0; at !== undefined; steps++) {
      if (steps > nodes.size) return false;
      at = parentOf.get(at);
    }
  }
  const held = new Map([...before.values()].map((n) => [n.id, n]));
  const said = new Set([...tx.deletes, ...tx.upserts.map(({ id }) => id)]);
  return tx.deletes
    .flatMap((id) => subtree(held, id).slice(1))
    .every((id) => said.has(id) || !nodes.has(id) || parentOf.has(id));
}

/** Commits each write that leaves a forest, and asks about every one over a fresh state and a carried one. */
function commitsAgree(
  nodes: KbNode[],
  writes: readonly Write[],
  asked: (next: TxOver, keeps: boolean) => void,
): void {
  let held = nodes;
  const carried = StoreState.of(nodes);
  for (const write of writes) {
    const tx = write(new Map(held.map((n) => [n.id, n])));
    const fresh = StoreState.of(held);
    const next = applyTx(held, tx);
    const keeps = isForest(next, fresh, tx);
    for (const state of [fresh, carried]) asked(new TxOver(state, tx), keeps);
    expect([...new TxOver(fresh, tx).values()]).toEqual([...next.values()]);
    if (!keeps) continue;
    carried.apply(tx);
    held = [...next.values()];
    expect(carried.isForest).toBe(true);
  }
}

const RUNS = { numRuns: Number(process.env.RUNS ?? 2000) };

test("a transaction over a forest leaves one when a naive reading of the whole says so", () => {
  fc.assert(
    fc.property(forestArb, fc.array(writeArb, { minLength: 1, maxLength: 8 }), (nodes, writes) => {
      commitsAgree(nodes, writes, (next, keeps) => {
        expect(keepsForest(next)).toBe(keeps);
        expect(forestError(next) === null).toBe(keeps);
      });
    }),
    RUNS,
  );
});

test("over a set that is no forest, a transaction is refused unless it mends it", () => {
  const anySet = fc
    .array(fc.array(idArb, { maxLength: 3 }), { minLength: 1, maxLength: 8 })
    .map((lists) => lists.map((children, i) => nodeOf(`n${i}`, children)));
  fc.assert(
    fc.property(anySet, writeArb, (nodes, write) => {
      const none = { upserts: [], deletes: [] };
      const held = new Map(nodes.map((n) => [n.id, n]));
      const state = StoreState.of(nodes);
      expect(state.isForest).toBe(isForest(held, state, none));
      const tx = write(held);
      const keeps = isForest(applyTx(nodes, tx), state, tx);
      expect(forestError(new TxOver(state, tx)) === null).toBe(keeps);
    }),
    RUNS,
  );
});
