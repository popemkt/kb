/**
 * The store contract's promise about copies: whatever a store holds can be
 * copied into a store of every backend, backed up and put back, and is the
 * same.
 * A store may hold what no write of today could make (a value naming a node
 * that is gone, a list a hand edit left odd), so the states here are any set
 * of nodes at all, put in a store the way a copy puts them.
 */
import { expect } from "bun:test";
import fc from "fast-check";
import { Effect } from "effect";
import { onWire, type ActionInvocation, type RootStore } from "@kb/contracts";
import { canonicalJsonl, type KbNode, type KbTx, type PropValue } from "@kb/model";
import { storeBackupDef } from "@kb/operations";
import {
  bunFileSystemLayer,
  copyStore,
  IN_PROCESS_WIRE,
  invokeReceiptEffect,
  kbRuntimeLayer,
  STORE_BACKENDS,
  storeBackendAt,
} from "@kb/runtime";
import {
  backendRoot,
  CONTRACT_AT as AT,
  openSession,
  plainNode,
  scratchRoot,
  type StoreFactory,
} from "./store-session.ts";

const BackupTaken = storeBackupDef.outputSchema;

const IDS = ["n-a", "n-b", "n-c", "n-d", "n-gone", "n-gone-too"] as const;
const idArb = fc.constantFrom(...IDS);

/** A value of any shape under any field, whatever either names. */
const valueArb: fc.Arbitrary<PropValue> = fc.oneof(
  idArb.map((v): PropValue => ({ t: "ref", v })),
  fc.string().map((v): PropValue => ({ t: "str", v })),
);

/** Any nodes at all: gone children and parents, a child listed twice, cycles, no ranks, keys of a later kb. */
const heldStateArb: fc.Arbitrary<KbNode[]> = fc
  .uniqueArray(
    fc.record({
      id: idArb,
      text: fc.oneof(
        fc.string(),
        idArb.map((id) => `see [[${id}|it]]`),
      ),
      props: fc.dictionary(idArb, fc.array(valueArb, { maxLength: 2 }), { maxKeys: 2 }),
      children: fc.array(idArb, { maxLength: 3 }),
      order: fc.option(fc.constantFrom("a", "i", "z"), { nil: undefined }),
      later: fc.option(fc.jsonValue({ maxDepth: 1 }), { nil: undefined }),
    }),
    { selector: (node) => node.id, maxLength: IDS.length },
  )
  .map((nodes) =>
    nodes.map(({ id, text, props, children, order, later }) => ({
      ...plainNode(id, text),
      props,
      children,
      ...(order === undefined ? {} : { order }),
      // As JSON gives it back: it has no negative zero.
      ...(later === undefined ? {} : { later: JSON.parse(JSON.stringify(later)) as unknown }),
    })),
  );

const txs: readonly KbTx[] = [7, 8].map((rev) => ({
  rev,
  at: AT,
  callId: `call-${rev}`,
  ops: { upserts: [plainNode("n-a", `at ${rev}`)], deletes: [] },
}));

/** What a copy carries, read off a store. */
const carriedBy = Effect.fn("storeContract.carried")(function* (store: RootStore) {
  return {
    nodes: canonicalJsonl(yield* store.loadEffect),
    txs: store.txTail.entries(),
    current: store.txTail.isCurrent(),
    knowsCall: store.txTail.holdsCall("call-8"),
  };
});

