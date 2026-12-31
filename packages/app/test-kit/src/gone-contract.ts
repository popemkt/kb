/**
 * The store contract's promise about a store that goes while an instance has
 * it: removed, converted to another backend, or another file put in its
 * place. A commit that succeeds is in the store that is there, whichever
 * instance opens it, and one that cannot be is refused in words; a store
 * that is gone is never made anew by an instance that had it.
 */
import { expect } from "bun:test";
import { Effect, Exit } from "effect";
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { onWire, type EffectStore, type RootStore } from "@kb/contracts";
import { present, type DomainError, type KbNode } from "@kb/model";
import {
  bunFileSystemLayer,
  IN_PROCESS_WIRE,
  invokeReceiptEffect,
  kbRuntimeLayer,
  migrateStore,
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

const put = (store: EffectStore, id: string, expected?: string) =>
  store.commitEffect({ upserts: [plainNode(id, id)], deletes: [] }, { at: AT }, expected);

const idsIn = Effect.fn("storeContract.idsIn")(function* (store: RootStore) {
  return (yield* store.loadEffect).map((node: KbNode) => node.id);
});

/** What `makeStore` finds under `root` now, read by an instance of its own. */
const idsUnder = (makeStore: StoreFactory, root: string) =>
  Effect.scoped(
    Effect.flatMap(
      Effect.acquireRelease(
        Effect.sync(() => makeStore(root)),
        (store) => store.closeEffect,
      ),
      idsIn,
    ),
  );

/** An instance whose store is gone says so, and leaves the root without one. */
const refusesAsGone = Effect.fn("storeContract.refusesAsGone")(function* (store: RootStore) {
  const refusals = [
    yield* Effect.flip(store.loadEffect),
    yield* Effect.flip(put(store, "n-late")),
    yield* Effect.flip(store.txTail.append({ upserts: [], deletes: ["n-late"] }, { at: AT })),
  ];
  for (const refusal of refusals) {
    expect(refusal.code).toBe("not_found");
    expect(refusal.message).toContain("is not there any more");
  }
  expect(yield* store.fingerprint).toBeNull();
  expect(store.txTail.isCurrent()).toBe(false);
  expect(existsSync(store.path)).toBe(false);
});

const REMOVALS: ReadonlyArray<
  (store: RootStore, read: RootStore, other: RootStore) => Effect.Effect<void, DomainError>
> = [
  Effect.fnUntraced(function* (store, read, other) {
    if (other.reserveRemovalEffect) {
      for (const held of [store, read]) {
        expect((yield* Effect.orDie(Effect.flip(other.removeEffect()))).message).toContain(
          "close the other kb",
        );
        expect(yield* idsIn(held)).toEqual(["n-a"]);
        yield* held.closeEffect;
      }
    }
    yield* other.removeEffect();
  }),
  (store) => Effect.sync(() => rmSync(store.path)),
];

/** Removed by kb or by hand: the instance that had it refuses, read-only or not. */
export function aRemovedStoreIsGone(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.gen(function* () {
      for (const remove of REMOVALS) {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const root = yield* scratchRoot;
            const instance = Effect.acquireRelease(
              Effect.sync(() => makeStore(root)),
              (store) => store.closeEffect,
            );
            const wrote = yield* instance;
            yield* put(wrote, "n-a");
            const [read, unopened, other] = [yield* instance, yield* instance, yield* instance];
            expect(yield* idsIn(read)).toEqual(["n-a"]);
            yield* remove(wrote, read, other);
            for (const store of [wrote, read, unopened]) yield* refusesAsGone(store);
          }),
        );
      }
    }),
  );
}

/** Another file at the path, put there the ways tools do. */
const REPLACEMENTS: ReadonlyArray<(from: string, to: string) => void> = [
  (from, to) => {
    copyFileSync(from, `${to}.new`);
    renameSync(`${to}.new`, to);
  },
  // As a checkout does it: the file goes, then another is there.
  (from, to) => {
    rmSync(to);
    copyFileSync(from, to);
  },
];

/**
 * A commit after a replacement is in the store that took its place, or
 * refused; that store is whole. `settle` leaves a store whole in its one
 * file, as what a tool puts in another's place is.
 */
export function aReplacedStoreKeepsItsOwn(
  makeStore: StoreFactory,
  settle: (path: string) => void,
): Promise<void> {
  return Effect.runPromise(
    Effect.gen(function* () {
      for (const replace of REPLACEMENTS) {
        for (const conditional of [true, false]) {
          yield* Effect.scoped(
            Effect.gen(function* () {
              const [root, elsewhere] = [yield* scratchRoot, yield* scratchRoot];
              const store = yield* Effect.acquireRelease(
                Effect.sync(() => makeStore(root)),
                (held) => held.closeEffect,
              );
              // As many commits of as many nodes in each, so that only what
              // names a state, and nothing it counts, tells them apart.
              const taking = makeStore(elsewhere);
              for (const id of ["1", "2"]) {
                yield* put(store, `n-old-${id}`);
                yield* put(taking, `n-new-${id}`);
              }
              yield* taking.closeEffect;
              settle(taking.path);
              const seen = present(yield* store.fingerprint, "a written store names its state");
              replace(taking.path, store.path);

              const wal = `${store.path}-wal`;
              const before = existsSync(wal) ? readFileSync(wal) : null;
              const exit = yield* Effect.exit(put(store, "n-late", conditional ? seen : undefined));
              if (before !== null) {
                expect(Exit.isFailure(exit)).toBe(true);
                yield* store.closeEffect;
                expect((yield* Effect.flip(idsUnder(makeStore, root))).message).toContain(wal);
                expect(readFileSync(store.path)).toEqual(readFileSync(taking.path));
                expect(readFileSync(wal)).toEqual(before);
                for (const suffix of ["-wal", "-shm"])
                  renameSync(store.path + suffix, store.path + suffix + ".aside");
                rmSync(`${store.path}.moved`);
              }
              const there = ["n-new-1", "n-new-2"];
              if (conditional) expect(Exit.isFailure(exit)).toBe(true);
              expect(yield* idsUnder(makeStore, root)).toEqual(
                Exit.isSuccess(exit) ? ["n-late", ...there] : there,
              );
              expect(yield* store.fingerprint).not.toBe(seen);
            }),
          );
        }
      }
    }),
  );
}

