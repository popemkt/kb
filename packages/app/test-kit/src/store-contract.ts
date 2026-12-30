import { BUNDLED_RULES } from "@kb/bundled";
/**
 * The store contract: what every {@link EffectStore} adapter must do, written
 * once and run against each of them.
 *
 * A port with one implementation is an assumption wearing an interface — the
 * properties below are the difference between "JSONL happens to behave this
 * way" and "this is what the store promises". Each adapter's test file calls
 * {@link storeContract} with its own factory; anything an adapter does that is
 * not in here (a lock file, `.bak` rotation, line-numbered decode errors) is
 * that adapter's own test, because it is not a store property.
 *
 * Every property runs against a fresh scratch root released by the scope that
 * acquired it, so nothing here can see the owner's live store.
 *
 * Two layers of promise live here, both run over every adapter. The port's
 * own (load, commit, fingerprint, and the ranks a commit settles — DESIGN.md
 * → Sibling ranks), and what a *session* over the port promises because of
 * them: opening is a read, and a node created without a rank gets one from
 * the one owner and keeps it. A session guarantee that held on JSONL alone
 * would be a JSONL property, so those are written against the port too — the
 * session is opened on whichever store the factory made, by presence, the way
 * every surface opens one.
 */
import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { Cause, Clock, Duration, Effect, Exit, Option, Queue, Stream } from "effect";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { onWire, STORE_CHANGES_POLL, WriteLockDeadline } from "@kb/contracts";
import {
  applyTx,
  compareRootOrder,
  domainError,
  isDomainError,
  mergeNodeSets,
  present,
  rankOf,
  rankTx,
  StoreState,
  SYSTEM_IDS,
  type DomainError,
  type KbNode,
  type PropValue,
} from "@kb/model";
import { invokeReceiptEffect, IN_PROCESS_WIRE, kbRuntimeLayer } from "@kb/runtime";
import {
  CONTRACT_AT,
  backendRoot,
  openSession,
  plainNode,
  scratchRoot,
  stateOf,
  type StoreFactory,
} from "./store-session.ts";
import {
  clearedSeedPropSurvivesOpening,
  creationFieldReachesEarlierStoreOnce,
  removedSeedNodeSurvivesOpening,
  defaultViewTypeReachesEarlierStoreOnce,
  releaseLeavesStoreUnchanged,
  tagDefaultViewReachesEarlierStoreOnce,
  familyViewOrderOnOpening,
  goldenSeedOpensUnwritten,
  tagsJoinEarlierStoreOnce,
  lockReleaseFieldReachesEarlierStoreOnce,
  openingNeverWrites,
  personEditsToSeededNodesSurviveOpening,
  providerRolesReachEarlierStoreOnce,
  trashReachesEarlierStoreOnce,
  weakReceiptReachesEarlierStoreOnce,
  unfoldedSeedNodesSurviveOpening,
  viewTypeOrderSurvivesOpening,
} from "./seed-opening-contract.ts";
import {
  aRepeatedCallCommitsOnce,
  commitReceiptNamesItsWrite,
  tailRecordsWhoCommitted,
} from "./commit-record-contract.ts";
import {
  aFilledStoreIsNotCopiedOver,
  anyStateIsCopied,
  anyStateIsRestored,
} from "./copy-contract.ts";
import {
  aConversionTakesNoWriteWithIt,
  aRemovalTakesNoWriteWithIt,
  aRemovedStoreIsGone,
  aReplacedStoreKeepsItsOwn,
  aStorePutBackHasWhatItAcknowledges,
} from "./gone-contract.ts";
import { viewsMigrateRewritesLegacyShapes } from "./view-migration-contract.ts";
import {
  commitAfterAnotherWriterMergesIntoIt,
  tailNamesCommitsSinceAState,
  opensAndCommitsUnderContention,
  opensAsOthersOpenAndClose,
  type WriteLockHolder,
  deletePreservesConcurrentSibling,
  plannedWriteOverADeletedSiblingIsReplanned,
  plannedWriteSurvivesContention,
  unknownKeysSurviveAnotherWriter,
  updatePreservesConcurrentField,
} from "./writers-contract.ts";

import { callTakesOnlyWhatItSaw } from "./seen-contract.ts";

export type { StoreFactory } from "./store-session.ts";

const AT = CONTRACT_AT;

const propValueArb: fc.Arbitrary<PropValue> = fc.oneof(
  fc.record({ t: fc.constant("str" as const), v: fc.string() }),
  fc.record({
    t: fc.constant("num" as const),
    // JSON has no negative-zero literal — `JSON.stringify(-0) === "0"` — so
    // it is excluded for the same reason as NaN/Infinity: not representable.
    v: fc
      .double({ noNaN: true, noDefaultInfinity: true, min: -1e9, max: 1e9 })
      .filter((n) => !Object.is(n, -0)),
  }),
  fc.record({ t: fc.constant("bool" as const), v: fc.boolean() }),
  fc.record({ t: fc.constant("date" as const), v: fc.string() }),
  fc.record({ t: fc.constant("ref" as const), v: fc.string() }),
);