/** Any state is copied into every backend as it stands, its tail with it. */
export function anyStateIsCopied(makeStore: StoreFactory): Promise<void> {
  const copied = Effect.fn("storeContract.copied")(function* (
    nodes: readonly KbNode[],
    txsCurrent: boolean,
  ) {
    const root = yield* scratchRoot;
    const source = makeStore(root);
    const filled = yield* source.fillEffect({ nodes, txs, txsCurrent });
    const held = yield* carriedBy(source);
    expect(held).toEqual({
      nodes: canonicalJsonl(nodes),
      txs: [...txs],
      current: txsCurrent,
      knowsCall: true,
    });
    const fingerprint = yield* source.fingerprint;
    expect(fingerprint).toBe(filled);
    yield* source.closeEffect;
    const backend = yield* storeBackendAt(root);
    if (backend === null) throw new Error(`the store filled under ${root} is not there`);
    for (const to of STORE_BACKENDS) {
      const target = yield* scratchRoot;
      const copy = yield* copyStore({ root, backend }, { root: target, backend: to });
      expect(copy.fingerprint).toBe(fingerprint);
      expect(canonicalJsonl(copy.nodes)).toBe(held.nodes);
      // Read from a store of the adapter under test when the copy is one.
      if (to === backend) expect(yield* carriedBy(makeStore(target))).toEqual(held);
    }
  });
  return fc.assert(
    fc.asyncProperty(heldStateArb, fc.boolean(), (nodes, txsCurrent) =>
      Effect.runPromise(
        Effect.scoped(copied(nodes, txsCurrent)).pipe(Effect.provide(bunFileSystemLayer)),
      ),
    ),
    { numRuns: 10 },
  );
}

/** A store's nodes less their ranks, which every commit settles for itself, a restore's too. */
const besidesRanks = (nodes: readonly KbNode[]) =>
  canonicalJsonl(nodes.map(({ order: _settled, ...node }) => node));

/** Any state is backed up, and put back over any other, as it was. */
export function anyStateIsRestored(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const ctx = yield* Effect.acquireRelease(
          openSession(root),
          (session) => session.store.closeEffect,
        );
        const answered = Effect.fn("storeContract.answered")(function* (
          id: string,
          input: unknown,
          claims: Partial<Pick<ActionInvocation, "actor" | "approved">> = {},
        ) {
          const receipt = yield* invokeReceiptEffect(
            ctx,
            onWire(IN_PROCESS_WIRE, { id, input, ...claims }),
          ).pipe(Effect.provide(kbRuntimeLayer(ctx)));
          if (receipt.status === "failed") throw new Error(`${id}: ${receipt.message}`);
          return receipt.output;
        });
        // Past every check, as a hand edit or an earlier kb's delete leaves a store.
        const put = Effect.fn("storeContract.put")(function* (nodes: readonly KbNode[]) {
          const held = yield* ctx.store.loadEffect;
          const deletes = held.map((node) => node.id).filter((id) => id.startsWith("n-"));
          yield* ctx.store.commitEffect({ upserts: [...nodes], deletes }, { at: AT });
          return besidesRanks(yield* ctx.store.loadEffect);
        });
        const isRestored = Effect.fn("storeContract.restored")(function* (
          state: readonly KbNode[],
          other: readonly KbNode[],
        ) {
          const held = yield* put(state);
          const { backup } = BackupTaken.parse(yield* answered("store.backup", {}));
          yield* put([...other, plainNode("n-later", "written since")]);
          yield* answered(
            "store.restore",
            { backup: backup.id },
            { actor: "human", approved: true },
          );
          expect(besidesRanks(yield* ctx.store.loadEffect)).toBe(held);
        });
        const run = Effect.runPromiseWith(yield* Effect.context());
        yield* Effect.promise(() =>
          fc.assert(
            fc.asyncProperty(heldStateArb, heldStateArb, (state, other) =>
              run(isRestored(state, other)),
            ),
            { numRuns: 6 },
          ),
        );
      }),
    ),
  );
}

/** A copy lands on a store that holds nothing, or not at all. */
export function aFilledStoreIsNotCopiedOver(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = makeStore(yield* scratchRoot);
        yield* store.commitEffect({ upserts: [plainNode("n-a", "a")], deletes: [] }, { at: AT });
        const held = yield* carriedBy(store);
        const failure = yield* Effect.flip(
          store.fillEffect({ nodes: [plainNode("n-b", "b")], txs, txsCurrent: true }),
        );
        expect(failure.code).toBe("conflict");
        expect(yield* carriedBy(store)).toEqual(held);
      }),
    ),
  );
}
