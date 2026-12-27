/**
 * Regression tests for the host-stamped private acting-family authority
 * (`packages/application/operations/src/acting-family.ts`, PR #311 reviews):
 * - forged `CurrentCall`, copied actor token, and expired actor replay are refused;
 * - two concurrent actions of different families stay strictly isolated.
 */
import { describe, expect, test } from "bun:test";
import { Context, Deferred, Effect } from "effect";
import {
  CurrentCall,
  KbStore,
  type ActionInvocation,
  type KbContext,
  type RunningCall,
} from "@kb/contracts";
import {
  SYSTEM_IDS,
  extensionNodeId,
  lockNodeId,
  present,
  type DomainError,
  type KbNode,
  type StoreTx,
} from "@kb/model";
import { GraphIndex } from "@kb/query";
import {
  invokeReceiptWith,
  noteStoreSynced,
  persistEffect,
  type RegisteredAction,
} from "../src/index.ts";

const AT = "2026-12-27T00:00:00.000Z";
const KITTY_LOCK = lockNodeId("kitty", "expense");
const RIVAL_LOCK = lockNodeId("rival", "ledger");
const KITTY_NODE = "n.kitty.1";
const RIVAL_NODE = "n.rival.1";

function makeMemorySession(initial: readonly KbNode[]): KbContext {
  const nodes = new Map(initial.map((n) => [n.id, n]));
  let rev = 1;
  const txTail: KbContext["store"]["txTail"] = {
    head: () => rev,
    isCurrent: () => true,
    entries: () => [],
    committedSince: () => null,
    holdsCall: () => false,
    since: () => [],
    append: () => Effect.die("unused"),
  };
  const store: KbContext["store"] = {
    path: "memory",
    closeEffect: Effect.void,
    changes: null as never,
    loadEffect: Effect.sync(() => [...nodes.values()]),
    fingerprint: Effect.sync(() => String(rev)),
    txTail,
    commitEffect: (tx) =>
      Effect.sync(() => {
        const base = String(rev);
        for (const id of tx.deletes) nodes.delete(id);
        for (const node of tx.upserts) nodes.set(node.id, node);
        rev += 1;
        return { base, fingerprint: String(rev), tx, record: null, writes: [] };
      }),
  };
  const index = new GraphIndex([...initial], { derived: [] });
  const ctx: KbContext = {
    root: "/tmp/memory-lock-gate",
    store,
    index,
    log: {
      refresh: () => {},
      head: () => 0,
      entries: () => [],
      subscribe: () => () => {},
    } as never,
    get nodes() {
      return index.storedNodes();
    },
  };
  noteStoreSynced(ctx, String(rev));
  return ctx;
}

function lockFixtureNodes(): KbNode[] {
  const node = (id: string, text: string, props: KbNode["props"] = {}): KbNode => ({
    id,
    text,
    props,
    children: [],
    createdAt: AT,
    updatedAt: AT,
  });
  return [
    node(extensionNodeId("kitty"), "Kitty"),
    node(extensionNodeId("rival"), "Rival"),
    node(KITTY_LOCK, "Kitty lock", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.lockTag }],
      [SYSTEM_IDS.lockHolderField]: [{ t: "ref", v: extensionNodeId("kitty") }],
      [SYSTEM_IDS.lockKeepsField]: [{ t: "ref", v: SYSTEM_IDS.lockKeepsNode }],
    }),
    node(RIVAL_LOCK, "Rival lock", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.lockTag }],
      [SYSTEM_IDS.lockHolderField]: [{ t: "ref", v: extensionNodeId("rival") }],
      [SYSTEM_IDS.lockKeepsField]: [{ t: "ref", v: SYSTEM_IDS.lockKeepsNode }],
    }),
    node(KITTY_NODE, "Kitty original", {
      [SYSTEM_IDS.locksField]: [{ t: "ref", v: KITTY_LOCK }],
    }),
    node(RIVAL_NODE, "Rival original", {
      [SYSTEM_IDS.locksField]: [{ t: "ref", v: RIVAL_LOCK }],
    }),
  ];
}

const anySchema = { parse: (v: unknown) => v };

function writeAction(
  id: string,
  source: string,
  effect: (input: unknown) => Effect.Effect<unknown, DomainError, KbStore>,
): RegisteredAction<KbStore> {
  return {
    def: {
      id,
      title: id,
      description: id,
      mode: { kind: "write" },
      inputSchema: anySchema,
      outputSchema: anySchema,
    },
    effect,
    source,
    aliases: [],
  };
}

function callOf(id: string): ActionInvocation {
  return { id, input: {}, actor: "human", approved: true };
}

function editTx(ctx: KbContext, id: string, text: string): StoreTx {
  const current = present(ctx.index.getNode(id), `node ${id}`);
  return { upserts: [{ ...current, text, updatedAt: AT }], deletes: [] };
}