/**
 * A KbNode plus a chance of an unknown top-level key, matching real drift
 * (a field the store must have kept even before this loader knew its shape).
 */
const nodeArb = fc
  .record({
    id: fc.stringMatching(/^n[a-z0-9-]{1,12}$/),
    text: fc.string(),
    props: fc.dictionary(
      // Real field ids are ULIDs or `sys.*` identifiers, never a magic own
      // property name — `__proto__` on a plain `{}` sets the prototype
      // instead of an own key, which is a JS object-literal footgun, not a
      // store bug (canonicalJson defends against it too; see storage fix).
      fc.string({ minLength: 1, maxLength: 12 }).filter((s) => s !== "__proto__"),
      fc.array(propValueArb, { minLength: 0, maxLength: 3 }),
    ),
    children: fc.array(fc.string({ minLength: 1, maxLength: 8 }), { maxLength: 4 }),
    // A rank is present or absent, never present-and-empty: `KbNodeSchema`
    // rejects `""`, so the contract's arbitrary must not mint it either.
    order: fc.option(fc.string({ minLength: 1 }), { nil: undefined }),
    extra: fc.option(fc.string(), { nil: undefined }),
  })
  .map(({ id, text, props, children, order, extra }) => {
    const node: KbNode & { legacyField?: string } = {
      id,
      text,
      props,
      children,
      createdAt: AT,
      updatedAt: AT,
    };
    if (order !== undefined) node.order = order;
    if (extra !== undefined) node.legacyField = extra;
    return node;
  });

function mergedConcernsSurviveCommit(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = makeStore(yield* scratchRoot);
        const base = [
          { ...plainNode("a", "a"), order: "c" },
          { ...plainNode("b", "b"), order: "m" },
        ];
        const positioned = base.map((n) => (n.id === "b" ? { ...n, order: "z" } : n));
        const edited = base.map((n) =>
          n.id === "b" ? { ...n, text: "edited", updatedAt: "2026-02-01T00:00:00.000Z" } : n,
        );
        const merged = mergeNodeSets(
          base,
          positioned,
          edited,
          { year: 2026, month: 2, day: 1 },
          BUNDLED_RULES.merges,
        );
        expect(merged.conflicts).toEqual([]);
        yield* store.commitEffect({ upserts: merged.nodes, deletes: [] }, { at: AT });
        const loaded = yield* store.loadEffect;
        expect(loaded.find((n) => n.id === "b")).toMatchObject({ order: "z", text: "edited" });
      }),
    ),
  );
}

/** The DomainError a failed Exit carries, or the raw defect when it is not one. */
function failureOf(exit: Exit.Exit<unknown, DomainError>): unknown {
  return Exit.isFailure(exit) ? Cause.squash(exit.cause) : null;
}

/**
 * One round-trip check, lifted out of the property so the assertion body is
 * not four callbacks deep inside `describe` → `test` → `asyncProperty`.
 */
function roundTripHolds(makeStore: StoreFactory, nodes: KbNode[]): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = makeStore(yield* scratchRoot);
        yield* store.commitEffect({ upserts: nodes, deletes: [] }, { at: AT });
        const loaded = yield* store.loadEffect;

        expect(loaded.map((n) => n.id)).toEqual(nodes.map((n) => n.id).toSorted());

        // What was written, as the commit settles it: the model says which
        // ranks a commit repairs, and nothing else about a node may change.
        const settled = applyTx([], rankTx(StoreState.of([]), { upserts: nodes, deletes: [] }));
        const byId = new Map(settled);
        for (const loadedNode of loaded) {
          expect(loadedNode).toEqual(
            present(byId.get(loadedNode.id), "expected byId.get(loadedNode.id)"),
          );
        }
      }),
    ),
  );
}

/**
 * Every property, as a named check over a factory. A list rather than a body
 * of `test` calls so each property is a function you can read on its own, and
 * so the registration below stays the two lines it is.
 */
