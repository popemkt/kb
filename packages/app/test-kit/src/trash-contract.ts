/**
 * What a move into Trash and out of it is, over every store backend
 * (DESIGN.md → Removal). What a node says of where it was is the commit's, so
 * it holds whoever writes and however: an action, a batch, a merge of two
 * nodes or a raw transaction. Where a restore puts a node, what is listed, and
 * that no place kb chooses is in Trash, is each asked of the actions.
 */
import { describe, expect, test } from "bun:test";
import { Clock, Effect, Predicate, type Scope } from "effect";
import fc from "fast-check";
import {
  CurrentCall,
  onWire,
  type ActionInvocation,
  type ActionReceipt,
  type RunningCall,
} from "@kb/contracts";
import {
  LOCK_KEEPS_OPTION_IDS,
  SYSTEM_IDS,
  TRASH_FIELDS,
  extensionNodeId,
  present,
  siblingSlots,
  trashRootOf,
  trashedIn,
  type DomainError,
  type KbNode,
  type NodeId,
  type PropValue,
  type StoreTx,
} from "@kb/model";
import {
  nodeRestoreDef,
  persistEffect,
  reloadEffect,
  storeBackupDef,
  trashListDef,
} from "@kb/operations";
import { IN_PROCESS_WIRE, invokeReceiptEffect, kbRuntimeLayer } from "@kb/runtime";
import { isSeedChoiceId } from "@kb/seed";
import {
  CONTRACT_AT as AT,
  backendRoot,
  openSession,
  plainNode,
  type StoreFactory,
} from "./store-session.ts";

const { trash, trashAtField, trashFromField, trashRankField } = SYSTEM_IDS;

/** The day every commit here is made on, by a clock that stands still, and one long before it. */
const [TODAY, LONG_AGO] = ["2026-03-04", "2001-02-03"];
const NOON = Date.parse(`${TODAY}T12:00:00.000Z`);
const stillClock: Clock.Clock = {
  currentTimeMillisUnsafe: () => NOON,
  currentTimeMillis: Effect.succeed(NOON),
  currentTimeNanosUnsafe: () => BigInt(NOON) * 1_000_000n,
  currentTimeNanos: Effect.succeed(BigInt(NOON) * 1_000_000n),
  monotonicTimeNanosUnsafe: () => BigInt(NOON) * 1_000_000n,
  monotonicTimeNanos: Effect.succeed(BigInt(NOON) * 1_000_000n),
  sleep: () => Effect.void,
};

type PersistOptions = NonNullable<Parameters<typeof persistEffect>[2]>;

const str = (v: string): PropValue => ({ t: "str", v });
const ref = (v: NodeId): PropValue => ({ t: "ref", v });

/** What a node says of where it was: the day, the parent and the rank, each null where it says none. */
type Said = readonly [at: string | null, from: NodeId | null, rank: string | null];
const NOTHING: Said = [null, null, null];
const saidOf = (node: Pick<KbNode, "props"> | undefined): Said => {
  const [at, from, rank] = TRASH_FIELDS.map((field) => {
    const [value] = node?.props[field] ?? [];
    return value?.t === "str" || value?.t === "ref" ? value.v : null;
  });
  return [at ?? null, from ?? null, rank ?? null];
};
/** The values that say it. */
const saying = ([at, from, rank]: Said): KbNode["props"] => ({
  ...(at === null ? {} : { [trashAtField]: [str(at)] }),
  ...(from === null ? {} : { [trashFromField]: [ref(from)] }),
  ...(rank === null ? {} : { [trashRankField]: [str(rank)] }),
});

/** A session over a fresh store of the backend, and what the properties ask of it. */
const openedTrash = Effect.fn("trashContract.opened")(function* (makeStore: StoreFactory) {
  const root = yield* backendRoot(makeStore);
  const ctx = yield* Effect.acquireRelease(
    openSession(root),
    (session) => session.store.closeEffect,
  );
  const nodeOf = (id: NodeId) => ctx.index.stored.get(id);
  const parentOf = (id: NodeId): NodeId | null => ctx.index.stored.parentOf(id) ?? null;
  /** The nodes as another process reads them from the store. */
  const stored = Effect.gen(function* () {
    const nodes = yield* makeStore(root).loadEffect;
    return new Map(nodes.map((node) => [node.id, node]));
  });
  const call = (invocation: Pick<ActionInvocation, "id" | "input"> & Partial<ActionInvocation>) =>
    invokeReceiptEffect(ctx, onWire(IN_PROCESS_WIRE, invocation)).pipe(
      Effect.provide(kbRuntimeLayer(ctx)),
    );
  /** Commit `tx` as a caller of the commit does, inside `running` where one is given. */
  const write = (tx: StoreTx, options: PersistOptions = {}, running: RunningCall | null = null) =>
    persistEffect(ctx, tx, options).pipe(
      Effect.provideService(CurrentCall, running),
      Effect.provide(kbRuntimeLayer(ctx)),
    );
  /** Put nodes in the store as a hand edit or an older kb leaves them: no step of a commit runs. */
  const plant = Effect.fn("trashContract.plant")(function* (tx: StoreTx) {
    yield* ctx.store.commitEffect(tx, { at: AT });
    yield* reloadEffect(ctx).pipe(Effect.provide(kbRuntimeLayer(ctx)));
  });
  /**
   * `id` under `to`, or at the top level for null: the lists it leaves and
   * joins, and the node only where it is written `own` values with the move.
   */
  const movedTx = (id: NodeId, to: NodeId | null, own: KbNode["props"] = {}): StoreTx => {
    const node = present(nodeOf(id), id);
    const from = parentOf(id);
    const upserts = new Map<NodeId, KbNode>();
    if (Object.keys(own).length > 0) upserts.set(id, { ...node, props: { ...node.props, ...own } });
    if (from !== null) {
      const list = present(nodeOf(from), from);
      upserts.set(from, { ...list, children: list.children.filter((child) => child !== id) });
    }
    if (to !== null) {
      const list = upserts.get(to) ?? present(nodeOf(to), to);
      upserts.set(to, { ...list, children: [...list.children, id] });
    }
    return { upserts: [...upserts.values()], deletes: [] };
  };
  return { ctx, nodeOf, parentOf, stored, call, write, plant, movedTx };
});
type World = Effect.Success<ReturnType<typeof openedTrash>>;

/** What a property asks of a world, and of `another` over the same backend where it compares two. */
type Property = (
  world: World,
  another: ReturnType<typeof openedTrash>,
) => Effect.Effect<void, DomainError, Scope.Scope>;

const holding = (makeStore: StoreFactory, property: Property): Promise<void> => {
  const opened = openedTrash(makeStore);
  return Effect.runPromise(
    Effect.scoped(Effect.flatMap(opened, (world) => property(world, opened))).pipe(
      Effect.provideService(Clock.Clock, stillClock),
    ),
  );
};

function succeeded(receipt: ActionReceipt): unknown {
  if (receipt.status !== "succeeded") throw new Error(JSON.stringify(receipt));
  return receipt.output;
}

/**
 * What the rows below start from, each named by `run`: a list at the top level
 * with a tree under it, a row beside it, and two trees in Trash, one of them
 * holding a row that was a root itself before it went under it.
 */