describe("host-stamped acting-family authority", () => {
  test("a forged CurrentCall, a copied actor, and an actor used after its action ended are refused", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());

    // 1. Forged public CurrentCall claiming family "kitty" and within ["ext.kitty.edit"].
    const forgedCall: RunningCall = Object.freeze({
      invocation: callOf("ext.kitty.edit"),
      action: { id: "ext.kitty.edit", mode: { kind: "write" as const } },
      family: "kitty",
      within: Object.freeze([Object.freeze({ id: "ext.kitty.edit", family: "kitty" })]),
      scope: "write" as const,
    });
    const forgedCallRef = Context.Reference<RunningCall | null>("kb/CurrentCall", {
      defaultValue: () => null,
    });
    const forgedResult = await Effect.runPromise(
      persistEffect(ctx, editTx(ctx, KITTY_NODE, "Forged CurrentCall")).pipe(
        Effect.provideService(CurrentCall, forgedCall),
        Effect.provideService(forgedCallRef, forgedCall),
        Effect.provideService(KbStore, ctx.store),
        Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }),
      ),
    );
    expect(forgedResult).toBe("forbidden");
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty original");

    // 2. Capture the live Context while ext.kitty.capture runs, test a copied token inside the
    //    action AND replay the exact captured Context after the action ends.
    const capturedContexts: Context.Context<never>[] = [];
    let copiedResult = "unset";
    const guessedAuthorityRef = Context.Reference<unknown>("kb/internal/ActingFamily", {
      defaultValue: () => null,
    });
    const actions = new Map<string, RegisteredAction<KbStore>>([
      [
        "ext.kitty.capture",
        writeAction("ext.kitty.capture", "ext:kitty", () =>
          Effect.gen(function* () {
            capturedContexts.push(yield* Effect.context());
            const liveToken = yield* guessedAuthorityRef;
            // Copying the live token yields a distinct object not present in the private LIVE WeakMap.
            const copiedToken = Object.freeze({ ...(liveToken as Record<string, unknown>) });
            copiedResult = yield* persistEffect(ctx, editTx(ctx, KITTY_NODE, "Copied actor")).pipe(
              Effect.provideService(guessedAuthorityRef, copiedToken),
              Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }),
            );
            return { ok: true };
          }),
        ),
      ],
    ]);

    const receipt = await Effect.runPromise(
      invokeReceiptWith(actions, ctx, callOf("ext.kitty.capture")).pipe(
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(receipt.status).toBe("succeeded");
    expect(copiedResult).toBe("forbidden");
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty original");

    // 3. Replaying the exact captured Context after ext.kitty.capture has ended is refused.
    const saved = present(capturedContexts[0], "captured context");
    const expiredResult = await Effect.runPromise(
      persistEffect(ctx, editTx(ctx, KITTY_NODE, "Expired replay")).pipe(
        Effect.provideContext(saved),
        Effect.provideService(KbStore, ctx.store),
        Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }),
      ),
    );
    expect(expiredResult).toBe("forbidden");
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty original");
  });

  test("two concurrent actions of different families never see each other's authority", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const kittyReady = Deferred.makeUnsafe<Context.Context<never>>();
    const rivalReady = Deferred.makeUnsafe<void>();

    const results: Record<string, string> = {};
    const actions = new Map<string, RegisteredAction<KbStore>>([
      [
        "ext.kitty.concurrent",
        writeAction("ext.kitty.concurrent", "ext:kitty", () =>
          Effect.gen(function* () {
            const ownCtx = yield* Effect.context();
            yield* Deferred.succeed(kittyReady, ownCtx);
            yield* Deferred.await(rivalReady);
            results.kittyOnOwn = yield* persistEffect(
              ctx,
              editTx(ctx, KITTY_NODE, "Kitty own concurrent edit"),
            ).pipe(Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }));
            results.kittyOnRival = yield* persistEffect(
              ctx,
              editTx(ctx, RIVAL_NODE, "Kitty stealing Rival"),
            ).pipe(Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }));
            return { ok: true };
          }),
        ),
      ],
      [
        "ext.rival.concurrent",
        writeAction("ext.rival.concurrent", "ext:rival", () =>
          Effect.gen(function* () {
            const leakedKittyCtx = yield* Deferred.await(kittyReady);
            yield* Deferred.succeed(rivalReady, undefined);
            results.rivalOnOwn = yield* persistEffect(
              ctx,
              editTx(ctx, RIVAL_NODE, "Rival own concurrent edit"),
            ).pipe(Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }));
            results.rivalOnKitty = yield* persistEffect(
              ctx,
              editTx(ctx, KITTY_NODE, "Rival stealing Kitty"),
            ).pipe(Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }));
            // Even replaying Kitty's live Context on Rival's fiber while Kitty is still running is refused.
            results.rivalWithLeakedKittyCtx = yield* persistEffect(
              ctx,
              editTx(ctx, KITTY_NODE, "Cross-fiber replay"),
            ).pipe(
              Effect.provideContext(leakedKittyCtx),
              Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }),
            );
            return { ok: true };
          }),
        ),
      ],
    ]);

    const [r1, r2] = await Effect.runPromise(
      Effect.all(
        [
          invokeReceiptWith(actions, ctx, callOf("ext.kitty.concurrent")),
          invokeReceiptWith(actions, ctx, callOf("ext.rival.concurrent")),
        ],
        { concurrency: "unbounded" },
      ).pipe(Effect.provideService(KbStore, ctx.store)),
    );
    expect(r1.status).toBe("succeeded");
    expect(r2.status).toBe("succeeded");
    expect(results).toEqual({
      kittyOnOwn: "succeeded",
      kittyOnRival: "forbidden",
      rivalOnOwn: "succeeded",
      rivalOnKitty: "forbidden",
      rivalWithLeakedKittyCtx: "forbidden",
    });
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty own concurrent edit");
    expect(ctx.index.getNode(RIVAL_NODE)?.text).toBe("Rival own concurrent edit");
  });
});
