/**
 * The store contract's properties about another writer, beside the
 * properties themselves in `store-contract.ts`, which runs them over every
 * adapter.
 */
import { expect } from "bun:test";
import fc from "fast-check";
import { Effect, Fiber } from "effect";
import {
  KbStore,
  onWire,
  type ActionRequest,
  type EffectStore,
  type KbContext,
} from "@kb/contracts";
import { present, rankOf, SYSTEM_IDS, type DomainError, type KbNode } from "@kb/model";
import { persistPlannedEffect } from "@kb/operations";
import { IN_PROCESS_WIRE, invokeReceiptEffect, kbRuntimeLayer } from "@kb/runtime";
import {
  backendRoot,
  CONTRACT_AT as AT,
  openSession,
  plainNode,
  scratchRoot,
  type StoreFactory,
} from "./store-session.ts";

/** Land a competing write after the action's plan and before its first commit. */
export const raceAction = Effect.fn("storeContract.raceAction")(function* (
  ctx: KbContext,
  action: ActionRequest,
  competing: Effect.Effect<unknown, DomainError>,
) {
  let attempts = 0;
  const store: EffectStore = {
    ...ctx.store,
    commitEffect: (tx, record, expected, validate) =>
      Effect.gen(function* () {
        attempts += 1;
        if (attempts === 1) yield* competing;
        return yield* ctx.store.commitEffect(tx, record, expected, validate);
      }),
  };
  const receipt = yield* invokeReceiptEffect(ctx, onWire(IN_PROCESS_WIRE, action)).pipe(
    Effect.provideService(KbStore, store),
    Effect.provide(kbRuntimeLayer(ctx)),
  );
  return { receipt, attempts };
});

/** Deleting one child preserves the sibling a concurrent writer just added. */
export function deletePreservesConcurrentSibling(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const other = yield* Effect.acquireRelease(
          Effect.sync(() => makeStore(root)),
          (store) => store.closeEffect,
        );
        const doomed = plainNode("n-doomed", "remove me");
        const sibling = plainNode("n-sibling", "keep me here");
        const list = parent([doomed.id]);
        yield* other.commitEffect({ upserts: [list, doomed], deletes: [] }, { at: AT });
        const ctx = yield* Effect.acquireRelease(
          openSession(root),
          (session) => session.store.closeEffect,
        );
        const { receipt, attempts } = yield* raceAction(
          ctx,
          { id: "node.delete", input: { id: doomed.id } },
          other.commitEffect(
            { upserts: [parent([doomed.id, sibling.id]), sibling], deletes: [] },
            { at: AT },
          ),
        );
        expect(attempts).toBe(2);
        expect(receipt.status).toBe("succeeded");
        const stored = yield* other.loadEffect;
        expect(stored.some((node) => node.id === doomed.id)).toBe(false);
        expect(stored.find((node) => node.id === list.id)?.children).toEqual([sibling.id]);
      }),
    ),
  );
}

/** Two writers changing distinct fields on one node keep both edits. */
export function updatePreservesConcurrentField(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const other = yield* Effect.acquireRelease(
          Effect.sync(() => makeStore(root)),
          (store) => store.closeEffect,
        );
        const node = plainNode("n-edit", "a view");
        yield* other.commitEffect({ upserts: [node], deletes: [] }, { at: AT });
        const ctx = yield* Effect.acquireRelease(
          openSession(root),
          (session) => session.store.closeEffect,
        );
        const starting = present(ctx.index.getNode(node.id), "the node being edited");
        const concurrent = {
          [SYSTEM_IDS.viewColwidthField]: [{ t: "str" as const, v: '{"name":180}' }],
        };
        const value = { t: "num" as const, v: 42 };
        const expectedProps = { ...concurrent, [SYSTEM_IDS.viewPagesizeField]: [value] };
        const { receipt, attempts } = yield* raceAction(
          ctx,
          {
            id: "node.update",
            input: { id: node.id, setProps: [{ field: SYSTEM_IDS.viewPagesizeField, value }] },
          },
          other.commitEffect(
            { upserts: [{ ...starting, props: concurrent }], deletes: [] },
            { at: AT },
          ),
        );
        expect(attempts).toBe(2);
        expect(receipt).toMatchObject({
          status: "succeeded",
          output: { node: { props: expectedProps } },
        });
        const stored = yield* other.loadEffect;
        expect(stored.find((candidate) => candidate.id === node.id)?.props).toEqual(expectedProps);
      }),
    ),
  );
}