function outline(run: string) {
  const id = (name: string): NodeId => `n-${name}-${run}`;
  const said = {
    old: [LONG_AGO, id("list"), "old"],
    nested: [LONG_AGO, id("row"), "nested"],
    other: [LONG_AGO, null, null],
  } satisfies Record<string, Said>;
  const node = (name: string, children: string[] = [], props: KbNode["props"] = {}): KbNode => ({
    ...plainNode(id(name), name),
    children: children.map(id),
    props,
  });
  return {
    id,
    said,
    roots: ["old", "other"].map(id),
    nodes: [
      node("list", ["first", "row", "last"]),
      node("first"),
      node("row", ["under"]),
      node("under", ["leaf"]),
      node("leaf"),
      node("last"),
      node("top", ["held"]),
      node("held"),
      node("old", ["nested", "plain"], saying(said.old)),
      node("nested", ["deep"], saying(said.nested)),
      node("deep"),
      node("plain"),
      node("other", [], saying(said.other)),
    ],
  };
}
const NAMES = outline("").nodes.map(({ text }) => text);

/** Plant the outline of `run`, its roots in Trash after those there. */
const planted = Effect.fn("trashContract.planted")(function* (world: World, run: string) {
  const start = outline(run);
  const place = present(world.nodeOf(trash), "a store holds Trash");
  const list = { ...place, children: [...place.children, ...start.roots] };
  yield* world.plant({ upserts: [...start.nodes, list], deletes: [] });
  // Every group has its ranks, as a store that was written to has.
  yield* world.write({
    upserts: start.nodes.map((n) => present(world.nodeOf(n.id), n.id)),
    deletes: [],
  });
  return start;
});

/** A row of the table in DESIGN.md → Removal: what moves where, and what each node it changes then says. */
interface Move {
  readonly title: string;
  readonly moves: string;
  /** The node it goes under: one of the outline, Trash, or the top level. */
  readonly to: string | null;
  /** The nodes that say something else after it; `rank` is the one the node had. */
  readonly says: (rank: string, id: (name: string) => NodeId) => Readonly<Record<string, Said>>;
}
const MOVES: readonly Move[] = [
  {
    title: "a row into Trash says where it was, and what is under it nothing",
    moves: "row",
    to: trash,
    says: (rank, id) => ({ row: [TODAY, id("list"), rank] }),
  },
  {
    title: "a node of the top level into Trash says it had no parent",
    moves: "top",
    to: trash,
    says: (rank) => ({ top: [TODAY, null, rank] }),
  },
  { title: "a row deeper into Trash says nothing", moves: "row", to: "deep", says: () => ({}) },
  {
    title: "a root under another says what it said",
    moves: "other",
    to: "plain",
    says: () => ({}),
  },
  {
    title: "a row in Trash made a root says what it said",
    moves: "nested",
    to: trash,
    says: () => ({}),
  },
  {
    title: "a root out of Trash says nothing, nor does what leaves with it",
    moves: "old",
    to: "list",
    says: () => ({ old: NOTHING, nested: NOTHING }),
  },
  {
    title: "a row out of a tree in Trash to the top level says nothing, and the tree what it said",
    moves: "nested",
    to: null,
    says: () => ({ nested: NOTHING }),
  },
  {
    title: "a row to another place outside Trash says nothing",
    moves: "row",
    to: "top",
    says: () => ({}),
  },
];

/** Each way to make a move, `own` being values the write carries for the node it moves. */
type Way = (
  world: World,
  id: NodeId,
  to: NodeId | null,
  own: KbNode["props"],
) => Effect.Effect<unknown, DomainError>;
const WAYS: Readonly<Record<string, Way>> = {
  "an action": (world, id, to, own) =>
    world
      .call({ id: "node.update", input: { id, parent: to, ...setting(own) } })
      .pipe(Effect.map(succeeded)),
  "a batch": (world, id, to, own) =>
    world
      .call({
        id: "node.batch",
        input: {
          calls: [
            ...(Object.keys(own).length === 0
              ? []
              : [{ action: "node.update", input: { id, ...setting(own) } }]),
            { action: "node.update", input: { id, parent: to } },
          ],
        },
      })
      .pipe(Effect.map(succeeded)),
  "a raw transaction": (world, id, to, own) => world.write(world.movedTx(id, to, own)),
};
/** `props` as a `node.update` sets them. */
const setting = (props: KbNode["props"]) => ({
  setProps: Object.entries(props).flatMap(([field, values]) =>
    values.map((value) => ({ field, value })),
  ),
});

/** The outline's nodes less what they say of where they were, their ranks and the stamp of their last write. */
const besidesPlaces = (nodes: ReadonlyMap<NodeId, KbNode>, id: (name: string) => NodeId) =>
  NAMES.map((name) => {
    const {
      order: _order,
      updatedAt: _at,
      children: _c,
      ...node
    } = present(nodes.get(id(name)), name);
    return {
      ...node,
      props: Object.entries(node.props).filter(([field]) => !TRASH_FIELDS.includes(field)),
    };
  });

/** Every row of the table, made one of the {@link WAYS}, with and without a day of its own. */
const eachMoveSaysWhereANodeWas = (way: Way) =>
  Effect.fn("trashContract.eachMove")(function* (world: World) {
    let run = 0;
    for (const { title, moves, to, says } of MOVES) {
      for (const own of [{}, saying([LONG_AGO, null, null])]) {
        const { id } = yield* planted(world, String(++run));
        const before = new Map(
          NAMES.map((name) => [id(name), present(world.nodeOf(id(name)), name)]),
        );
        const target = to === null || to === trash ? to : id(to);
        yield* way(world, id(moves), target, own);
        const after = yield* world.stored;
        const saidIn = (nodes: ReadonlyMap<NodeId, KbNode>) =>
          Object.fromEntries(NAMES.map((name) => [name, saidOf(nodes.get(id(name)))] as const));
        const moved = present(before.get(id(moves)), moves);
        // A day the write gave stands only where the commit says nothing: a hand edit there is a person's.
        const given = Object.keys(own).length === 0 ? {} : { [moves]: ownDayOf(moved) };
        const rank = present(moved.order, "a stored node has a rank");
        expect([title, saidIn(after)]).toEqual([
          title,
          { ...saidIn(before), ...given, ...says(rank, id) },
        ]);
        expect(world.parentOf(id(moves))).toBe(target);
        expect(besidesPlaces(after, id)).toEqual(besidesPlaces(before, id));
        // The session that wrote it holds what the store does.
        for (const name of NAMES) expect(world.nodeOf(id(name))).toEqual(after.get(id(name)));
      }
    }
    expect([...(yield* world.stored).keys()].filter(isSeedChoiceId)).toEqual([]);
  });
/** What a node says once a write gave it a day long ago and the commit left it. */
const ownDayOf = (node: KbNode | undefined): Said => {
  const [, from, rank] = saidOf(node);
  return [LONG_AGO, from, rank];
};

/** An action's answer is the node as the commit left it, not as the action planned it. */
const anAnswerIsWhatIsStored = Effect.fn("trashContract.answers")(function* (world: World) {
  const { id } = yield* planted(world, "answers");
  const answered = Effect.fn("trashContract.answered")(function* (
    action: string,
    input: Record<string, unknown>,
  ) {
    const output = succeeded(yield* world.call({ id: action, input }));
    const node = Predicate.isObject(output) ? output["node"] : undefined;
    const [stored] = Predicate.isObject(node)
      ? [(yield* world.stored).get(String(node["id"]))]
      : [];
    expect(node).toEqual(present(stored, action));
    return stored;
  });
  const { row, leaf, made } = { row: id("row"), leaf: id("leaf"), made: id("made") };
  expect(saidOf(yield* answered("node.update", { id: row, parent: trash }))[0]).toBe(TODAY);
  expect(saidOf(yield* answered("node.update", { id: row, parent: null }))).toEqual(NOTHING);
  expect(saidOf(yield* answered("node.add", { id: made, text: "", parent: trash }))).toEqual([
    TODAY,
    null,
    null,
  ]);
  expect(saidOf(yield* answered("node.merge", { id: made, into: leaf }))).toEqual(NOTHING);
});