const PROPERTIES: ReadonlyArray<readonly [string, (makeStore: StoreFactory) => Promise<void>]> = [
  [
    "an unwritten store loads empty, and whatever fingerprint it names is stable",
    unwrittenStoreIsEmpty,
  ],
  [
    "write then read: identical nodes apart from the ranks the commit settles, no key dropped",
    roundTripsAnyNodeSet,
  ],
  [
    "a node committed without a rank gets one, and reloading returns it unchanged",
    unrankedNodeIsRanked,
  ],
  [
    "two writers appending from one read never leave siblings sharing a rank",
    concurrentAppendsGetDistinctRanks,
  ],
  ["a merged position and content survive a commit and reload", mergedConcernsSurviveCommit],
  ["a commit touches only the nodes that changed", commitTouchesOnlyChanges],
  [
    "a commit returns its own tail record and exact before/after writes",
    commitReceiptNamesItsWrite,
  ],
  [
    "a commit after another writer's merges into what it left and settles against it",
    commitAfterAnotherWriterMergesIntoIt,
  ],
  [
    "the tail names what other writers committed since a state, and nothing for a state it never named",
    tailNamesCommitsSinceAState,
  ],
  [
    "opening is a read: reopening leaves the nodes, the fingerprint and the tail as they were",
    openingNeverWrites,
  ],
  ["closing twice leaves the store unchanged when reopened", releaseLeavesStoreUnchanged],
  [
    "a store seeded before the tags family gains just that family and its listing",
    tagsJoinEarlierStoreOnce,
  ],
  ["a store written by an earlier kb's seed opens without a write", goldenSeedOpensUnwritten],
  [
    "a store seeded before provider roles gains them in one write, then opens unwritten",
    providerRolesReachEarlierStoreOnce,
  ],
  [
    "an older store gains the lock release field in one write, then opens unwritten",
    lockReleaseFieldReachesEarlierStoreOnce,
  ],
  [
    "a store seeded before Trash gains it in one write, then opens unwritten",
    trashReachesEarlierStoreOnce,
  ],
  [
    "a store seeded before a capture's receipt was weak gains the mark in one write, then opens unwritten",
    weakReceiptReachesEarlierStoreOnce,
  ],
  [
    "a store seeded before the creation record gains its field in one write, then opens unwritten",
    creationFieldReachesEarlierStoreOnce,
  ],
  [
    "a store seeded before the default view type gains it on one write, then opens unwritten",
    defaultViewTypeReachesEarlierStoreOnce,
  ],
  [
    "a store seeded before tags had default view types gains them on one write, then opens unwritten",
    tagDefaultViewReachesEarlierStoreOnce,
  ],
  [
    "a fresh store lists core's view types, then each family's in bundled order",
    familyViewOrderOnOpening,
  ],
  [
    "a store whose view types an earlier kb listed in another order keeps that order",
    viewTypeOrderSurvivesOpening,
  ],
  [
    "opening keeps seed nodes no bundled family declares: nothing deleted, nothing rewritten",
    unfoldedSeedNodesSurviveOpening,
  ],
  [
    "a person's label, child and template field on seeded nodes commit without force and " +
      "survive every later open, which writes nothing",
    personEditsToSeededNodesSurviveOpening,
  ],
  ["a cleared seeded property stays clear on reopen", clearedSeedPropSurvivesOpening],
  ["a deleted seeded default stays deleted on reopen", removedSeedNodeSurvivesOpening],
  [
    "a node created without a rank gets one from the one owner, and a reopen keeps it",
    createdNodeKeepsItsRank,
  ],
  [
    "sequential root appends from fresh sessions get increasing ranks without changing older ranks",
    freshSessionsAppendInOrder,
  ],
  ["an opening migration commits exactly the nodes it changed", openingMigrationIsMinimal],
  [
    "opening leaves a store written before view nodes as it is; views.migrate rewrites it once",
    viewsMigrateRewritesLegacyShapes,
  ],
  [
    "a cardinality-one field holds one value: set replaces in one transaction, two are refused",
    singleValuedFieldHoldsOne,
  ],
  [
    "the tail records who made each commit, in which tab session and via what, and a reopened store reads them back",
    tailRecordsWhoCommitted,
  ],
  [
    "a call sent again under its id commits once: later, from another session, or at the same time",
    aRepeatedCallCommitsOnce,
  ],
  ["a commit merges into what is there: upserts overwrite, deletes remove", commitMerges],
  ["the fingerprint is stable across loads and moves when the content does", fingerprintTracks],
  ["another writer's commit is visible, and changes this store's fingerprint", externalWriteIsSeen],
  ["every instance over one root gives one state one name", instancesAgreeOnTheName],
  ["two states that differ have two names, however alike they were made", statesHaveTheirOwnNames],
  [
    "changes: the state once armed, then another writer's commit, unasked and without repeats",
    externalCommitIsAnnounced,
  ],
  [
    "concurrent commits are serialized: neither writer's nodes are lost",
    concurrentCommitsSerialize,
  ],
  [
    "a conditional commit lands only on the state it names, and a stale one leaves no trace",
    conditionalCommitNamesItsBase,
  ],
  [
    "a commit validator sees the rank-repaired delta and a refusal writes nothing",
    commitValidatorSeesFinalizedDelta,
  ],
  ["two conditional commits from one state: at most one lands", conditionalCommitsRace],
  ["a commit with an exhausted lock deadline leaves the store unchanged", exhaustedLockDeadline],
  ["a session replans a write through repeated commit conflicts", plannedWriteSurvivesContention],
  [
    "a write planned beside a sibling another writer has deleted since is planned again, not refused",
    plannedWriteOverADeletedSiblingIsReplanned,
  ],
  ["node.update preserves a concurrent edit to a different field", updatePreservesConcurrentField],
  ["node.delete preserves a concurrently added sibling", deletePreservesConcurrentSibling],
  [
    "a call that says what it saw replaces and deletes nothing another writer wrote since",
    callTakesOnlyWhatItSaw,
  ],
  [
    "a node with keys this kb does not know, committed by one writer and edited by a session that caught up, keeps them",
    unknownKeysSurviveAnotherWriter,
  ],
  [
    "any state it holds is copied into a store of every backend as it stands, its tail with it",
    anyStateIsCopied,
  ],
  ["any state it holds is backed up, and put back over any other", anyStateIsRestored],
  ["a store that was removed is gone for every instance that had it", aRemovedStoreIsGone],
  ["a commit as the store is removed keeps the store, or is refused", aRemovalTakesNoWriteWithIt],
  [
    "a session's write after its store was converted, or converted and back, is in the store or refused",
    aConversionTakesNoWriteWithIt,
  ],
  ["a copy lands on a store that holds nothing, or not at all", aFilledStoreIsNotCopiedOver],
  [
    "a commit that cannot be written fails with a DomainError and leaves no store",
    unwritableCommitFails,
  ],
];