/** Keys no `KbNode` has, as a later kb might add them, holding what a store's JSON can. */
const laterKeys = fc
  .dictionary(fc.stringMatching(/^later[A-Za-z0-9]{0,6}$/), fc.jsonValue({ maxDepth: 2 }), {
    maxKeys: 3,
  })
  .map((keys): Record<string, unknown> => JSON.parse(JSON.stringify(keys)));

/**
 * A store holds nodes a later kb wrote, with keys this one does not know, and
 * keeps them through any path: read whole, or caught up with from the tail
 * as another writer commits. A session that caught up and edits such a
 * node writes it back whole, so what it did not know to read is still there.
 */
export function unknownKeysSurviveAnotherWriter(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const ctx = yield* Effect.acquireRelease(
          openSession(root),
          (session) => session.store.closeEffect,
        );
        const other = yield* Effect.acquireRelease(
          Effect.sync(() => makeStore(root)),
          (store) => store.closeEffect,
        );
        let made = 0;
        const survives = Effect.fn("storeContract.unknownKeys")(function* (
          onNode: Record<string, unknown>,
          onValue: Record<string, unknown>,
        ) {
          const id = `n-later-${(made += 1)}`;
          const value = { ...onValue, t: "str" as const, v: "kept" };
          const props = { [SYSTEM_IDS.descriptionField]: [value] };
          const node: KbNode = { ...onNode, ...plainNode(id, "theirs"), props };
          const theirs = yield* other.commitEffect({ upserts: [node], deletes: [] }, { at: AT });
          const receipt = yield* invokeReceiptEffect(
            ctx,
            onWire(IN_PROCESS_WIRE, { id: "node.update", input: { id, text: "ours" } }),
          ).pipe(Effect.provide(kbRuntimeLayer(ctx)));
          expect(receipt.status).toBe("succeeded");
          const stored = (yield* other.loadEffect).find((each) => each.id === id);
          expect(stored).toEqual({
            ...present(theirs.tx.upserts[0], "the node as the other writer's commit settled it"),
            text: "ours",
            updatedAt: present(stored, "the node, stored").updatedAt,
          });
        });
        const run = Effect.runPromiseWith(yield* Effect.context());
        yield* Effect.promise(() =>
          fc.assert(
            fc.asyncProperty(laterKeys, laterKeys, (onNode, onValue) =>
              run(survives(onNode, onValue)),
            ),
            { numRuns: 25 },
          ),
        );
      }),
    ),
  );
}

/** A session keeps replanning a write as other commits land on the same parent. */
export function plannedWriteSurvivesContention(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const ctx = yield* Effect.acquireRelease(
          openSession(root),
          (session) => session.store.closeEffect,
        );
        const other = yield* Effect.acquireRelease(
          Effect.sync(() => makeStore(root)),
          (store) => store.closeEffect,
        );
        yield* other.commitEffect({ upserts: [parent([])], deletes: [] }, { at: AT });
        const head = other.txTail.entries().length;
        const contenders = Array.from({ length: 6 }, (_, i) => plainNode(`n-other-${i}`, "other"));
        const own = plainNode("n-own", "own");
        let plans = 0;
        const committed = yield* persistPlannedEffect(ctx, (stored) =>
          Effect.gen(function* () {
            const current = present(stored.get("n-p"), "the parent");
            // Each contender commits after the plan read the parent and before its conditional write.
            const winner = contenders[plans];
            plans += 1;
            if (winner !== undefined) {
              yield* other.commitEffect(
                { upserts: [parent([...current.children, winner.id]), winner], deletes: [] },
                { at: AT },
              );
            }
            return { upserts: [parent([...current.children, own.id]), own], deletes: [] };
          }),
        ).pipe(Effect.provide(kbRuntimeLayer(ctx)));

        const children = [...contenders.map((node) => node.id), own.id];
        expect(plans).toBe(children.length);
        expect(committed?.upserts[0]?.children).toEqual(children);
        expect(ctx.index.getNode("n-p")?.children).toEqual(children);
        const stored = yield* other.loadEffect;
        expect(stored.find((node) => node.id === "n-p")?.children).toEqual(children);
        expect(other.txTail.entries()).toHaveLength(head + children.length);
      }),
    ),
  );
}

/**
 * A plan made on a state another writer has moved since is planned again,
 * whatever it would look like over the new state: here it writes the parent
 * with a child the other writer has just deleted, which read as a write of
 * its own would be a broken graph.
 */