/** A merge of two nodes across the edge of Trash moves what was under the one that goes. */
const aMergeMovesWhatWasUnderIt = Effect.fn("trashContract.merge")(function* (world: World) {
  const { id, said } = yield* planted(world, "merge");
  const merge = (input: Record<string, unknown>) =>
    world.call({ id: "node.merge", input }).pipe(Effect.map(succeeded));
  // Out: what was under the root says nothing more.
  yield* merge({ id: id("old"), into: id("top") });
  expect(world.parentOf(id("nested"))).toBe(id("top"));
  expect(saidOf(world.nodeOf(id("nested")))).toEqual(NOTHING);
  expect(saidOf(world.nodeOf(id("top")))).toEqual(NOTHING);
  // In, under a root: it is part of that root's tree.
  yield* merge({ id: id("row"), into: id("other") });
  expect(trashRootOf(world.ctx.index.stored, id("leaf"))).toBe(id("other"));
  expect(saidOf(world.nodeOf(id("under")))).toEqual(NOTHING);
  expect(saidOf(world.nodeOf(id("other")))).toEqual(said.other);
  // Into Trash itself, which only the owner's force may rename: each child is a root, of a parent that is gone.
  const rank = present(world.nodeOf(id("first"))?.order, "a rank");
  yield* merge({ id: id("list"), into: trash, force: true });
  expect(world.nodeOf(id("list"))).toBeUndefined();
  expect(saidOf((yield* world.stored).get(id("first")))).toEqual([TODAY, id("list"), rank]);
});

/** A node new to the store that lands in Trash keeps the place it came with, and takes today. */
const aNodeNewInTrashKeepsItsPlace = Effect.fn("trashContract.new")(function* (world: World) {
  const { id } = yield* planted(world, "new");
  const carried = (name: string): KbNode => ({
    ...plainNode(id(name), name),
    children: [id(`${name}-under`)],
    props: saying([LONG_AGO, id("list"), "carried"]),
  });
  const under = (name: string): KbNode => ({
    ...plainNode(id(`${name}-under`), "under it"),
    props: saying([LONG_AGO, id("row"), "under"]),
  });
  const putBack = (name: string, parent: NodeId) => ({
    nodes: [carried(name), under(name)],
    parent,
  });
  succeeded(yield* world.call({ id: "node.putBack", input: putBack("one", trash) }));
  succeeded(
    yield* world.call({
      id: "node.batch",
      input: { calls: [{ action: "node.putBack", input: putBack("two", trash) }] },
    }),
  );
  const place = present(world.nodeOf(trash), "Trash");
  yield* world.write({
    upserts: [
      carried("three"),
      under("three"),
      { ...place, children: [...place.children, id("three")] },
    ],
    deletes: [],
  });
  const after = yield* world.stored;
  for (const name of ["one", "two", "three"]) {
    expect(saidOf(after.get(id(name)))).toEqual([TODAY, id("list"), "carried"]);
    // Under a root it is as it came.
    expect(saidOf(after.get(id(`${name}-under`)))).toEqual([LONG_AGO, id("row"), "under"]);
  }
  // Elsewhere, and deeper in Trash, one is as it came.
  succeeded(yield* world.call({ id: "node.putBack", input: putBack("live", id("list")) }));
  succeeded(yield* world.call({ id: "node.putBack", input: putBack("deeper", id("old")) }));
  for (const name of ["live", "deeper"])
    expect(saidOf(world.nodeOf(id(name)))).toEqual([LONG_AGO, id("list"), "carried"]);
});

/** A seeded node moved in and out again leaves no record that the person cleared it. */
const theCommitRecordsNoSeedChoice = Effect.fn("trashContract.seedChoice")(function* (
  world: World,
) {
  const seeded = SYSTEM_IDS.pinnedRoot;
  const was = present(world.nodeOf(seeded), "kb seeds it");
  const back = { action: nodeRestoreDef.id, input: { id: seeded } };
  const inAgain = { action: "node.update", input: { id: seeded, parent: trash } };
  const outs: Readonly<Record<string, () => Effect.Effect<unknown, DomainError>>> = {
    "a restore": () => restored(world, seeded),
    "a restore in a batch": () => batched(world, [back]),
    "several in one": () => batched(world, [back, inAgain, back]),
  };
  for (const [title, move] of Object.entries(WAYS)) {
    for (const [how, out] of [
      [title, () => move(world, seeded, null, {})] as const,
      ...Object.entries(outs),
    ]) {
      yield* move(world, seeded, trash, {});
      expect(saidOf(world.nodeOf(seeded))[0]).toBe(TODAY);
      yield* out();
      expect([title, how, world.nodeOf(seeded)?.props]).toEqual([title, how, was.props]);
    }
  }
  expect([...(yield* world.stored).keys()].filter(isSeedChoiceId)).toEqual([]);
});

/** A store put back whole is as the backup had it: a day in it is not made today. */
const aStorePutBackSaysWhatItSaid = Effect.fn("trashContract.putBack")(function* (world: World) {
  const { id, said } = yield* planted(world, "restored");
  const { backup } = storeBackupDef.outputSchema.parse(
    succeeded(yield* world.call({ id: "store.backup", input: {} })),
  );
  const act = (action: string, input: Record<string, unknown>) =>
    world.call({ id: action, input }).pipe(Effect.map(succeeded));
  yield* act("node.update", { id: id("old"), parent: null });
  yield* act("node.delete", { id: id("other") });
  yield* act("node.update", { id: id("row"), parent: trash });
  succeeded(
    yield* world.call({
      id: "store.restore",
      input: { backup: backup.id },
      actor: "human",
      approved: true,
    }),
  );
  const after = yield* world.stored;
  for (const [name, was] of Object.entries(said)) expect(saidOf(after.get(id(name)))).toEqual(was);
  expect(saidOf(after.get(id("row")))).toEqual(NOTHING);
});

/** A backup from before Trash existed, put back, leaves an empty Trash working. */
const anOldBackupPutBackHasTrash = Effect.fn("trashContract.oldBackup")(function* (world: World) {
  const prior = present(world.nodeOf(trash), "the seeded Trash");
  yield* world.plant({ upserts: [], deletes: [trash] });
  const { backup } = storeBackupDef.outputSchema.parse(
    succeeded(yield* world.call({ id: "store.backup", input: {} })),
  );
  yield* world.plant({ upserts: [prior], deletes: [] });
  succeeded(
    yield* world.call({
      id: "store.restore",
      input: { backup: backup.id },
      actor: "human",
      approved: true,
    }),
  );
  const after = yield* world.stored;
  expect(after.get(trash)).toMatchObject({
    id: trash,
    text: "Trash",
    props: {},
    children: [],
  });
  succeeded(
    yield* world.call({
      id: "node.add",
      input: { id: "n-into-trash", text: "Into Trash", parent: trash },
    }),
  );
  expect((yield* world.stored).get(trash)?.children).toEqual(["n-into-trash"]);
});

