/**
 * The two readings of being in Trash, up from one node (`trashRootOf`) and
 * down for every node at once (`trashedIn`), say the same of every node, and
 * it is what a naive reading says: over any outline, one with cycles and
 * children that are gone included, and before and after a node is moved in
 * or out.
 */
import { expect, test } from "bun:test";
import fc from "fast-check";
import type { KbNode, NodeId } from "../src/model.ts";
import { SYSTEM_IDS } from "../src/model.ts";
import { StoreState } from "../src/store-state.ts";
import { trashRootOf, trashedIn } from "../src/trash.ts";
import { TxOver } from "../src/tx-over.ts";
import { applyTx, type StoreTx } from "../src/tx.ts";

const IDS: readonly NodeId[] = [SYSTEM_IDS.trash, ...Array.from({ length: 9 }, (_, i) => `n${i}`)];
const nodeOf = (id: NodeId, children: readonly NodeId[]): KbNode => ({
  id,
  text: id,
  props: {},
  children: [...children],
  createdAt: "",
  updatedAt: "",
});

/** Any outline: each node under any one node, itself and one of its own included, or at the top. */
const outlineArb = fc
  .record({
    parents: fc.array(fc.option(fc.constantFrom(...IDS)), {
      minLength: IDS.length,
      maxLength: IDS.length,
    }),
    // Listed, and no node of the set.
    gone: fc.constantFrom(...IDS),
  })
  .map(({ parents, gone }) =>
    IDS.map((id) =>
      nodeOf(id, [
        ...IDS.filter((_, at) => parents[at] === id),
        ...(gone === id ? ["missing"] : []),
      ]),
    ),
  );

/** `id` under `to`, or at the top: what a move writes. */
function moved(nodes: readonly KbNode[], id: NodeId, to: NodeId | null): StoreTx {
  const upserts = nodes.flatMap((node) => {
    const rest = node.children.filter((child) => child !== id);
    const children = node.id === to ? [...rest, id] : rest;
    return children.length === node.children.length && node.id !== to
      ? []
      : [nodeOf(node.id, children)];
  });
  return { upserts, deletes: [] };
}

/** Each node in Trash with its root, spread from the children of Trash until nothing more is reached. */
function naive(nodes: readonly KbNode[]): Map<NodeId, NodeId> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const roots = byId.get(SYSTEM_IDS.trash)?.children ?? [];
  const found = new Map(roots.filter((id) => byId.has(id)).map((id) => [id, id]));
  found.delete(SYSTEM_IDS.trash);
  for (let size = -1; size !== found.size;) {
    size = found.size;
    for (const [id, root] of found)
      for (const child of byId.get(id)?.children ?? [])
        if (byId.has(child) && !found.has(child) && child !== SYSTEM_IDS.trash)
          found.set(child, root);
  }
  return found;
}

test("both readings of being in Trash agree with a naive one, before and after a move", () => {
  fc.assert(
    fc.property(
      outlineArb,
      fc.constantFrom(...IDS),
      fc.option(fc.constantFrom(...IDS)),
      (nodes, id, to) => {
        const state = StoreState.of(nodes);
        const tx = moved(nodes, id, to);
        const readings = [
          { graph: state, expected: naive(nodes) },
          { graph: new TxOver(state, tx), expected: naive([...applyTx(nodes, tx).values()]) },
        ];
        for (const { graph, expected } of readings) {
          expect(Object.fromEntries(trashedIn(graph))).toEqual(Object.fromEntries(expected));
          for (const each of IDS) expect(trashRootOf(graph, each)).toBe(expected.get(each));
        }
      },
    ),
    { numRuns: 2_000 },
  );
});