/**
 * The first file put back after another had its place, with every instance
 * that had the store still open: one commits only into what is there, and
 * what is there is read by whoever opens it.
 */
export function aStorePutBackHasWhatItAcknowledges(
  makeStore: StoreFactory,
  settle: (path: string) => void,
): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const [root, elsewhere] = [yield* scratchRoot, yield* scratchRoot];
        const [first, second, taking] = [makeStore(root), makeStore(root), makeStore(elsewhere)];
        yield* put(first, "n-old");
        yield* put(second, "n-old-too");
        yield* put(taking, "n-new");
        yield* taking.closeEffect;
        settle(taking.path);

        renameSync(first.path, `${first.path}.aside`);
        copyFileSync(taking.path, first.path);
        // The first instance finds the other file there, and the second does not ask until it is gone.
        yield* Effect.exit(first.loadEffect);
        renameSync(`${first.path}.aside`, first.path);

        const acknowledged: string[] = [];
        for (const [store, id] of [
          [first, "n-late"],
          [second, "n-late-too"],
        ] as const) {
          if (Exit.isSuccess(yield* Effect.exit(put(store, id)))) acknowledged.push(id);
        }
        yield* first.closeEffect;
        yield* second.closeEffect;
        // The original is back with its log. Clear the warning after both sessions close.
        if (first.reserveRemovalEffect) rmSync(`${first.path}.moved`);
        expect(yield* idsUnder(makeStore, root)).toEqual([...acknowledged, "n-old", "n-old-too"]);
      }),
    ),
  );
}

/** A commit and a removal at the same time: the write is in the store that stays, or refused. */
export function aRemovalTakesNoWriteWithIt(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.gen(function* () {
      for (let round = 0; round < 12; round += 1) {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const root = yield* scratchRoot;
            const [writer, remover] = [makeStore(root), makeStore(root)];
            yield* put(writer, "n-a");
            const seen = present(yield* remover.fingerprint, "a written store names its state");
            const [wrote, removed] = yield* Effect.all(
              round % 2 === 0
                ? [Effect.exit(put(writer, "n-late")), Effect.exit(remover.removeEffect(seen))]
                : [
                    Effect.yieldNow.pipe(Effect.andThen(Effect.exit(put(writer, "n-late")))),
                    Effect.exit(remover.removeEffect(seen)),
                  ],
              { concurrency: "unbounded" },
            );
            expect(Exit.isSuccess(wrote)).toBe(Exit.isFailure(removed));
            expect(existsSync(writer.path)).toBe(Exit.isSuccess(wrote));
            if (Exit.isSuccess(wrote))
              expect(yield* idsUnder(makeStore, root)).toEqual(["n-a", "n-late"]);
            yield* writer.closeEffect;
            yield* remover.closeEffect;
          }),
        );
      }
    }),
  );
}

/** A session over a store that is converted, and converted back, acknowledges no write that is nowhere. */
export function aConversionTakesNoWriteWithIt(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const ctx = yield* Effect.acquireRelease(
          openSession(root),
          (session) => session.store.closeEffect,
        );
        const add = (id: string) =>
          invokeReceiptEffect(
            ctx,
            onWire(IN_PROCESS_WIRE, { id: "node.add", input: { id, text: id } }),
          ).pipe(Effect.provide(kbRuntimeLayer(ctx)));
        const held = Effect.map(
          Effect.acquireUseRelease(
            openSession(root),
            (session) => Effect.succeed(session.nodes.map((node) => node.id)),
            (session) => session.store.closeEffect,
          ),
          (ids) => new Set(ids),
        );
        expect((yield* add("n-before")).status).toBe("succeeded");

        const backend = present(yield* storeBackendAt(root), "the backend under test");
        const others = STORE_BACKENDS.filter((name) => name !== backend);
        for (const other of others) {
          if (backend === "sqlite") {
            expect((yield* Effect.flip(migrateStore(root, other))).message).toContain(
              "close the other kb",
            );
            expect(yield* storeBackendAt(root)).toBe(backend);
            expect(yield* held).toContain("n-before");
            yield* ctx.store.closeEffect;
          }
          yield* migrateStore(root, other);
          const refused = yield* add("n-converted");
          expect(refused).toMatchObject({ status: "failed", code: "not_found" });
          expect(yield* storeBackendAt(root)).toBe(other);
          expect(yield* held).toContain("n-before");
          expect(yield* held).not.toContain("n-converted");

          yield* migrateStore(root, backend);
          const { status } = yield* add("n-back");
          expect((yield* held).has("n-back")).toBe(status === "succeeded");
          expect(yield* held).toContain("n-before");
        }
      }),
    ).pipe(Effect.provide(bunFileSystemLayer)),
  );
}