/** A store with no `sys.trash`, as an older kb left one, is written to as ever. */
const aStoreWithoutTrashIsWrittenAsEver = Effect.fn("trashContract.none")(function* (world: World) {
  yield* world.plant({ upserts: [], deletes: [trash] });
  const nodes = outline("none").nodes.filter(({ id }) => id !== outline("none").id("other"));
  yield* world.plant({ upserts: nodes, deletes: [] });
  const { id, said } = outline("none");
  let to: NodeId | null = id("top");
  for (const move of Object.values(WAYS)) {
    yield* move(world, id("row"), to, {});
    expect(world.parentOf(id("row"))).toBe(to);
    // What a hand edit left there is not Trash's to clear.
    yield* move(world, id("nested"), to, {});
    to = to === null ? id("top") : null;
  }
  const after = yield* world.stored;
  expect(saidOf(after.get(id("row")))).toEqual(NOTHING);
  expect(saidOf(after.get(id("nested")))).toEqual(said.nested);
  expect(
    yield* world.call({ id: "node.update", input: { id: id("row"), parent: trash } }),
  ).toMatchObject({
    status: "failed",
    code: "not_found",
  });
  succeeded(yield* world.call({ id: "node.delete", input: { id: id("row") } }));
  expect((yield* world.stored).has(trash)).toBe(false);
});

/** Every reading of being in Trash says the same of every node, whatever was moved: up, down, and a query. */
const everyReadingAgrees = Effect.fn("trashContract.readings")(function* (world: World) {
  const ids = Array.from({ length: 8 }, (_, i): NodeId => `n-${i}`);
  yield* world.plant({ upserts: ids.map((id) => plainNode(id, id)), deletes: [] });
  const live = `[:find ?id :where [?n :node/id ?id]
    (not-join [?n] [?trash :node/id "${trash}"] (reach ?trash :node/child ?n))]`;
  const step = fc.record({
    id: fc.constantFrom(...ids),
    to: fc.oneof(fc.constant(trash), fc.constant(null), fc.constantFrom(...ids)),
  });
  let trashed = 0;
  const agree = Effect.fn("trashContract.agree")(function* (
    steps: readonly { readonly id: NodeId; readonly to: NodeId | null }[],
  ) {
    for (const { id, to } of steps) {
      // One under itself is refused, and is no move.
      const receipt = yield* world.call({ id: "node.update", input: { id, parent: to } });
      if (receipt.status === "succeeded") expect(world.parentOf(id)).toBe(to);
    }
    const nodes = world.ctx.index.stored;
    const all = (yield* world.stored).keys().toArray();
    const down = trashedIn(nodes);
    trashed += down.size;
    const asked = new Set(world.ctx.index.runDatalog(live).flat());
    for (const id of all) {
      expect([id, down.get(id)]).toEqual([id, trashRootOf(nodes, id)]);
      expect([id, asked.has(id)]).toEqual([id, !down.has(id)]);
    }
  });
  const run = Effect.runPromiseWith(yield* Effect.context());
  yield* Effect.promise(() =>
    fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 6 }), (steps) =>
        run(agree(steps)),
      ),
      { numRuns: 15 },
    ),
  );
  expect(trashed).toBeGreaterThan(0);
});

/** An extension every store holds, which holds the lock. */
const HOLDER = "days";
/** Nodes a rule keeps from being deleted, each under a row of the person's too. */
function kept(run: string) {
  const id = (name: string): NodeId => `n-${name}-${run}`;
  const lock: KbNode = {
    ...plainNode(id("lock"), "a lock"),
    props: {
      [SYSTEM_IDS.typeField]: [ref(SYSTEM_IDS.lockTag)],
      [SYSTEM_IDS.lockHolderField]: [ref(extensionNodeId(HOLDER))],
      [SYSTEM_IDS.lockKeepsField]: [ref(LOCK_KEEPS_OPTION_IDS.node)],
    },
  };
  const locked = (name: string): KbNode => ({
    ...plainNode(id(name), name),
    props: { [SYSTEM_IDS.locksField]: [ref(lock.id)] },
  });
  const over = (name: string, ...children: NodeId[]): KbNode => ({
    ...plainNode(id(name), name),
    children,
  });
  return {
    id,
    nodes: [
      plainNode(`sys.${run}.one`, "a system node"),
      plainNode(`sys.${run}.two`, "another"),
      over("over-system", `sys.${run}.two`),
      lock,
      locked("locked"),
      locked("locked-too"),
      over("over-locked", id("locked-too")),
      over("subject", id("inside"), id("inside-too")),
      plainNode(id("inside"), "inside"),
      plainNode(id("inside-too"), "inside too"),
      plainNode(id("outside"), "outside"),
    ],
  };
}

/** What became of a commit: that it lands, or what its refusal says. */
const verdictOf = (commit: Effect.Effect<unknown, DomainError>) =>
  commit.pipe(
    Effect.as<unknown>("lands"),
    Effect.catch(({ code, details }) => {
      const { rule, id, part, outside } = Predicate.isObject(details) ? details : {};
      return Effect.succeed<unknown>({ code, rule, id, part, outside });
    }),
  );

/** The call a commit runs in: a person's, a script's for a subject, or an extension's. */
const running = (call: { readonly subject?: NodeId; readonly family?: string }): RunningCall => ({
  invocation: {
    id: "node.update",
    input: {},
    actor: call.subject === undefined ? "human" : "script",
    approved: true,
    ...(call.subject === undefined
      ? {}
      : {
          script: { subject: call.subject, grant: { reads: "subject", actions: ["node.update"] } },
        }),
  },
  action: { id: "node.update", mode: { kind: "write" } },
  family: call.family ?? null,
  within: [],
  scope: "write",
});

/**
 * What may not be deleted may not be put in Trash, for the same reason, and
 * what may be, may: every rule about a removal, with the owner's force and
 * without, asked by a raw transaction so that nothing but the commit judges it.
 */