function exhaustedLockDeadline(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const store = yield* Effect.acquireRelease(
          Effect.sync(() => makeStore(root)),
          (held) => held.closeEffect,
        );
        const before = yield* stateOf(store);
        const deadline = yield* Clock.currentTimeMillis;
        const error = yield* Effect.flip(
          store.commitEffect({ upserts: [plainNode("n-a", "a")], deletes: [] }, { at: AT }),
        ).pipe(Effect.provideService(WriteLockDeadline, deadline));
        expect(error.code).toBe("conflict");
        expect(yield* stateOf(store)).toEqual(before);
      }),
    ),
  );
}

function unwrittenStoreIsEmpty(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = makeStore(yield* scratchRoot);
        expect(yield* store.loadEffect).toEqual([]);
        // Null ("cannot say") and a content-derived name for the empty store
        // are both honest; flickering between reads is not.
        expect(yield* store.fingerprint).toBe(yield* store.fingerprint);
      }),
    ),
  );
}

function roundTripsAnyNodeSet(makeStore: StoreFactory): Promise<void> {
  return fc.assert(
    fc.asyncProperty(
      fc.uniqueArray(nodeArb, { selector: (n) => n.id, minLength: 0, maxLength: 15 }),
      (nodes) => roundTripHolds(makeStore, nodes),
    ),
    { numRuns: 100 },
  );
}

function commitMerges(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = makeStore(yield* scratchRoot);
        yield* store.commitEffect(
          {
            upserts: [plainNode("n-a", "a"), plainNode("n-b", "b"), plainNode("n-c", "c")],
            deletes: [],
          },
          { at: AT },
        );
        yield* store.commitEffect(
          { upserts: [plainNode("n-b", "b2")], deletes: ["n-a"] },
          { at: AT },
        );

        const loaded = yield* store.loadEffect;
        expect(loaded.map((n) => n.id)).toEqual(["n-b", "n-c"]);
        expect(loaded.map((n) => n.text)).toEqual(["b2", "c"]);
      }),
    ),
  );
}

function fingerprintTracks(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = makeStore(yield* scratchRoot);
        yield* store.commitEffect({ upserts: [plainNode("n-a", "a")], deletes: [] }, { at: AT });

        const first = yield* store.fingerprint;
        expect(first).not.toBeNull();
        yield* store.loadEffect;
        yield* store.loadEffect;
        expect(yield* store.fingerprint).toBe(first);

        yield* store.commitEffect({ upserts: [plainNode("n-b", "b")], deletes: [] }, { at: AT });
        expect(yield* store.fingerprint).not.toBe(first);
      }),
    ),
  );
}

function externalWriteIsSeen(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scratchRoot;
        const store = makeStore(root);
        yield* store.commitEffect({ upserts: [plainNode("n-a", "a")], deletes: [] }, { at: AT });
        const before = yield* store.fingerprint;

        const external = makeStore(root);
        yield* external.commitEffect({ upserts: [plainNode("n-b", "b")], deletes: [] }, { at: AT });

        expect(yield* store.fingerprint).not.toBe(before);
        expect((yield* store.loadEffect).map((n) => n.id)).toEqual(["n-a", "n-b"]);
      }),
    ),
  );
}

