/**
 * What is said of Trash is what a naive reading of the whole graph says.
 *
 * - The two readings of being in Trash, up from one node (`trashRootOf`) and
 *   down for every node at once (`trashedIn`), say the same of every node:
 *   over any outline, one with cycles and children that are gone included,
 *   and before and after a node is moved in or out.
 * - What a write takes there (`removedBy`), and what the commit says of a node
 *   that goes there or leaves (`provenancesOf`), over any write from one
 *   outline to another: many nodes moved, added, edited and deleted at once.
 */
import { expect, spyOn, test } from "bun:test";
import { Effect } from "effect";
import fc from "fast-check";
import { present } from "../src/present.ts";
import { formatDay } from "../src/local-date.ts";
import type { KbNode, NodeId, PropValue } from "../src/model.ts";
import { currentLocalDate, SYSTEM_IDS } from "../src/model.ts";
import { StoreState } from "../src/store-state.ts";
import { removedBy } from "../src/trash-write.ts";
import { TRASH_FIELDS, trashProvenanceOf, trashRootOf, trashedIn } from "../src/trash.ts";
import { TxOver } from "../src/tx-over.ts";
import { applyTx, type StoreTx } from "../src/tx.ts";
import { withSaid } from "./trash-clone.ts";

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

/** What a node holds: its text, its rank, and values that say it was in Trash, as a hand edit or an older write left them. */
interface Held {
  readonly text: string;
  readonly order: string;
  readonly said: readonly boolean[];
}
const heldArb: fc.Arbitrary<Held> = fc.record({
  text: fc.constantFrom("one", "two"),
  order: fc.constantFrom("a", "m", "z"),
  said: fc.tuple(fc.boolean(), fc.boolean(), fc.boolean()),
});

const LONG_AGO = "2001-02-03";
const SAID: readonly KbNode["props"][] = [
  { [SYSTEM_IDS.trashAtField]: [{ t: "str", v: LONG_AGO }] },
  { [SYSTEM_IDS.trashFromField]: [{ t: "ref", v: "n-said" }] },
  { [SYSTEM_IDS.trashRankField]: [{ t: "str", v: "said" }] },
];

/** What {@link forestOf} makes a forest of. */
interface Plan {
  readonly order: readonly NodeId[];
  readonly parents: readonly (number | null)[];
  readonly held: readonly Held[];
  readonly gone: readonly NodeId[];
}

const every = { minLength: IDS.length, maxLength: IDS.length };
const parentArb = fc.option(fc.nat(), { freq: 5 });
const planArb: fc.Arbitrary<Plan> = fc.record({
  order: fc.shuffledSubarray([...IDS], every),
  parents: fc.array(parentArb, every),
  held: fc.array(heldArb, every),
  // A store of an older kb holds no `sys.trash`.
  gone: fc
    .tuple(fc.subarray(IDS.slice(1), { maxLength: 4 }), fc.nat(5))
    .map(([ids, older]) => (older === 0 ? [SYSTEM_IDS.trash, ...ids] : ids)),
});

/** A forest of some of {@link IDS}: each node under one that comes before it in the plan's order, or at the top. */
function forestOf({ order, parents, held, gone }: Plan): Map<NodeId, KbNode> {
  const there = order.filter((id) => !gone.includes(id));
  const children = new Map<NodeId, NodeId[]>(there.map((id) => [id, []]));
  for (const [at, id] of there.entries()) {
    const pick = parents[at];
    if (at === 0 || pick === undefined || pick === null) continue;
    // Half of what is placed goes to Trash, or nearly nothing would.
    const above = there.slice(0, at);
    const inTrash = above.includes(SYSTEM_IDS.trash) && pick % 2 === 0;
    const under = inTrash ? SYSTEM_IDS.trash : above[pick % at];
    if (under !== undefined) children.get(under)?.push(id);
  }
  return new Map(
    there.map((id) => {
      const { text, order: rank, said } = present(held[IDS.indexOf(id)], "each id holds something");
      const props: KbNode["props"] = { "f.own": [{ t: "str", v: text }] };
      for (const [at, value] of SAID.entries()) if (said[at] === true) Object.assign(props, value);
      return [id, { ...nodeOf(id, children.get(id) ?? []), text, order: rank, props }];
    }),
  );
}

/** Two forests, one write apart: any two, or one with a node gone or a few in another place, and nothing else changed. */
const writeArb: fc.Arbitrary<readonly [Map<NodeId, KbNode>, Map<NodeId, KbNode>]> = fc
  .oneof(
    fc.tuple(planArb, planArb),
    fc
      .tuple(
        planArb,
        fc.array(fc.tuple(fc.nat(IDS.length - 1), parentArb), { minLength: 1, maxLength: 2 }),
        fc.option(fc.constantFrom(...IDS)),
      )
      .map(([plan, places, deleted]): [Plan, Plan] => {
        if (deleted !== null) return [plan, { ...plan, gone: [...plan.gone, deleted] }];
        const placed = new Map(places);
        const parents = plan.parents.map(
          (was, at) => placed.get(at) ?? (placed.has(at) ? null : was),
        );
        return [plan, { ...plan, parents }];
      }),
  )
  .map(([from, to]) => [forestOf(from), forestOf(to)]);

const same = (a: KbNode | undefined, b: KbNode | undefined) =>
  JSON.stringify(a) === JSON.stringify(b);