const aMoveIntoTrashIsARemoval = Effect.fn("trashContract.removal")(function* (world: World) {
  const run = "kept";
  const { id, nodes } = kept(run);
  // Plant the fixture without passing the gate: raw writes at this level carry
  // no host-stamped authority, and these nodes attach locks.
  yield* world.plant({ upserts: nodes, deletes: [] });
  const deletedTx = (gone: NodeId): StoreTx => {
    const taken: NodeId[] = [gone];
    for (const each of taken) taken.push(...(world.nodeOf(each)?.children ?? []));
    const from = world.parentOf(gone);
    const list = from === null ? undefined : world.nodeOf(from);
    return {
      upserts:
        list === undefined
          ? []
          : [{ ...list, children: list.children.filter((child) => child !== gone) }],
      deletes: taken,
    };
  };
  const refusals: Readonly<Record<string, unknown>> = {
    system: { code: "forbidden", rule: "delete" },
    lock: { code: "forbidden", rule: "kept", part: "delete" },
    control: { code: "forbidden" },
  };
  const person = null;
  const rival = running({ family: "rival" });
  // A holder's own action is covered by the lock write-path harness
  // (`trash-holder-allowed`); a public CurrentCall carries no lock authority.
  const cases: readonly {
    readonly takes: NodeId;
    readonly by: RunningCall | null;
    readonly refused?: string;
    readonly forced?: string;
  }[] = [
    { takes: `sys.${run}.one`, by: person, refused: "system" },
    { takes: id("over-system"), by: person, refused: "system" },
    { takes: id("locked"), by: person, refused: "lock", forced: "lock" },
    { takes: id("over-locked"), by: person, refused: "lock", forced: "lock" },
    { takes: id("lock"), by: rival, refused: "control", forced: "control" },
    { takes: id("outside"), by: person },
  ];
  for (const { takes, by, refused, forced } of cases) {
    for (const [systemWrites, reason] of [
      ["checked", refused],
      ["forced", forced],
    ] as const) {
      const all = yield* world.stored;
      const verdicts: unknown[] = [];
      // The move writes the node too, as an action does.
      const moved = world.movedTx(takes, trash, saying([LONG_AGO, null, null]));
      for (const tx of [deletedTx(takes), moved]) {
        const answer = yield* verdictOf(world.write(tx, { systemWrites }, by));
        verdicts.push(answer);
        if (answer === "lands") {
          // As it was, for the other write and the next case.
          yield* world.plant({ upserts: [...all.values()], deletes: [] });
        }
      }
      const [deleted, trashed] = verdicts;
      expect([takes, systemWrites, trashed]).toEqual([takes, systemWrites, deleted]);
      if (reason === undefined)
        expect([takes, systemWrites, trashed]).toEqual([takes, systemWrites, "lands"]);
      else expect([takes, trashed]).toMatchObject([takes, refusals[reason]]);
    }
  }
  // A script deletes what its subject holds, and names no place outside it, which Trash is.
  const script = running({ subject: id("subject") });
  const inTrash = world.movedTx(id("inside"), trash);
  expect(yield* verdictOf(world.write(inTrash, {}, script))).toMatchObject({
    code: "forbidden",
    outside: [trash],
  });
  expect(yield* verdictOf(world.write(deletedTx(id("inside")), {}, script))).toBe("lands");
  // An action and a batch are judged the same way.
  const move = { id: `sys.${run}.one`, parent: trash };
  for (const invocation of [
    { id: "node.update", input: move },
    { id: "node.batch", input: { calls: [{ action: "node.update", input: move }] } },
  ])
    expect(yield* world.call(invocation)).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: { rule: "delete", id: move.id },
    });
  succeeded(yield* world.call({ id: "node.update", input: { ...move, force: true } }));
  expect(saidOf(world.nodeOf(move.id))[0]).toBe(TODAY);
  // Its place is its owner's in Trash too, and so is that of Trash: the node moved is the one named.
  for (const [invocation, moved] of [
    [{ id: nodeRestoreDef.id, input: { id: move.id } }, move.id],
    [{ id: "node.update", input: { id: trash, parent: id("outside") } }, trash],
  ] as const)
    expect(yield* world.call(invocation)).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: { rule: "place", id: moved },
    });
  expect(yield* restored(world, move.id, { force: true })).toMatchObject({ how: "back" });
});

/** Trash itself is neither deleted nor put in Trash, by the owner's force or without it. */
const trashIsNeverRemoved = Effect.fn("trashContract.itself")(function* (world: World) {
  for (const force of [false, true]) {
    expect(yield* world.call({ id: "node.delete", input: { id: trash, force } })).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: { rule: "trash", id: trash },
    });
    for (const parent of [trash, "n-in"]) {
      if (world.nodeOf("n-in") === undefined)
        succeeded(
          yield* world.call({ id: "node.add", input: { id: "n-in", text: "", parent: trash } }),
        );
      expect(
        yield* world.call({ id: "node.update", input: { id: trash, parent, force } }),
      ).toMatchObject({ status: "failed" });
    }
  }
  const deleting: StoreTx = { upserts: [], deletes: [trash, "n-in"] };
  for (const systemWrites of ["checked", "forced", "system"] as const) {
    expect(yield* verdictOf(world.write(deleting, { systemWrites }))).toMatchObject({
      code: "forbidden",
      rule: "trash",
    });
  }
  expect((yield* world.stored).get(trash)?.children).toEqual(["n-in"]);
});

/**
 * The store before a node goes in Trash and after it is back: every node but
 * the stamp of its last write, its rank where a move by position may give it
 * another, and the top level in order.
 */
const compared = (nodes: ReadonlyMap<NodeId, KbNode>, ranks: boolean) => ({
  top: siblingSlots(nodes.values(), null).map(({ id }) => id),
  nodes: Array.from(nodes.values(), ({ updatedAt: _at, order, ...node }) =>
    ranks ? { ...node, order } : node,
  ).toSorted((a, b) => (a.id < b.id ? -1 : 1)),
});

/** What went into Trash comes back as it was, place among its siblings included, by a restore or by the moves that undo it. */
const aRestoreGivesTheStoreBack = Effect.fn("trashContract.back")(function* (world: World) {
  const { id } = yield* planted(world, "back");
  const batch = (calls: readonly BatchCall[]) => batched(world, calls);
  const goes = (name: string) => ({
    action: "node.update",
    input: { id: id(name), parent: trash },
  });
  const undone = (name: string, parent: string | null, position: number) => ({
    action: "node.update",
    input: { id: id(name), parent: parent === null ? null : id(parent), position },
  });
  const topAt = compared(yield* world.stored, true).top.indexOf(id("top"));
  /** Each takes nodes to Trash, then back: one, siblings that are neighbours, one of the top level, and one with its parent. */
  const ways: Readonly<Record<string, readonly [string[], Effect.Effect<unknown, DomainError>]>> = {
    "one, restored": [["row"], restored(world, id("row"))],
    "one, undone": [["row"], batch([undone("row", "list", 1)])],
    "neighbours, restored in the order they went": [
      ["first", "row", "last"],
      batch(
        ["first", "row", "last"].map((name) => ({
          action: "node.restore",
          input: { id: id(name) },
        })),
      ),
    ],
    "neighbours, undone in one batch": [
      ["first", "row", "last"],
      batch([undone("first", "list", 0), undone("row", "list", 1), undone("last", "list", 2)]),
    ],
    "one of the top level, restored": [["top"], restored(world, id("top"))],
    "one of the top level, undone": [["top"], batch([undone("top", null, topAt)])],
    "a row and then what it was under, restored the other way round": [
      ["row", "list"],
      batch(["list", "row"].map((name) => ({ action: "node.restore", input: { id: id(name) } }))),
    ],
  };
  for (const [title, [names, back]] of Object.entries(ways)) {
    const was = yield* world.stored;
    yield* batch(names.map(goes));
    const there = names.map((name) => saidOf(world.nodeOf(id(name)))[0]);
    expect([title, there]).toEqual([title, names.map(() => TODAY)]);
    yield* back;
    const ranks = title.includes("restored");
    expect([title, compared(yield* world.stored, ranks)]).toEqual([title, compared(was, ranks)]);
  }
});

/** One call as a batch makes it. */
interface BatchCall {
  readonly action: string;
  readonly input: Record<string, unknown>;
}

/** `calls` in one transaction. */
const batched = (world: World, calls: readonly BatchCall[]) =>
  world.call({ id: "node.batch", input: { calls } }).pipe(Effect.map(succeeded));

/** `node.restore`, and what it answers. */
const restored = (world: World, id: NodeId, input: Record<string, unknown> = {}) =>
  world
    .call({ id: nodeRestoreDef.id, input: { id, ...input } })
    .pipe(Effect.map((receipt) => nodeRestoreDef.outputSchema.parse(succeeded(receipt))));