export function plannedWriteOverADeletedSiblingIsReplanned(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const ctx = yield* Effect.acquireRelease(
          openSession(root),
          (session) => session.store.closeEffect,
        );
        const other = yield* Effect.acquireRelease(
          Effect.sync(() => makeStore(root)),
          (store) => store.closeEffect,
        );
        const doomed = plainNode("n-doomed", "remove me");
        yield* other.commitEffect(
          { upserts: [parent([doomed.id]), doomed], deletes: [] },
          { at: AT },
        );
        const own = plainNode("n-own", "own");
        let plans = 0;
        yield* persistPlannedEffect(ctx, (stored) =>
          Effect.gen(function* () {
            const { children } = present(stored.get("n-p"), "the parent");
            plans += 1;
            if (plans === 1) {
              yield* other.commitEffect(
                { upserts: [parent([])], deletes: [doomed.id] },
                { at: AT },
              );
            }
            return { upserts: [parent([...children, own.id]), own], deletes: [] };
          }),
        ).pipe(Effect.provide(kbRuntimeLayer(ctx)));

        expect(plans).toBe(2);
        const stored = yield* other.loadEffect;
        expect(stored.find((node) => node.id === "n-p")?.children).toEqual([own.id]);
      }),
    ),
  );
}

export interface WriteLockHolder {
  /** Resolve the backend's lock API from this directory. */
  readonly cwd: string;
  /** Code that acquires the lock on `path` and keeps it until the process exits. */
  readonly script: string;
}

/**
 * `script` in a process of its own, back once it said it is `ready`. It goes
 * on, or ends, when its stdin closes; the scope's end kills it.
 */
const startProcess = Effect.fn("storeContract.startProcess")(function* (
  script: string,
  cwd: string,
) {
  const child = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.spawn([process.execPath, "-e", script], {
        cwd,
        // oxlint-disable-next-line node/no-process-env -- the child opens stores in the test run's scratch home and data
        env: process.env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
      }),
    ),
    (process) =>
      Effect.gen(function* () {
        process.kill();
        yield* Effect.promise(() => process.exited);
      }),
  );
  const reader = child.stdout.getReader();
  const ready = yield* Effect.promise(() => reader.read()).pipe(Effect.timeout("10 seconds"));
  expect(new TextDecoder().decode(ready.value)).toBe("ready\n");
  reader.releaseLock();
  return child;
});

/** What a child says before it waits for its stdin to close. */
const READY = `console.log("ready"); await Bun.stdin.text();`;

/** A child owns the backend's real lock. The stdin pipe controls its lifetime. */
const holdLock = (path: string, { cwd, script }: WriteLockHolder) =>
  startProcess(`const path = ${JSON.stringify(path)};\n${script}\n${READY}`, cwd);

/**
 * Processes that open, write and close one store at the same moment each find
 * it whole, the first of them after a writer that was killed: whatever a
 * backend does to a store as it opens or closes it, another's read waits its
 * turn rather than fail.
 */
export function opensAsOthersOpenAndClose(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* backendRoot(makeStore);
        const start = (script: string) =>
          startProcess(
            `import { Effect } from "effect";
             import { openSession, persist, plainNode } from "./store-session.ts";
             const open = () => Effect.runPromise(openSession(${JSON.stringify(root)}));
             ${script}`,
            import.meta.dir,
          );
        // Enough that a backend with a log of it to read back takes a while to.
        const killed = yield* start(
          `const upserts = Array.from({ length: 4000 }, (_, i) => plainNode(\`n-\${i}\`, "before"));
           await persist(await open(), { upserts, deletes: [] });
           ${READY}`,
        );
        killed.kill("SIGKILL");
        yield* Effect.promise(() => killed.exited);

        const written = Array.from({ length: 4 }, (_, process) =>
          Array.from({ length: 4 }, (__, turn) => `n-${process}-${turn}`),
        );
        const processes = yield* Effect.forEach(
          written,
          (ids) =>
            start(
              `${READY}
               for (const id of ${JSON.stringify(ids)}) {
                 const ctx = await open();
                 await persist(ctx, { upserts: [plainNode(id, "theirs")], deletes: [] });
                 await Effect.runPromise(ctx.store.closeEffect);
               }`,
            ),
          { concurrency: "unbounded" },
        );
        const exits = yield* Effect.promise(() => {
          for (const child of processes) void child.stdin.end();
          return Promise.all(processes.map((child) => child.exited));
        });
        expect(exits).toEqual(processes.map(() => 0));
        const store = yield* Effect.acquireRelease(
          Effect.sync(() => makeStore(root)),
          (opened) => opened.closeEffect,
        );
        const ids = new Set((yield* store.loadEffect).map(({ id }) => id));
        expect(written.flat().filter((id) => !ids.has(id))).toEqual([]);
      }),
    ),
  );
}