function instancesAgreeOnTheName(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scratchRoot;
        const one = makeStore(root);
        yield* one.commitEffect({ upserts: [plainNode("n-a", "a")], deletes: [] }, { at: AT });
        const two = makeStore(root);
        yield* two.loadEffect;
        expect(yield* two.fingerprint).toBe(yield* one.fingerprint);

        // The name is the state's, not the reader's: a fingerprint read
        // through one instance is a condition another instance can commit on.
        const seen = present(yield* two.fingerprint, "expected a written store to name itself");
        const landed = yield* one.commitEffect(
          { upserts: [plainNode("n-b", "b")], deletes: [] },
          { at: AT },
          seen,
        );
        expect(landed.base).toBe(seen);
        expect(yield* two.fingerprint).toBe(landed.fingerprint);
      }),
    ),
  );
}

function statesHaveTheirOwnNames(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const names = new Set<string | null>();
        for (const text of ["one", "another"]) {
          const store = makeStore(yield* scratchRoot);
          yield* store.commitEffect({ upserts: [plainNode("n-a", text)], deletes: [] }, { at: AT });
          names.add(yield* store.fingerprint);
        }
        expect(names.size).toBe(2);
      }),
    ),
  );
}

/**
 * How long a commit may take to reach another instance's `changes`: the
 * port's poll bound, with slack for a loaded machine. The property is "live
 * without being asked", not "fast".
 */
const CHANGE_WITHIN = Duration.times(STORE_CHANGES_POLL, 3);

function externalCommitIsAnnounced(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scratchRoot;
        const one = makeStore(root);
        yield* one.commitEffect({ upserts: [plainNode("n-a", "a")], deletes: [] }, { at: AT });

        const announced: Array<string | null> = [];
        const queue = yield* Queue.unbounded<string | null>();
        yield* Stream.runForEach(one.changes, (fingerprint) =>
          Effect.sync(() => {
            announced.push(fingerprint);
            Queue.offerUnsafe(queue, fingerprint);
          }),
        ).pipe(Effect.forkScoped);
        const next = Queue.take(queue).pipe(
          Effect.timeoutOption(CHANGE_WITHIN),
          Effect.map(Option.getOrUndefined),
        );

        // Armed: the first element is the state as it is, so what follows is news.
        expect(yield* next).toBe(yield* one.fingerprint);

        // A second instance over the same root is how another process is
        // spelled in port terms. Two commits, because the second is the one a
        // watch left on the file the first replaced would miss.
        const two = makeStore(root);
        for (const id of ["n-b", "n-c"]) {
          const landed = yield* two.commitEffect(
            { upserts: [plainNode(id, id)], deletes: [] },
            { at: AT },
          );
          expect(yield* next).toBe(landed.fingerprint);
        }

        // One state is announced once, however many platform events it took.
        for (const [i, fingerprint] of announced.entries()) {
          if (i > 0) expect(fingerprint).not.toBe(announced[i - 1]);
        }
      }),
    ),
  );
}

function concurrentCommitsSerialize(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scratchRoot;
        const one = makeStore(root);
        const two = makeStore(root);
        yield* one.commitEffect({ upserts: [plainNode("n-a", "a")], deletes: [] }, { at: AT });

        const exits = yield* Effect.all(
          [
            Effect.exit(
              one.commitEffect({ upserts: [plainNode("n-b", "b")], deletes: [] }, { at: AT }),
            ),
            Effect.exit(
              two.commitEffect({ upserts: [plainNode("n-c", "c")], deletes: [] }, { at: AT }),
            ),
          ],
          { concurrency: "unbounded" },
        );

        // A loser is allowed — silent loss is not. Whoever succeeded is on
        // disk, and whoever failed said so as a DomainError, not a defect.
        const ids = ["n-b", "n-c"];
        const landed = new Set(["n-a"]);
        for (const [i, exit] of exits.entries()) {
          if (Exit.isSuccess(exit)) landed.add(present(ids[i], "expected commit id"));
          else expect(isDomainError(failureOf(exit))).toBe(true);
        }

        expect((yield* one.loadEffect).map((n) => n.id)).toEqual([...landed].toSorted());
      }),
    ),
  );
}

function conditionalCommitNamesItsBase(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scratchRoot;
        const store = makeStore(root);
        yield* store.commitEffect({ upserts: [plainNode("n-a", "a")], deletes: [] }, { at: AT });
        const seen = present(yield* store.fingerprint, "expected a written store to name itself");

        const landed = yield* store.commitEffect(
          { upserts: [plainNode("n-b", "b")], deletes: [] },
          { at: AT },
          seen,
        );
        expect(landed.base).toBe(seen);

        // `seen` is gone now: the same condition must fail, write no node and
        // record no tx.
        const entries = store.txTail.entries().length;
        const exit = yield* Effect.exit(
          store.commitEffect(
            { upserts: [plainNode("n-c", "c")], deletes: ["n-a"] },
            { at: AT },
            seen,
          ),
        );
        const failure = failureOf(exit);
        expect(isDomainError(failure) && failure.code).toBe("conflict");
        expect((yield* makeStore(root).loadEffect).map((n) => n.id)).toEqual(["n-a", "n-b"]);
        expect(store.txTail.entries()).toHaveLength(entries);
      }),
    ),
  );
}