/**
 * A place in Trash is the one among the siblings that are still there, also
 * once the commit ranked them anew: many rows put in one gap, each alone or as
 * one outline, make the ranks around it too long to keep. Of a list and of the
 * top level, of a root and of one that went under a root before it was one.
 */
const aPlaceFollowsItsSiblings = Effect.fn("trashContract.respread")(function* (world: World) {
  const MANY = 64;
  const act = (action: string, input: Record<string, unknown>) =>
    world.call({ id: action, input }).pipe(Effect.map(succeeded));
  const ways: Readonly<
    Record<string, (parent: NodeId | null, position: number) => Effect.Effect<void, DomainError>>
  > = {
    "one after another": Effect.fnUntraced(function* (parent, position) {
      for (let at = 0; at < MANY; at++)
        yield* act("node.add", { text: `more ${at}`, parent, position: position + at });
    }),
    "as one outline": Effect.fnUntraced(function* (parent, position) {
      const rows = Array.from({ length: MANY }, (_, at) => `- more ${at}`);
      yield* act("node.addTree", { outline: rows.join("\n"), parent, position });
    }),
  };
  for (const [title, fill] of Object.entries(ways)) {
    for (const atTop of [false, true]) {
      const list = `n-list-${title}-${atTop}`;
      const rows = Array.from({ length: 10 }, (_, at): NodeId => `${list}-${at}`);
      const parent = atTop ? null : list;
      if (!atTop) yield* act("node.add", { id: list, text: list, parent: null });
      for (const id of rows) yield* act("node.add", { id, text: id, parent });
      const group = Effect.map(world.stored, (nodes) =>
        siblingSlots(nodes.values(), parent).map(({ id }) => id),
      );
      const [first = "", second = "", third = "", , , sixth = "", , , , last = ""] = rows;
      for (const id of [second, sixth, last]) yield* act("node.update", { id, parent: trash });
      // One that went under another in Trash, and is a root again after the rows are ranked anew.
      yield* act("node.update", { id: third, parent: trash });
      yield* act("node.update", { id: third, parent: second });

      const ranks = Effect.map(world.stored, (nodes) =>
        rows.map((id) => present(nodes.get(id), id).order),
      );
      const [was] = yield* ranks;
      yield* fill(parent, (yield* group).indexOf(first) + 1);
      expect([title, (yield* ranks)[0]]).not.toEqual([title, was]);

      yield* act("node.update", { id: third, parent: trash });
      for (const id of [sixth, last, third, second])
        expect(yield* restored(world, id)).toEqual({ id, parent, how: "back" });
      expect([title, (yield* group).filter((id) => rows.includes(id))]).toEqual([title, rows]);
    }
  }
});

/** The outline a batch is made over, and the calls it makes there. */
const BOTH = outline("both");
const moving = (name: string, to: string | null, position?: number): BatchCall => ({
  action: "node.update",
  input: {
    id: BOTH.id(name),
    parent: to === null || to === trash ? to : BOTH.id(to),
    ...(position === undefined ? {} : { position }),
  },
});
const restoring = (name: string): BatchCall => ({
  action: nodeRestoreDef.id,
  input: { id: BOTH.id(name) },
});
const deleting = (name: string): BatchCall => ({
  action: "node.delete",
  input: { id: BOTH.id(name) },
});
const making = (under: string): BatchCall => ({
  action: "node.add",
  input: { id: BOTH.id("made"), text: "made", parent: BOTH.id(under) },
});
const sayingByHand = (name: string): BatchCall => ({
  action: "node.update",
  input: { id: BOTH.id(name), text: "said", ...setting(saying([LONG_AGO, null, null])) },
});

/** There and back; made there and put in; out and in again; moved first; and what it was under gone after. */
const TOGETHER: readonly (readonly BatchCall[])[] = [
  [moving("row", trash), restoring("row")],
  [making("list"), moving("made", trash)],
  [restoring("old"), moving("old", trash)],
  [moving("old", "top"), moving("old", trash)],
  [moving("row", "top"), moving("row", trash)],
  [moving("row", trash), deleting("list")],
];

const NAMED = fc.constantFrom("list", "row", "under", "top", "old", "nested", "made");
const batchCallArb: fc.Arbitrary<BatchCall> = fc.oneof(
  {
    weight: 5,
    arbitrary: fc
      .record({
        name: NAMED,
        to: fc.oneof(fc.constant(trash), fc.constant(null), NAMED),
        position: fc.option(fc.nat(2), { nil: undefined }),
      })
      .map(({ name, to, position }) => moving(name, to, position)),
  },
  { weight: 3, arbitrary: NAMED.map(restoring) },
  { weight: 1, arbitrary: NAMED.map(deleting) },
  { weight: 1, arbitrary: fc.constantFrom("list", "old").map(making) },
  { weight: 1, arbitrary: NAMED.map(sayingByHand) },
);

/** A world that holds {@link BOTH}, where a node with no place of its own goes to the top level. */
const withBoth = Effect.fnUntraced(function* (opened: ReturnType<typeof openedTrash>) {
  const world = yield* opened;
  succeeded(yield* world.call({ id: "extension.switch", input: { name: HOLDER, on: false } }));
  yield* planted(world, "both");
  return world;
});

/**
 * Calls made one by one in one store, and in one batch in another that held the
 * same: both hold the same nodes after, what each says of where it was too. A
 * call that is refused alone is not made in the batch, and a restore that has a
 * place chosen for it says there the place it was given.
 */
const aBatchIsItsCallsOneByOne: Property = Effect.fn("trashContract.batch")(
  function* (_world, another) {
    const seen = { entered: 0, left: 0 };
    const same = Effect.fn("trashContract.batch.same")(function* (steps: readonly BatchCall[]) {
      const alone = yield* withBoth(another);
      const together = yield* withBoth(another);
      const calls: BatchCall[] = [];
      for (const call of steps) {
        const receipt = yield* alone.call({ id: call.action, input: call.input });
        if (receipt.status !== "succeeded") continue;
        const answer = call.action === nodeRestoreDef.id ? receipt.output : undefined;
        const placed = nodeRestoreDef.outputSchema.safeParse(answer).data;
        const to = placed?.how === "placed" ? { to: placed.parent } : {};
        calls.push({ ...call, input: { ...call.input, ...to } });
      }
      if (calls.length > 0) {
        const receipt = yield* together.call({ id: "node.batch", input: { calls } });
        // The outline's own rule: one write does not take a node to the top level from a tree it deletes.
        if (receipt.status === "failed" && receipt.message.includes("would orphan")) return;
        succeeded(receipt);
      }
      const one = compared(yield* alone.stored, true);
      expect(compared(yield* together.stored, true)).toEqual(one);
      expect([...(yield* together.stored).keys()].filter(isSeedChoiceId)).toEqual([]);
      for (const { id, ...node } of one.nodes) {
        const [at] = saidOf(node);
        if (at === TODAY) seen.entered += 1;
        if (at === null && [BOTH.id("old"), BOTH.id("nested")].includes(id)) seen.left += 1;
      }
    }, Effect.scoped);

    for (const steps of TOGETHER) yield* same(steps);
    const context = yield* Effect.context();
    yield* Effect.promise(() =>
      fc.assert(
        fc.asyncProperty(fc.array(batchCallArb, { minLength: 2, maxLength: 6 }), (steps) =>
          Effect.runPromiseWith(context)(same(steps)),
        ),
        { numRuns: 10 },
      ),
    );
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(0);
  },
);