/** The write that leaves `to` where `from` was, naming no node it leaves alone. */
const between = (from: ReadonlyMap<NodeId, KbNode>, to: ReadonlyMap<NodeId, KbNode>): StoreTx => ({
  upserts: [...to.values()].filter((node) => !same(from.get(node.id), node)),
  deletes: [...from.keys()].filter((id) => !to.has(id)),
});

const parentIn = (nodes: ReadonlyMap<NodeId, KbNode>, id: NodeId): NodeId | null =>
  [...nodes.values()].find((node) => node.children.includes(id))?.id ?? null;

const saidOf = (node: KbNode | undefined): (PropValue[] | null)[] =>
  TRASH_FIELDS.map((field) => node?.props[field] ?? null);

/** `node` less what it says of where it was. */
const besidesPlace = (node: KbNode | undefined) => ({
  ...node,
  props: Object.entries(node?.props ?? {}).filter(([field]) => !TRASH_FIELDS.includes(field)),
});

test("a write removes what it deletes, and what was elsewhere and is in Trash after it", () => {
  let taken = 0;
  fc.assert(
    fc.property(writeArb, ([from, to]) => {
      const tx = between(from, to);
      const was = naive([...from.values()]);
      const expected = [...naive([...to.values()]).keys()].filter(
        (id) => from.has(id) && !was.has(id),
      );
      taken += expected.length;
      const removed = removedBy(tx, StoreState.of([...from.values()]));
      expect([...removed].toSorted()).toEqual([...tx.deletes, ...expected].toSorted());
    }),
    { numRuns: 1_000 },
  );
  expect(taken).toBeGreaterThan(300);
});

test("a commit says where a new root was, clears it on every node that leaves, and writes nothing else", async () => {
  const seen = { entered: 0, carried: 0, left: 0 };
  const today = formatDay(await Effect.runPromise(currentLocalDate));
  fc.assert(
    fc.property(writeArb, ([from, to]) => {
      const tx = between(from, to);
      const before = StoreState.of([...from.values()]);
      const written = Effect.runSync(withSaid(tx, before));
      expect(written.deletes).toEqual(tx.deletes);
      const after = applyTx([...from.values()], written);
      const was = naive([...from.values()]);
      const is = naive([...to.values()]);
      for (const [id, asked] of to) {
        const node = after.get(id);
        const root = is.get(id) === id && !was.has(id);
        const left = was.has(id) && !is.has(id);
        if (root && from.has(id)) {
          seen.entered += 1;
          expect(trashProvenanceOf(node)).toEqual({
            at: today,
            from: parentIn(from, id),
            rank: from.get(id)?.order ?? null,
          });
        } else if (root) {
          seen.carried += 1;
          const [, carriedFrom = null, carriedRank = null] = saidOf(asked);
          expect(saidOf(node)).toEqual([[{ t: "str", v: today }], carriedFrom, carriedRank]);
        } else if (left) {
          seen.left += 1;
          expect(saidOf(node)).toEqual([null, null, null]);
        } else expect(node).toEqual(asked);
        // Whatever else the node holds is as the write left it.
        expect(besidesPlace(node)).toEqual(besidesPlace(asked));
      }
      // Asked again of what it wrote, it has nothing to add.
      expect(Effect.runSync(withSaid(written, before))).toEqual(written);
    }),
    { numRuns: 1_000 },
  );
  for (const count of Object.values(seen)) expect(count).toBeGreaterThan(100);
});

test("a write elsewhere is given back as it is, whatever is in Trash", () => {
  fc.assert(
    fc.property(writeArb, ([from, to]) => {
      const was = naive([...from.values()]);
      const tx = between(from, to);
      const named = [...tx.deletes, ...tx.upserts.map(({ id }) => id)];
      fc.pre(!named.some((id) => id === SYSTEM_IDS.trash || was.has(id)));
      const before = StoreState.of([...from.values()]);
      expect(Effect.runSync(withSaid(tx, before))).toBe(tx);
      expect(removedBy(tx, before)).toBe(tx.deletes);
    }),
    { numRuns: 500 },
  );
});

test("a write elsewhere passes each node once, however many it names under one another", () => {
  const ids = Array.from({ length: 300 }, (_, at): NodeId => `n-deep-${at}`);
  /** Each over the next and a leaf of its own, the leaf before it or after. */
  const chain = (leafFirst: boolean) =>
    ids.map((id, at) => {
      const under = [...ids.slice(at + 1, at + 2), `${id}-leaf`];
      return nodeOf(id, leafFirst ? under.toReversed() : under);
    });
  const before = StoreState.of([
    nodeOf(SYSTEM_IDS.trash, ["n-old"]),
    nodeOf("n-old", []),
    ...chain(false),
    ...ids.map((id) => nodeOf(`${id}-leaf`, [])),
  ]);
  const steps = spyOn(before, "parentOf");
  const reordered: StoreTx = { upserts: chain(true).toReversed(), deletes: [] };
  expect(removedBy(reordered, before)).toBe(reordered.deletes);
  // The deepest climbs to the top; the last one's list holds its leaf alone, and did not change.
  expect(steps.mock.calls.length).toBe(ids.length - 1);

  // One that changes no list moves nothing, and asks nothing of where a node stands.
  steps.mockClear();
  const edits: StoreTx = {
    upserts: chain(false).map((node) => ({ ...node, text: "edited" })),
    deletes: [],
  };
  expect(removedBy(edits, before)).toBe(edits.deletes);
  expect(Effect.runSync(withSaid(edits, before))).toBe(edits);
  expect(steps).not.toHaveBeenCalled();
});