function commitValidatorSeesFinalizedDelta(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scratchRoot;
        const store = makeStore(root);
        const locked = { ...plainNode("z.locked", "locked"), order: "a" };
        const unlocked = { ...plainNode("a.unlocked", "unlocked"), order: "z" };
        yield* store.commitEffect({ upserts: [locked, unlocked], deletes: [] }, { at: AT });
        const beforeFingerprint = yield* store.fingerprint;
        const beforeEntries = store.txTail.entries().length;

        let sawRepairedLocked: KbNode | undefined;
        const exit = yield* Effect.exit(
          store.commitEffect(
            { upserts: [{ ...unlocked, order: "a" }], deletes: [] },
            { at: AT },
            undefined,
            (applied, base) => {
              sawRepairedLocked = applied.upserts.find((n) => n.id === locked.id);
              const prior = base.get(locked.id);
              if (sawRepairedLocked !== undefined && sawRepairedLocked.order !== prior?.order) {
                return domainError("forbidden", "locked sibling order changed");
              }
              return null;
            },
          ),
        );
        const failure = failureOf(exit);
        expect(isDomainError(failure) && failure.code).toBe("forbidden");
        expect(sawRepairedLocked?.order).toBeDefined();
        expect(sawRepairedLocked?.order).not.toBe("a");
        expect(yield* store.fingerprint).toBe(beforeFingerprint);
        expect(store.txTail.entries()).toHaveLength(beforeEntries);
        expect((yield* makeStore(root).loadEffect).find((n) => n.id === locked.id)?.order).toBe(
          "a",
        );

        // A clean commit still lands after a refused one (no poisoned cache or lock).
        yield* store.commitEffect(
          { upserts: [{ ...unlocked, text: "edited" }], deletes: [] },
          { at: AT },
          undefined,
          () => null,
        );
        expect((yield* makeStore(root).loadEffect).find((n) => n.id === unlocked.id)?.text).toBe(
          "edited",
        );
      }),
    ),
  );
}

function conditionalCommitsRace(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scratchRoot;
        const one = makeStore(root);
        const two = makeStore(root);
        yield* one.commitEffect({ upserts: [plainNode("n-a", "a")], deletes: [] }, { at: AT });
        const seen = present(yield* one.fingerprint, "expected a written store to name itself");

        const exits = yield* Effect.all(
          [
            Effect.exit(
              one.commitEffect({ upserts: [plainNode("n-b", "b")], deletes: [] }, { at: AT }, seen),
            ),
            Effect.exit(
              two.commitEffect({ upserts: [plainNode("n-c", "c")], deletes: [] }, { at: AT }, seen),
            ),
          ],
          { concurrency: "unbounded" },
        );

        // Both decided on `seen`; at most one may act on it. (Zero is allowed:
        // a writer that times out on the other's lock also said so.)
        expect(exits.filter(Exit.isSuccess).length).toBeLessThanOrEqual(1);
        for (const exit of exits.filter(Exit.isFailure)) {
          expect(isDomainError(failureOf(exit))).toBe(true);
        }
        expect((yield* one.loadEffect).length).toBe(1 + exits.filter(Exit.isSuccess).length);
      }),
    ),
  );
}

function unwritableCommitFails(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        // A regular file where the store wants a directory: the write fails at
        // the platform, which is the one failure every backend shares.
        const blocked = join(yield* scratchRoot, "not-a-directory");
        yield* Effect.promise(() => writeFile(blocked, ""));
        const store = makeStore(blocked);

        const exit = yield* Effect.exit(
          store.commitEffect({ upserts: [plainNode("n-a", "a")], deletes: [] }, { at: AT }),
        );
        expect(Exit.isFailure(exit)).toBe(true);
        expect(isDomainError(failureOf(exit))).toBe(true);
        expect(yield* store.fingerprint).toBeNull();
      }),
    ),
  );
}

/** Roots in visible order, and whether any two share a rank. */
function rootRanks(nodes: readonly KbNode[]): { ranks: string[]; distinct: boolean } {
  const children = new Set(nodes.flatMap((n) => n.children));
  const ranks = nodes
    .filter((n) => !children.has(n.id))
    .toSorted(compareRootOrder)
    .map((n) => {
      const rank = rankOf(n);
      return rank.ranked ? rank.order : "";
    });
  return { ranks, distinct: new Set(ranks).size === ranks.length && !ranks.includes("") };
}