/** A refused restore, by what it says of itself. */
const refusedWith = (details: unknown) => ({ status: "failed", code: "invalid_move", details });

/** Where a restore puts a node: back, wherever what it was under is now, and what it says when it cannot. */
const aRestoreGoesWhereItCan = Effect.fn("trashContract.restore")(function* (world: World) {
  const { id } = yield* planted(world, "restore");
  const act = (action: string, input: Record<string, unknown>) =>
    world.call({ id: action, input }).pipe(Effect.map(succeeded));
  const toTrash = (name: string) => act("node.update", { id: id(name), parent: trash });
  const restore = (name: string, input: Record<string, unknown> = {}) =>
    world.call({ id: nodeRestoreDef.id, input: { id: id(name), ...input } });
  // With no place of its own, a node goes where a new one would: the top level, with days off.
  yield* act("extension.switch", { name: HOLDER, on: false });

  // What it was under moved: under it, wherever that is.
  yield* toTrash("row");
  yield* act("node.update", { id: id("list"), parent: id("top") });
  expect(yield* restored(world, id("row"))).toEqual({
    id: id("row"),
    parent: id("list"),
    how: "back",
  });

  // It is in Trash itself, by its own root or another's: refused, naming the one to restore.
  yield* toTrash("under");
  yield* toTrash("list");
  expect(yield* restore("under")).toMatchObject(refusedWith({ id: id("under"), root: id("list") }));
  expect(yield* restore("under", { to: id("first") })).toMatchObject(
    refusedWith({ id: id("under") }),
  );
  expect(trashRootOf(world.ctx.index.stored, id("under"))).toBe(id("under"));

  // One inside another is refused alone, and goes where the call says.
  expect(yield* restore("row")).toMatchObject(refusedWith({ id: id("row"), root: id("list") }));
  expect(yield* restored(world, id("row"), { to: id("held") })).toEqual({
    id: id("row"),
    parent: id("held"),
    how: "to",
  });
  expect(yield* restored(world, id("under"), { to: null })).toEqual({
    id: id("under"),
    parent: null,
    how: "to",
  });

  // What it was under is gone, or nothing says what that was.
  yield* toTrash("held");
  yield* act("node.delete", { id: id("top") });
  // A batch has no place chosen for a node, so a call in one says where.
  const alone = { action: nodeRestoreDef.id, input: { id: id("held") } };
  expect(yield* world.call({ id: "node.batch", input: { calls: [alone] } })).toMatchObject(
    refusedWith({ call: 0, id: id("held") }),
  );
  expect(yield* restored(world, id("held"))).toEqual({
    id: id("held"),
    parent: null,
    how: "placed",
  });
  yield* world.write({
    upserts: [plainNode(id("unsaid"), "unsaid")],
    deletes: [],
  });
  const place = present(world.nodeOf(trash), "Trash");
  yield* world.plant({
    upserts: [{ ...place, children: [...place.children, id("unsaid")] }],
    deletes: [],
  });
  expect(yield* restored(world, id("unsaid"))).toMatchObject({ parent: null, how: "placed" });
  // What it was under is under it now: they come out together.
  const inside = yield* planted(world, "inside");
  yield* act("node.update", { id: inside.id("row"), parent: trash });
  yield* act("node.update", { id: inside.id("list"), parent: inside.id("row") });
  expect(yield* restored(world, inside.id("row"))).toEqual({
    id: inside.id("row"),
    parent: null,
    how: "placed",
  });
  expect(world.parentOf(inside.id("list"))).toBe(inside.id("row"));
  expect(world.parentOf(inside.id("row"))).toBeNull();
  // Once each is out, nothing it said of its place is left.
  for (const name of ["row", "under", "held", "unsaid"])
    expect([name, saidOf(world.nodeOf(id(name)))]).toEqual([name, NOTHING]);

  // Neither a node that is not in Trash nor Trash itself can be restored, and Trash is no place to go.
  expect(yield* restore("held")).toMatchObject(refusedWith({ id: id("held") }));
  expect(yield* world.call({ id: nodeRestoreDef.id, input: { id: trash } })).toMatchObject(
    refusedWith({ id: trash }),
  );
  yield* toTrash("held");
  expect(yield* restore("held", { to: trash })).toMatchObject(refusedWith({ id: id("held") }));
  for (const input of [{ id: "n-nowhere" }, { id: id("held"), to: "n-nowhere" }])
    expect(yield* world.call({ id: nodeRestoreDef.id, input })).toMatchObject({
      status: "failed",
      code: "not_found",
    });
});

/** A place kb chose: today's node and what it is under, the day first. */
const PERIODS = ["day", "week", "year", "journal"] as const;

/** An add with no place, each way there is, answering the node it made and what it says came out of Trash. */
const ADDS: Readonly<
  Record<string, (world: World) => Effect.Effect<{ id: NodeId; restored: unknown }, DomainError>>
> = {
  "node.add": (world) =>
    world
      .call({ id: "node.add", input: { text: "an add" } })
      .pipe(Effect.map((receipt) => answerOf(succeeded(receipt), "id"))),
  "node.addTree": (world) =>
    world
      .call({ id: "node.addTree", input: { outline: "- an outline" } })
      .pipe(Effect.map((receipt) => answerOf(succeeded(receipt), "ids"))),
  "capture.submit": (world) =>
    world
      .call({
        id: "capture.submit",
        input: {
          version: 1,
          captureId: crypto.randomUUID(),
          capturedAt: `${TODAY}T12:00:00.000Z`,
          text: "a capture",
        },
      })
      .pipe(Effect.map((receipt) => answerOf(succeeded(receipt), "nodeId"))),
};
const answerOf = (output: unknown, key: string): { id: NodeId; restored: unknown } => {
  const answer = Predicate.isObject(output) ? output : {};
  const [id] = [answer[key]].flat();
  return { id: String(id), restored: answer["restored"] };
};

