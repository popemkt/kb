/**
 * What the properties of Trash share (`trash-contract.ts`,
 * `trash-delete-contract.ts`, `trash-purge-contract.ts`): a session over a fresh store on a day that
 * stands still, an outline with nodes in Trash and outside it, and what a node
 * says of where it was.
 */
import { Clock, Effect, type Scope } from "effect";
import {
  CurrentCall,
  onWire,
  type ActionInvocation,
  type ActionReceipt,
  type RunningCall,
} from "@kb/contracts";
import {
  SYSTEM_IDS,
  TRASH_FIELDS,
  extensionNodeId,
  present,
  siblingSlots,
  type DomainError,
  type KbNode,
  type NodeId,
  type PropValue,
  type StoreTx,
} from "@kb/model";
import { nodeRestoreDef, persistEffect, reloadEffect } from "@kb/operations";
import { IN_PROCESS_WIRE, invokeReceiptEffect, kbRuntimeLayer } from "@kb/runtime";
import {
  CONTRACT_AT as AT,
  backendRoot,
  openSession,
  plainNode,
  type StoreFactory,
} from "./store-session.ts";

const { trash, trashAtField, trashFromField, trashRankField } = SYSTEM_IDS;

/** The day every commit here is made on, by a clock that stands still, and one long before it. */
export const [TODAY, LONG_AGO] = ["2026-03-04", "2001-02-03"];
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
export const ref = (v: NodeId): PropValue => ({ t: "ref", v });

/** What a node says of where it was: the day, the parent and the rank, each null where it says none. */
export type Said = readonly [at: string | null, from: NodeId | null, rank: string | null];
export const NOTHING: Said = [null, null, null];
export const saidOf = (node: Pick<KbNode, "props"> | undefined): Said => {
  const [at, from, rank] = TRASH_FIELDS.map((field) => {
    const [value] = node?.props[field] ?? [];
    return value?.t === "str" || value?.t === "ref" ? value.v : null;
  });
  return [at ?? null, from ?? null, rank ?? null];
};
/** The values that say it. */
export const saying = ([at, from, rank]: Said): KbNode["props"] => ({
  ...(at === null ? {} : { [trashAtField]: [str(at)] }),
  ...(from === null ? {} : { [trashFromField]: [ref(from)] }),
  ...(rank === null ? {} : { [trashRankField]: [str(rank)] }),
});

/** Whether deletes go to Trash in the store a property runs on: `unset` where its person never said. */
type TrashSetting = "on" | "off" | "unset";

/** The call a person makes, who can change what Trash keeps. */
export const PERSON = { actor: "human", approved: true } as const;

/** The person's call that says whether their store's deletes go to Trash. */
export const trashSetting = (on: boolean): ActionInvocation => ({
  id: "node.update",
  input: {
    id: extensionNodeId("core"),
    setProps: [{ field: SYSTEM_IDS.trashEnabledField, value: { t: "bool", v: on } }],
  },
  ...PERSON,
});

/** A session over a fresh store of the backend, and what the properties ask of it. */
const openedTrash = Effect.fn("trashContract.opened")(function* (
  makeStore: StoreFactory,
  setting: TrashSetting,
) {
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
  /** Say whether deletes go to Trash, as the person whose store it is. */
  const setTrash = (on: boolean) => call(trashSetting(on)).pipe(Effect.map(succeeded));
  if (setting !== "unset") yield* setTrash(setting === "on");
  return { ctx, nodeOf, parentOf, stored, call, write, plant, movedTx, setTrash };
});
/** A fresh world, opened each time it is run. */
export type Opened = ReturnType<typeof openedTrash>;
export type World = Effect.Success<Opened>;

/**
 * What holds of Trash over any backend, and the setting of the store it is
 * asked of; `another` opens one more like it, for what compares two.
 */
export type Property = readonly [
  title: string,
  setting: TrashSetting,
  holds: (world: World, another: Opened) => Effect.Effect<void, DomainError, Scope.Scope>,
];

export const holding = (makeStore: StoreFactory, [, setting, holds]: Property): Promise<void> => {
  const opened = openedTrash(makeStore, setting);
  return Effect.runPromise(
    Effect.scoped(Effect.flatMap(opened, (world) => holds(world, opened))).pipe(
      Effect.provideService(Clock.Clock, stillClock),
    ),
  );
};

export function succeeded(receipt: ActionReceipt): unknown {
  if (receipt.status !== "succeeded") throw new Error(JSON.stringify(receipt));
  return receipt.output;
}

/**
 * What the rows below start from, each named by `run`: a list at the top level
 * with a tree under it, a row beside it, and two trees in Trash, one of them
 * holding a row that was a root itself before it went under it.
 */
export function outline(run: string) {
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
export const NAMES = outline("").nodes.map(({ text }) => text);

/** Plant the outline of `run`, its roots in Trash after those there. */
export const planted = Effect.fn("trashContract.planted")(function* (world: World, run: string) {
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

/**
 * The store before a node goes in Trash and after it is back: every node but
 * the stamp of its last write, its rank where a move by position may give it
 * another, and the top level in order.
 */
export const compared = (nodes: ReadonlyMap<NodeId, KbNode>, ranks: boolean) => ({
  top: siblingSlots(nodes.values(), null).map(({ id }) => id),
  nodes: Array.from(nodes.values(), ({ updatedAt: _at, order, ...node }) =>
    ranks ? { ...node, order } : node,
  ).toSorted((a, b) => (a.id < b.id ? -1 : 1)),
});

/** `node.restore`, and what it answers. */
export const restored = (world: World, id: NodeId, input: Record<string, unknown> = {}) =>
  world
    .call({ id: nodeRestoreDef.id, input: { id, ...input } })
    .pipe(Effect.map((receipt) => nodeRestoreDef.outputSchema.parse(succeeded(receipt))));