function unrankedNodeIsRanked(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scratchRoot;
        const store = makeStore(root);
        const parent = { ...plainNode("n-p", "p"), children: ["n-c1", "n-c2"] };
        const commit = yield* store.commitEffect(
          {
            upserts: [
              parent,
              plainNode("n-c1", "c1"),
              plainNode("n-c2", "c2"),
              plainNode("n-r", "r"),
            ],
            deletes: [],
          },
          { at: AT },
        );
        const loaded = yield* store.loadEffect;
        for (const node of loaded) expect(rankOf(node).ranked).toBe(true);
        const byId = new Map(loaded.map((n) => [n.id, n]));
        const [c1, c2] = [byId.get("n-c1")?.order ?? "", byId.get("n-c2")?.order ?? ""];
        expect(c1 < c2).toBe(true);
        // The commit reports the ranks it settled: they are what the store holds.
        expect(commit.tx.upserts.toSorted((a, b) => (a.id < b.id ? -1 : 1))).toEqual(loaded);

        const fingerprint = yield* store.fingerprint;
        expect(yield* makeStore(root).loadEffect).toEqual(loaded);
        expect(yield* store.fingerprint).toBe(fingerprint);
      }),
    ),
  );
}

/** A root appended after `n-a` (rank `i`), with the rank a writer that read only `n-a` derives. */
function append(id: string): KbNode {
  return { ...plainNode(id, id), order: "j" };
}

function concurrentAppendsGetDistinctRanks(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scratchRoot;
        const one = makeStore(root);
        const two = makeStore(root);
        yield* one.commitEffect(
          { upserts: [{ ...plainNode("n-a", "a"), order: "i" }], deletes: [] },
          { at: AT },
        );
        // Both writers read the same tail and derived the same next rank.
        const exits = yield* Effect.all(
          [
            Effect.exit(one.commitEffect({ upserts: [append("n-b")], deletes: [] }, { at: AT })),
            Effect.exit(two.commitEffect({ upserts: [append("n-c")], deletes: [] }, { at: AT })),
          ],
          { concurrency: "unbounded" },
        );
        for (const exit of exits.filter(Exit.isFailure)) {
          expect(isDomainError(failureOf(exit))).toBe(true);
        }
        // And one after the other, so the property never rests on a lost race.
        yield* two.commitEffect({ upserts: [append("n-d")], deletes: [] }, { at: AT });

        const loaded = yield* one.loadEffect;
        const { ranks, distinct } = rootRanks(loaded);
        expect(ranks.length).toBe(2 + exits.filter(Exit.isSuccess).length);
        expect(distinct).toBe(true);
      }),
    ),
  );
}

function commitTouchesOnlyChanges(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = makeStore(yield* scratchRoot);
        const [a, b] = [
          { ...plainNode("n-a", "a"), order: "i" },
          { ...plainNode("n-b", "b"), order: "m" },
        ];
        yield* store.commitEffect({ upserts: [a, b], deletes: [] }, { at: AT });
        const commit = yield* store.commitEffect(
          { upserts: [{ ...b, text: "b2" }], deletes: [] },
          { at: AT },
        );
        expect(commit.tx.upserts.map((n) => n.id)).toEqual(["n-b"]);
        expect(
          store.txTail
            .entries()
            .at(-1)
            ?.ops.upserts.map((n) => n.id),
        ).toEqual(["n-b"]);
      }),
    ),
  );
}

function createdNodeKeepsItsRank(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const ctx = yield* openSession(root);
        for (const text of ["first", "second"]) {
          const receipt = yield* invokeReceiptEffect(
            ctx,
            onWire(IN_PROCESS_WIRE, {
              id: "node.add",
              input: { text },
            }),
          ).pipe(Effect.provide(kbRuntimeLayer(ctx)));
          expect(receipt.status).toBe("succeeded");
        }
        const written = yield* stateOf(makeStore(root));
        const loaded = yield* makeStore(root).loadEffect;
        const added = loaded.filter((n) => n.text === "first" || n.text === "second");
        expect(added.map((n) => rankOf(n).ranked)).toEqual([true, true]);
        // Appended in order, so ranked in order: the second after the first.
        const [first, second] = ["first", "second"].map(
          (text) => added.find((n) => n.text === text)?.order ?? "",
        );
        expect((first ?? "") < (second ?? "")).toBe(true);
        expect(rootRanks(loaded).distinct).toBe(true);

        yield* openSession(root);
        expect(yield* stateOf(makeStore(root))).toEqual(written);
      }),
    ),
  );
}