export function opensAndCommitsUnderContention(
  makeStore: StoreFactory,
  holder: WriteLockHolder,
): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scratchRoot;
        const store = yield* Effect.acquireRelease(
          Effect.sync(() => makeStore(root)),
          (opened) => opened.closeEffect,
        );
        yield* store.commitEffect({ upserts: [plainNode("a", "a")], deletes: [] }, { at: AT });
        yield* store.closeEffect;
        const child = yield* holdLock(store.path, holder);

        // A fresh connection reads the last committed state while the child
        // still owns the lock. Only the write should have to wait.
        expect((yield* store.loadEffect).map(({ id }) => id)).toEqual(["a"]);
        const commit = yield* Effect.forkScoped(
          store.commitEffect({ upserts: [plainNode("b", "b")], deletes: [] }, { at: AT }),
          { startImmediately: true },
        );
        const ticker = yield* Effect.forkScoped(Effect.sleep("50 millis"));
        yield* Fiber.join(ticker);
        expect(commit.pollUnsafe()).toBeUndefined();

        yield* Effect.promise(() => Promise.resolve(child.stdin.end()));
        expect(yield* Effect.promise(() => child.exited)).toBe(0);
        yield* Fiber.join(commit);
        expect((yield* store.loadEffect).map(({ id }) => id)).toEqual(["a", "b"]);
      }),
    ),
  );
}

/** The parent every writer below appends under, holding `children`. */
function parent(children: string[]): KbNode {
  return { ...plainNode("n-p", "p"), children };
}

/**
 * A store may keep what it last read or wrote, to merge the next commit into
 * without reading itself again; another writer's commit in between must undo
 * that, on every adapter: the next commit merges into what the other writer
 * left — nothing it added lost, nothing it deleted back — and settles ranks
 * against it.
 */
export function commitAfterAnotherWriterMergesIntoIt(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scratchRoot;
        const one = makeStore(root);
        const two = makeStore(root);
        yield* one.commitEffect(
          { upserts: [parent(["n-a"]), { ...plainNode("n-a", "a"), order: "i" }], deletes: [] },
          { at: AT },
        );
        // Another writer appends under the parent, and its commit ranks the child.
        yield* two.commitEffect(
          { upserts: [parent(["n-a", "n-b"]), plainNode("n-b", "b")], deletes: [] },
          { at: AT },
        );
        // This writer appends too: settled against the other's child, not its own last write.
        yield* one.commitEffect(
          { upserts: [parent(["n-a", "n-b", "n-c"]), plainNode("n-c", "c")], deletes: [] },
          { at: AT },
        );
        const appended = new Map((yield* two.loadEffect).map((n) => [n.id, n]));
        const ranks = ["n-a", "n-b", "n-c"].map((id) => {
          const rank = rankOf(appended.get(id));
          return rank.ranked ? rank.order : "";
        });
        expect(ranks.every((rank, i) => i === 0 || (ranks[i - 1] ?? "") < rank)).toBe(true);

        // The other writer deletes; this writer's next commit does not bring it back.
        yield* two.commitEffect(
          { upserts: [parent(["n-a", "n-b"])], deletes: ["n-c"] },
          { at: AT },
        );
        yield* one.commitEffect(
          { upserts: [{ ...present(appended.get("n-a"), "n-a"), text: "a2" }], deletes: [] },
          { at: AT },
        );
        const left = yield* makeStore(root).loadEffect;
        expect(left.map((n) => n.id)).toEqual(["n-a", "n-b", "n-p"]);
        expect(left.find((n) => n.id === "n-a")?.text).toBe("a2");
      }),
    ),
  );
}

/**
 * A holder of one state can learn what other writers committed since it
 * from the tail alone (`TxTail.committedSince`): every adapter answers the
 * commits in order, as they were applied, without the record of a
 * transaction the store never committed, and ending on the store's current
 * fingerprint; and a state the tail never named answers null.
 */
export function tailNamesCommitsSinceAState(makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* scratchRoot;
        const one = makeStore(root);
        const two = makeStore(root);
        yield* one.commitEffect({ upserts: [plainNode("n-a", "a")], deletes: [] }, { at: AT });
        const held = present(yield* one.fingerprint, "a fingerprint after a commit");

        const added = yield* two.commitEffect(
          { upserts: [plainNode("n-b", "b")], deletes: [] },
          { at: AT },
        );
        yield* two.txTail.append(
          { upserts: [plainNode("n-v", "virtual")], deletes: [] },
          { at: AT },
        );
        const dropped = yield* two.commitEffect({ upserts: [], deletes: ["n-a"] }, { at: AT });

        expect(one.txTail.committedSince(held)).toEqual({
          txs: [added.tx, dropped.tx],
          mark: present(yield* one.fingerprint, "a fingerprint after a commit"),
        });
        expect(one.txTail.committedSince("never-a-state")).toBeNull();
      }),
    ),
  );
}