/** What names no place lands outside Trash: today's node, and what it is under, come out first, in the add's own transaction. */
const noChosenPlaceIsInTrash = Effect.fn("trashContract.chosen")(function* (world: World) {
  const act = (action: string, input: Record<string, unknown>) =>
    world.call({ id: action, input }).pipe(Effect.map(succeeded));
  const above = (id: NodeId): readonly NodeId[] => {
    const parent = world.parentOf(id);
    return parent === null ? [] : [parent, ...above(parent)];
  };
  for (const [how, add] of Object.entries(ADDS)) {
    const periods = above((yield* add(world)).id);
    expect(periods).toHaveLength(PERIODS.length);
    const text = (id: NodeId) => present(world.nodeOf(id), id).text;
    /** Each alone, then a day in Trash before its week, and its week before the journal. */
    const cases = [...periods.map((id) => [id]), periods];
    for (const gone of cases) {
      for (const id of gone) yield* act("node.update", { id, parent: trash });
      const { head } = world.ctx.log;
      const { id, restored: said } = yield* add(world);
      expect([how, above(id)]).toEqual([how, periods]);
      expect(world.ctx.log.head).toBe(head + 1);
      expect(present(world.nodeOf(trash), "Trash").children).toEqual([]);
      for (const period of periods) expect(saidOf(world.nodeOf(period))).toEqual(NOTHING);
      // A capture's receipt is read by a phone, which has no words for it.
      if (how !== "capture.submit")
        expect(said).toEqual(gone.toReversed().map((each) => ({ id: each, text: text(each) })));
    }
  }

  // A day that has no node is made under a week that is in Trash, and brings it out.
  const [day = "", week = "", ...rest] = above(
    (yield* present(ADDS["node.add"], "an add")(world)).id,
  );
  yield* act("node.delete", { id: day });
  yield* act("node.update", { id: week, parent: trash });
  const { id: made } = yield* present(ADDS["node.add"], "an add")(world);
  expect(above(made).slice(1)).toEqual([week, ...rest]);

  // A place the caller names is taken as named.
  yield* act("node.update", { id: week, parent: trash });
  const named = answerOf(yield* act("node.add", { text: "named", parent: week }), "id");
  expect(named.restored).toBeUndefined();
  expect(trashRootOf(world.ctx.index.stored, named.id)).toBe(week);

  // What was under a week that is gone, and holds today, cannot go to today: it goes to the top level.
  const [year = "", journal = ""] = rest;
  yield* act("node.delete", { id: year });
  expect(yield* restored(world, week)).toEqual({ id: week, parent: null, how: "placed" });
  // One that does not hold it goes to today, and what today is under comes out for it.
  yield* act("node.add", { id: "n-lost", text: "lost", parent: journal });
  yield* act("node.add", { id: "n-under", text: "under", parent: "n-lost" });
  yield* act("node.update", { id: "n-under", parent: trash });
  yield* act("node.delete", { id: "n-lost" });
  const [today = ""] = above(made);
  yield* act("node.update", { id: week, parent: trash });
  expect(yield* restored(world, "n-under")).toEqual({
    id: "n-under",
    parent: today,
    how: "placed",
    restored: [{ id: week, text: present(world.nodeOf(week), "the week").text }],
  });
});

/** The list of what is in Trash is what the store holds there, and who refers to each from outside it. */
const theListIsWhatIsThere = Effect.fn("trashContract.list")(function* (world: World) {
  const listed = world
    .call({ id: trashListDef.id, input: {} })
    .pipe(Effect.map((receipt) => trashListDef.outputSchema.parse(succeeded(receipt)).items));
  expect(yield* listed).toEqual([]);

  const { id } = yield* planted(world, "list");
  const naming = (name: string, ...of: string[]): KbNode => ({
    ...plainNode(id(name), `${name} ${of.map((each) => `[[${id(each)}|${each}]]`).join(" ")}`),
  });
  yield* world.write({
    // From outside, from another item, from inside, and more of them than are named.
    upserts: [
      naming("a", "deep"),
      naming("b", "old", "deep"),
      naming("c", "other"),
      naming("d", "plain"),
      { ...naming("e"), props: { [SYSTEM_IDS.typeField]: [ref(id("old"))] } },
      { ...present(world.nodeOf(id("plain")), "plain"), text: `[[${id("old")}]]` },
      { ...present(world.nodeOf(id("other")), "other"), text: `[[${id("nested")}]]` },
    ],
    deletes: [],
  });
  succeeded(yield* world.call({ id: "node.update", input: { id: id("row"), parent: trash } }));
  succeeded(yield* world.call({ id: "node.delete", input: { id: id("list") } }));

  const named = (name: string, text = name) => ({ id: id(name), text });
  const none = { count: 0, first: [] };
  expect(yield* listed).toEqual([
    {
      ...named("old"),
      nodes: 4,
      at: LONG_AGO,
      from: { id: id("list"), text: null },
      referrers: {
        count: 5,
        first: [named("a", "a deep"), named("b", "b old deep"), named("d", "d plain")],
      },
    },
    {
      ...named("other", "nested"),
      nodes: 1,
      at: LONG_AGO,
      from: null,
      referrers: { count: 1, first: [named("c", "c other")] },
    },
    {
      ...named("row"),
      nodes: 3,
      at: TODAY,
      from: { id: id("list"), text: null },
      referrers: none,
    },
  ]);

  // One that says no day is one nothing is known of.
  const row = present(world.nodeOf(id("row")), "row");
  yield* world.plant({
    upserts: [{ ...row, props: saying([null, id("top"), null]) }],
    deletes: [],
  });
  expect((yield* listed).at(-1)).toMatchObject({ id: row.id, at: null, from: null });
});

/** A day a person writes on a node in Trash stands while it is there, and no longer: back in, it is there since today. */
const aDayWrittenByHandStaysBehind = Effect.fn("trashContract.byHand")(function* (world: World) {
  const { id } = yield* planted(world, "hand");
  const act = (input: Record<string, unknown>) =>
    world
      .call({ id: "node.update", input: { id: id("row"), ...input } })
      .pipe(Effect.map(succeeded));
  const [, from, rank] = [null, id("list"), present(world.nodeOf(id("row"))?.order, "a rank")];
  yield* act({ parent: trash });
  yield* act(setting(saying([LONG_AGO, null, null])));
  expect(saidOf(world.nodeOf(id("row")))).toEqual([LONG_AGO, from, rank]);
  yield* restored(world, id("row"));
  yield* act({ parent: trash });
  expect(saidOf((yield* world.stored).get(id("row")))).toEqual([TODAY, from, rank]);
});

const PROPERTIES: readonly (readonly [string, Property])[] = [
  ...Object.entries(WAYS).map(
    ([way, move]) =>
      [
        `a node that ${way} puts in Trash says where it was and today, and one it takes out says nothing`,
        eachMoveSaysWhereANodeWas(move),
      ] as const,
  ),
  ["an action answers with the node as the commit left it", anAnswerIsWhatIsStored],
  [
    "a merge of two nodes takes what was under one into Trash, or out of it",
    aMergeMovesWhatWasUnderIt,
  ],
  [
    "a node new to the store in Trash keeps the place it came with, since today",
    aNodeNewInTrashKeepsItsPlace,
  ],
  [
    "a seeded node put in Trash and taken out is no choice against its seed",
    theCommitRecordsNoSeedChoice,
  ],
  ["a store put back whole says what the backup said", aStorePutBackSaysWhatItSaid],
  ["a backup from before Trash, put back, has an empty Trash", anOldBackupPutBackHasTrash],
  ["a store that holds no Trash is written as ever", aStoreWithoutTrashIsWrittenAsEver],
  ["every reading of being in Trash agrees after any moves", everyReadingAgrees],
  [
    "what may not be deleted may not be put in Trash, for the same reason",
    aMoveIntoTrashIsARemoval,
  ],
  ["Trash itself is never removed, forced or not", trashIsNeverRemoved],
  ["a node put in Trash comes back as it was, by a restore or an undo", aRestoreGivesTheStoreBack],
  [
    "a place in Trash is among the same siblings once they are ranked anew",
    aPlaceFollowsItsSiblings,
  ],
  ["a batch leaves the nodes as its calls made one by one do", aBatchIsItsCallsOneByOne],
  ["a restore goes back, or where it is told, or says why not", aRestoreGoesWhereItCan],
  ["a place kb chooses is never in Trash", noChosenPlaceIsInTrash],
  ["the list is what is there, and who refers to it from outside", theListIsWhatIsThere],
  ["a day written by hand does not come back with a node", aDayWrittenByHandStaysBehind],
];

/** Trash over the adapter `makeStore` opens. */
export function trashContract(name: string, makeStore: StoreFactory): void {
  describe(`${name}: Trash`, () => {
    for (const [title, property] of PROPERTIES) test(title, () => holding(makeStore, property));
  });
}