function freshSessionsAppendInOrder(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        yield* openSession(root);
        const before = yield* makeStore(root).loadEffect;

        for (const text of ["first", "second"]) {
          const ctx = yield* openSession(root);
          const receipt = yield* invokeReceiptEffect(
            ctx,
            onWire(IN_PROCESS_WIRE, {
              id: "node.add",
              input: { text },
            }),
          ).pipe(Effect.provide(kbRuntimeLayer(ctx)));
          expect(receipt.status).toBe("succeeded");
        }

        const after = yield* makeStore(root).loadEffect;
        const byId = new Map(after.map((node) => [node.id, node]));
        for (const node of before) expect(byId.get(node.id)?.order).toBe(node.order);

        const first = after.find((node) => node.text === "first");
        const second = after.find((node) => node.text === "second");
        expect(first).toBeDefined();
        expect(second).toBeDefined();
        expect(rankOf(first).ranked).toBe(true);
        expect(rankOf(second).ranked).toBe(true);
        expect((first?.order ?? "") < (second?.order ?? "")).toBe(true);
        expect(rootRanks(after).distinct).toBe(true);
      }),
    ),
  );
}

function openingMigrationIsMinimal(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        yield* openSession(root);
        const store = makeStore(root);
        // A store seeded before one declaration existed: drop a seeded prop,
        // which the seed's fill-absent pass restores on the next open.
        const seeded = present(
          (yield* store.loadEffect).find(
            (n) => n.id.startsWith("sys.") && Object.keys(n.props).length > 0,
          ),
          "expected a seeded node with props",
        );
        const [dropped] = Object.keys(seeded.props);
        const { [present(dropped, "a prop key")]: _gone, ...kept } = seeded.props;
        yield* store.commitEffect(
          { upserts: [{ ...seeded, props: kept }], deletes: [] },
          { at: AT },
        );
        const before = store.txTail.entries().length;

        yield* openSession(root);
        const entries = makeStore(root).txTail.entries();
        expect(entries).toHaveLength(before + 1);
        expect(entries.at(-1)?.ops.upserts.map((n) => n.id)).toEqual([seeded.id]);
        expect(entries.at(-1)?.ops.deletes).toEqual([]);
      }),
    ),
  );
}

const num = (v: number): PropValue => ({ t: "num", v });

function singleValuedFieldHoldsOne(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const ctx = yield* openSession(root);
        const field = SYSTEM_IDS.viewPagesizeField;
        const id = "n.paged-view";
        const run = (action: { id: string; input: unknown }) =>
          invokeReceiptEffect(ctx, onWire(IN_PROCESS_WIRE, action)).pipe(
            Effect.provide(kbRuntimeLayer(ctx)),
          );
        // A node of the store's own holding the field's one value.
        expect((yield* run({ id: "node.add", input: { id, text: "a paged view" } })).status).toBe(
          "succeeded",
        );
        const held = Effect.map(
          makeStore(root).loadEffect,
          (nodes) => nodes.find((n) => n.id === id)?.props[field],
        );
        const tailLength = () => makeStore(root).txTail.entries().length;

        // `kb set` on a field that already holds a value (the `node.update`
        // it sends): the field decides that "set" replaces, so it is one
        // transaction and one value.
        const set = (value: PropValue) =>
          run({ id: "node.update", input: { id, setProps: [{ field, value }] } });
        expect((yield* set(num(95))).status).toBe("succeeded");
        const before = tailLength();
        expect((yield* set(num(96))).status).toBe("succeeded");
        expect(yield* held).toEqual([num(96)]);
        expect(tailLength()).toBe(before + 1);

        // Two values for the one slot in one write are refused — a duplicate
        // of the held value too, which writes nothing new but is a second one.
        for (const values of [
          [num(97), num(98)],
          [num(96), num(96)],
        ]) {
          const both = yield* run({
            id: "node.update",
            input: { id, setProps: values.map((value) => ({ field, value })) },
          });
          expect(both.status).toBe("failed");
        }
        expect(yield* held).toEqual([num(96)]);
      }),
    ),
  );
}

/**
 * Run the contract against one adapter.
 *
 * @param name - adapter name, used as the describe label
 * @param factory - how to open the adapter, take its write lock in a child
 *   process, and leave a closed store whole in its one file
 */
export function storeContract(
  name: string,
  factory: {
    makeStore: StoreFactory;
    holdWriteLock: WriteLockHolder;
    settle?: (path: string) => void;
  },
): void {
  const { makeStore, holdWriteLock, settle = () => {} } = factory;
  describe(`${name} — EffectStore contract`, () => {
    for (const [title, property] of PROPERTIES) test(title, () => property(makeStore));
    test("a commit after another file took the store's place is in that store or refused, and never on the state it had", () =>
      aReplacedStoreKeepsItsOwn(makeStore, settle));
    test("a commit after the first file is put back in the other's place is in the store or refused, whichever instance makes it", () =>
      aStorePutBackHasWhatItAcknowledges(makeStore, settle));
    test(
      "a writer holding the lock leaves reads and the event loop free",
      () => opensAndCommitsUnderContention(makeStore, holdWriteLock),
      30_000,
    );
    test(
      "a store opens whole while other processes open, write and close it, and after a writer that was killed",
      () => opensAsOthersOpenAndClose(makeStore),
      30_000,
    );
  });
}
