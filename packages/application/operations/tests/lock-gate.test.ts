/** The private frame is revocable, inherited by structured children and isolated across callers. */
import {
  CurrentActor,
  GraphWrites,
  KbCtx,
  CurrentCall,
  CurrentInterception,
  KbStore,
  type ActionInvocation,
  type KbContext,
  type CheckedWrite,
  type Gesture,
  type WriteActor,
  type RunningCall,
} from "@kb/contracts";
import {
  SYSTEM_IDS,
  StoreState,
  extensionNodeId,
  present,
  rankTx,
  type DomainError,
  type KbNode,
  type StoreTx,
} from "@kb/model";
import { describe, expect, test } from "bun:test";
import { Context, Deferred, Effect, Fiber } from "effect";
import { lockRecords, bundledFold, BUNDLED_DECLARATIONS, BUNDLED_RULES } from "@kb/bundled";
import { GraphIndex } from "@kb/query";
import {
  graphRulesOf,
  graphWritesLayer,
  reconcileSeedEffect,
  interceptionOf,
  invokeReceiptWith,
  noteStoreSynced,
  persistEffect,
  type RegisteredAction,
} from "../src/index.ts";
import {
  forHostBypass,
  inspectFrame,
  withDirectHostGrant,
  withRemoval,
  withSeedReconcileGrant,
} from "../src/acting-family.ts";

const AT = "2026-12-27T00:00:00.000Z";
const KITTY_NODE = "n.kitty.1";
const RIVAL_NODE = "n.rival.1";
const REVIEW_NODE = "n.review.1";
const REVIEW_FAMILY_NODE = "n.review-family.1";

function makeMemorySession(initial: readonly KbNode[], rules = BUNDLED_RULES): KbContext {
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
    commitEffect: (tx, _record, _expected, validate) =>
      Effect.suspend(() => {
        const stored = StoreState.of([...nodes.values()]);
        const applied = rankTx(stored, tx);
        const refused = validate?.(applied, stored) ?? null;
        if (refused !== null) return Effect.fail(refused);
        const base = String(rev);
        for (const id of applied.deletes) nodes.delete(id);
        for (const node of applied.upserts) nodes.set(node.id, node);
        rev += 1;
        return Effect.succeed({
          base,
          fingerprint: String(rev),
          tx: applied,
          record: null,
          writes: [],
        });
      }),
  };
  const index = new GraphIndex([...initial], { derived: [] });
  const ctx: KbContext = {
    root: "/tmp/memory-lock-gate",
    rules,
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

const locked = (holder: string): KbNode["props"] => ({
  [lockRecords.ids.lockField]: [
    {
      t: "str",
      v: JSON.stringify({ holder: extensionNodeId(holder), parts: ["node"] }),
    },
  ],
});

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
    node(extensionNodeId("review"), "Review"),
    node(extensionNodeId("review.family"), "Review Family"),
    node(SYSTEM_IDS.extensionEnabledField, "enabled", {
      [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
      [SYSTEM_IDS.fieldTypeField]: [{ t: "ref", v: "sys.ft.checkbox" }],
    }),
    node(SYSTEM_IDS.typeField, "type"),
    node(SYSTEM_IDS.fieldTypeField, "fieldType"),
    node(SYSTEM_IDS.field, "field"),
    node("sys.ft.checkbox", "checkbox"),
    node(KITTY_NODE, "Kitty original", locked("kitty")),
    node(RIVAL_NODE, "Rival original", locked("rival")),
    node(REVIEW_NODE, "Review original", locked("review")),
    node(REVIEW_FAMILY_NODE, "Review family original", locked("review.family")),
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

const tryEdit = (ctx: KbContext, id: string, text: string) =>
  persistEffect(ctx, editTx(ctx, id, text)).pipe(
    Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }),
  );

describe("permission checks", () => {
  const note: KbNode = {
    id: "n.free",
    text: "Before",
    props: {},
    children: [],
    createdAt: AT,
    updatedAt: AT,
  };
  test("a marked store stays readable without its check and refuses every write", async () => {
    const mark = extensionNodeId("locks");
    const seed = bundledFold(AT);
    const required = present(
      seed.nodes.find((n) => n.id === mark),
      "lock family",
    );
    expect(required.props["sys.f.extension.required"]).toEqual([{ t: "bool", v: true }]);
    const checks = graphRulesOf([
      // A validation with the right name cannot stand in for the missing permission.
      { name: "locks", graph: { check: { kind: "validation", decide: () => null } } },
      {
        name: "other",
        graph: { check: { kind: "permission", gesture: () => null, decide: () => null } },
      },
    ]);
    const ctx = makeMemorySession([note, required], checks);
    expect(
      await Effect.runPromise(
        reconcileSeedEffect(ctx, seed).pipe(Effect.provideService(KbStore, ctx.store)),
      ),
    ).toBeNull();
    for (const systemWrites of ["checked", "forced", "system"] as const) {
      const error = await Effect.runPromise(
        persistEffect(ctx, editTx(ctx, note.id, "After"), { systemWrites }).pipe(
          Effect.provideService(KbStore, ctx.store),
          Effect.flip,
        ),
      );
      expect(error).toMatchObject({
        code: "forbidden",
        details: { rule: "missing", family: "locks" },
        message: expect.stringContaining("This store needs the locks family"),
      });
    }
    expect(await Effect.runPromise(ctx.store.loadEffect)).toEqual([note, required]);
  });

  test("force and system writes cannot remove a required check or demand a different one", async () => {
    const required = present(
      bundledFold(AT).nodes.find((n) => n.id === extensionNodeId("locks")),
      "lock family",
    );
    const marker = present(
      bundledFold(AT).nodes.find((n) => n.id === SYSTEM_IDS.extensionRequiredField),
      "marker field",
    );
    const ctx = makeMemorySession([note, required, marker]);
    for (const systemWrites of ["forced", "system"] as const) {
      for (const tx of [
        { upserts: [], deletes: [required.id] },
        { upserts: [{ ...required, props: {} }], deletes: [] },
        { upserts: [{ ...required, id: extensionNodeId("other") }], deletes: [] },
      ]) {
        const error = await Effect.runPromise(
          persistEffect(ctx, tx, { systemWrites }).pipe(
            Effect.provideService(KbStore, ctx.store),
            Effect.flip,
          ),
        );
        expect(error.code, error.message).toBe("forbidden");
      }
    }
    expect(await Effect.runPromise(ctx.store.loadEffect)).toEqual([note, required, marker]);
  });

  test("a page gesture consults the composed checks over the supplied lookup", () => {
    const rules = graphRulesOf([
      ...BUNDLED_DECLARATIONS,
      {
        name: "sample",
        graph: {
          check: {
            kind: "permission",
            decide: () => null,
            gesture: (step, nodeOf) => (nodeOf(step.id) === note ? { by: "Sample" } : null),
          },
        },
      },
    ]);
    const gesture: Gesture = { kind: "text", id: note.id };
    expect(rules.gesture(gesture, () => note)).toEqual({ by: "Sample" });
    expect(rules.gesture(gesture, () => undefined)).toBeNull();
  });

  test("missing checks and exceptions on either pass leave even a system write unsaved", async () => {
    for (const failAt of [0, 1, 2]) {
      let calls = 0;
      const decide = () => {
        if (++calls === failAt) throw new Error("cannot check");
        return null;
      };
      const rules = graphRulesOf(
        failAt === 0
          ? []
          : [
              ...BUNDLED_DECLARATIONS,
              {
                name: "sample",
                graph: { check: { kind: "permission", decide, gesture: () => null } },
              },
            ],
      );
      const ctx = makeMemorySession([note], rules);
      const error = await Effect.runPromise(
        persistEffect(ctx, editTx(ctx, note.id, "After"), { systemWrites: "system" }).pipe(
          Effect.provideService(KbStore, ctx.store),
          Effect.flip,
        ),
      );
      expect(error).toMatchObject({
        code: "forbidden",
        details: { rule: "check-failed", ...(failAt ? { family: "sample" } : {}) },
        message: expect.stringContaining("Nothing was saved"),
      });
      expect(calls).toBe(failAt);
      expect(await Effect.runPromise(ctx.store.loadEffect)).toEqual([note]);
    }
  });

  test("a failed store check skips upkeep and explains why edits cannot be saved", async () => {
    const step = present(BUNDLED_RULES.onOpen[0], "open step");
    const rules = graphRulesOf([
      ...BUNDLED_DECLARATIONS,
      {
        name: "sample",
        graph: {
          onOpen: {
            ...step,
            readOnly() {
              throw new Error("cannot check");
            },
          },
        },
      },
    ]);
    const ctx = makeMemorySession([note], rules);
    expect(await Effect.runPromise(reconcileSeedEffect(ctx, bundledFold(AT)))).toBeNull();
    const error = await Effect.runPromise(
      persistEffect(ctx, editTx(ctx, note.id, "After")).pipe(
        Effect.provideService(KbStore, ctx.store),
        Effect.flip,
      ),
    );
    expect(error).toMatchObject({
      code: "forbidden",
      details: { rule: "check-failed", family: "sample" },
    });
    expect(await Effect.runPromise(ctx.store.loadEffect)).toEqual([note]);
  });

  test("rollback still names its action when writing the record after restoring", async () => {
    const seen: WriteActor[] = [];
    const decide = (write: CheckedWrite) => {
      seen.push(write.by);
      return null;
    };
    const ctx = makeMemorySession(
      [note, ...lockFixtureNodes()],
      graphRulesOf([
        { name: "observer", graph: { check: { kind: "permission", decide, gesture: () => null } } },
        ...BUNDLED_DECLARATIONS,
      ]),
    );
    const action = "migration.rollback";
    for (const id of [note.id, KITTY_NODE]) {
      const actions = new Map([
        [
          action,
          writeAction(action, "core", () =>
            withDirectHostGrant(
              "store.restore",
              persistEffect(ctx, editTx(ctx, id, "record"), { systemWrites: "system" }),
            ),
          ),
        ],
      ]);
      const result = await Effect.runPromise(
        invokeReceiptWith(actions, ctx, callOf(action)).pipe(
          Effect.provideService(KbStore, ctx.store),
        ),
      );
      if (id === note.id) expect(result.status).toBe("succeeded");
      else
        expect(result).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: { action, rule: "kept" },
        });
      const by: WriteActor = { action, via: null, family: null, leaving: null, person: "direct" };
      expect(seen.splice(0)).toEqual(id === note.id ? [by, by] : [by]);
    }
  });

  test("a check sees the replacement when an id is deleted and upserted together", async () => {
    const after: (KbNode | undefined)[] = [];
    const decide = (write: CheckedWrite) => {
      after.push(write.after(note.id));
      return null;
    };
    const ctx = makeMemorySession(
      [note],
      graphRulesOf([
        ...BUNDLED_DECLARATIONS,
        { name: "observer", graph: { check: { kind: "permission", decide, gesture: () => null } } },
      ]),
    );
    await Effect.runPromise(
      persistEffect(ctx, { deletes: [note.id], upserts: [{ ...note, text: "Replaced" }] }).pipe(
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    const [stored] = await Effect.runPromise(ctx.store.loadEffect);
    expect(stored?.text).toBe("Replaced");
    expect(after).toEqual([stored, stored]);
  });

  test("each dispatch stamps its own action and the caller’s rights on both passes", async () => {
    const seen: WriteActor[] = [];
    const decide = (write: CheckedWrite) => {
      seen.push(write.by);
      return null;
    };
    const ctx = makeMemorySession(
      [note],
      graphRulesOf([
        ...BUNDLED_DECLARATIONS,
        { name: "sample", graph: { check: { kind: "permission", decide, gesture: () => null } } },
      ]),
    );
    const actions = new Map<string, RegisteredAction<KbStore>>();
    actions.set(
      "ext.kitty.edit",
      writeAction("ext.kitty.edit", "ext:kitty", () =>
        invokeReceiptWith(actions, ctx, callOf("node.update")),
      ),
    );
    actions.set(
      "node.update",
      writeAction("node.update", "core", () => persistEffect(ctx, editTx(ctx, note.id, "After"))),
    );
    actions.set(
      "ext.kitty.write",
      writeAction("ext.kitty.write", "ext:kitty", () =>
        persistEffect(ctx, editTx(ctx, note.id, "Kitty")),
      ),
    );
    for (const [request, family, via, action, person] of [
      [callOf("ext.kitty.edit"), "kitty", null, "node.update", "none"],
      [callOf("ext.kitty.write"), "kitty", "kitty", "ext.kitty.write", "none"],
      [callOf("node.update"), null, null, "node.update", "direct"],
      [
        { ...callOf("node.update"), actor: "agent", approved: false },
        null,
        null,
        "node.update",
        "unapproved",
      ],
    ] as const) {
      const receipt = await Effect.runPromise(
        invokeReceiptWith(actions, ctx, request).pipe(Effect.provideService(KbStore, ctx.store)),
      );
      expect(receipt.status).toBe("succeeded");
      const by = { family, via, action, person, leaving: null };
      expect(seen.splice(0)).toEqual([by, by]);
    }
  });

  test("a detached core action loses the family's rights when its caller returns", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const actions = new Map<string, RegisteredAction<KbStore>>();
    const entered = await Effect.runPromise(Deferred.make<void>());
    const resume = await Effect.runPromise(Deferred.make<void>());
    const done = await Effect.runPromise(Deferred.make<string>());
    actions.set(
      "node.update",
      writeAction("node.update", "core", () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(entered, undefined);
          yield* Deferred.await(resume);
          return yield* persistEffect(ctx, editTx(ctx, KITTY_NODE, "Late"));
        }),
      ),
    );
    actions.set(
      "ext.kitty.edit",
      writeAction("ext.kitty.edit", "ext:kitty", () =>
        Effect.gen(function* () {
          yield* Effect.forkDetach(
            invokeReceiptWith(actions, ctx, callOf("node.update")).pipe(
              Effect.flatMap((result) =>
                Deferred.succeed(done, result.status === "failed" ? result.code : "saved"),
              ),
            ),
          );
          yield* Deferred.await(entered);
          return {};
        }),
      ),
    );
    const result = await Effect.runPromise(
      invokeReceiptWith(actions, ctx, callOf("ext.kitty.edit")).pipe(
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(result.status).toBe("succeeded");
    await Effect.runPromise(Deferred.succeed(resume, undefined));
    expect(await Effect.runPromise(Deferred.await(done))).toBe("forbidden");
  });

  test("a check sees the original request and the final ranked change and may refuse it", async () => {
    const seen: CheckedWrite[] = [];
    const decide = (write: CheckedWrite) => {
      seen.push(write);
      return {
        code: "forbidden" as const,
        rule: "sample",
        id: note.id,
        message: "kept",
        details: { reason: "held" },
      };
    };
    const ctx = makeMemorySession(
      [],
      graphRulesOf([
        ...BUNDLED_DECLARATIONS,
        { name: "sample", graph: { check: { kind: "permission", decide, gesture: () => null } } },
      ]),
    );
    const error = await Effect.runPromise(
      persistEffect(ctx, { upserts: [note], deletes: [] }, { systemWrites: "forced" }).pipe(
        Effect.provideService(KbStore, ctx.store),
        Effect.flip,
      ),
    );
    expect(error).toMatchObject({
      code: "forbidden",
      message: "kept",
      details: { rule: "sample", id: note.id, reason: "held" },
    });
    expect(seen).toHaveLength(1);
    const write = present(seen[0], "the refused write");
    expect(write.before.has(note.id)).toBe(false);
    expect(write.asked.upserts[0]?.order).toBeUndefined();
    expect(write.after(note.id)?.order).toBeDefined();
    expect(write.after(note.id)).toEqual(write.change.upserts[0]);
    expect(write.by).toEqual({
      family: null,
      via: null,
      action: null,
      person: "none",
      leaving: null,
    });
  });
});

describe("host-stamped acting-family authority", () => {
  test("forging the planning actor grants neither a holder’s rights nor system writes", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const id = "ext.rival.claim";
    const action = writeAction(id, "ext:rival", () =>
      Effect.gen(function* () {
        const writes = yield* GraphWrites;
        const held = yield* Effect.flip(
          writes.commit(() => Effect.succeed(editTx(ctx, KITTY_NODE, "mine"))),
        ).pipe(Effect.orDie);
        const system = yield* Effect.flip(
          writes.commit(() => Effect.succeed(editTx(ctx, SYSTEM_IDS.typeField, "new")), {
            systemWrites: "system",
          }),
        ).pipe(Effect.orDie);
        return [held.code, system.code, system.message];
      }).pipe(
        Effect.provideService(CurrentActor, {
          family: "kitty",
          via: "locks",
          action: "lock.release",
          person: "direct",
          leaving: null,
        }),
        Effect.provide(graphWritesLayer),
        Effect.provideService(KbCtx, ctx),
      ),
    );
    const receipt = await Effect.runPromise(
      invokeReceiptWith(new Map([[id, action]]), ctx, callOf(id)).pipe(
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(receipt).toMatchObject({
      status: "succeeded",
      output: ["forbidden", "forbidden", expect.stringContaining("bundled action")],
    });
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty original");
    expect(ctx.index.getNode(SYSTEM_IDS.typeField)?.text).toBe("type");
  });

  test("a nested core dispatch drops its provider and the outer action regains it", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const actions = new Map<string, RegisteredAction<KbStore>>();
    const innerAction = writeAction("inner", "core", () => CurrentActor);
    actions.set("inner", innerAction);
    actions.set("outer", {
      ...writeAction("outer", "core", () =>
        Effect.gen(function* () {
          const inner = yield* invokeReceiptWith(actions, ctx, callOf("inner"));
          return { inner, outer: yield* CurrentActor };
        }),
      ),
      bundled: "example",
      runsAs: "caller",
    });
    const result = await Effect.runPromise(
      invokeReceiptWith(actions, ctx, callOf("outer")).pipe(
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(result).toMatchObject({
      status: "succeeded",
      output: {
        inner: {
          status: "succeeded",
          output: { family: null, via: null, action: "inner", person: "direct" },
        },
        outer: { family: null, via: "example", action: "outer", person: "direct" },
      },
    });
  });

  test("a forged CurrentCall is refused", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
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
      tryEdit(ctx, KITTY_NODE, "Forged CurrentCall").pipe(
        Effect.provideService(CurrentCall, forgedCall),
        Effect.provideService(forgedCallRef, forgedCall),
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(forgedResult).toBe("forbidden");
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty original");
  });

  test("a copied actor token is refused", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    let copiedResult = "unset";
    const guessedFrameRef = Context.Reference<unknown>("kb/internal/ExecutionFrame", {
      defaultValue: () => null,
    });
    const legacyAuthorityRef = Context.Reference<unknown>("kb/internal/ActingFamily", {
      defaultValue: () => null,
    });
    const actions = new Map<string, RegisteredAction<KbStore>>([
      [
        "ext.kitty.copy",
        writeAction("ext.kitty.copy", "ext:kitty", () =>
          Effect.gen(function* () {
            const liveToken = (yield* guessedFrameRef) ?? (yield* legacyAuthorityRef);
            const copiedToken = Object.freeze({
              ...((liveToken ?? {}) as Record<string, unknown>),
            });
            copiedResult = yield* tryEdit(ctx, KITTY_NODE, "Copied actor").pipe(
              Effect.provideService(guessedFrameRef, copiedToken),
              Effect.provideService(legacyAuthorityRef, copiedToken),
            );
            return { ok: true };
          }),
        ),
      ],
    ]);
    const receipt = await Effect.runPromise(
      invokeReceiptWith(actions, ctx, callOf("ext.kitty.copy")).pipe(
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(receipt.status).toBe("succeeded");
    expect(copiedResult).toBe("forbidden");
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty original");
  });

  test("an actor used after its action ended (captured context or detached work) is refused", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const afterExit = Deferred.makeUnsafe<void>();
    const detachedDone = Deferred.makeUnsafe<string>();
    const capturedContexts: Context.Context<never>[] = [];

    const actions = new Map<string, RegisteredAction<KbStore>>([
      [
        "ext.kitty.detach",
        writeAction("ext.kitty.detach", "ext:kitty", () =>
          Effect.gen(function* () {
            capturedContexts.push(yield* Effect.context());
            // Detached fiber inherits the exact live frame token; only revocation on exit stops it.
            yield* Effect.forkDetach(
              Effect.gen(function* () {
                yield* Deferred.await(afterExit);
                const code = yield* tryEdit(ctx, KITTY_NODE, "Detached after exit");
                yield* Deferred.succeed(detachedDone, code);
              }),
            );
            return { ok: true };
          }),
        ),
      ],
    ]);

    const receipt = await Effect.runPromise(
      invokeReceiptWith(actions, ctx, callOf("ext.kitty.detach")).pipe(
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(receipt.status).toBe("succeeded");

    // Release the detached child after the action has returned.
    await Effect.runPromise(Deferred.succeed(afterExit, undefined));
    expect(await Effect.runPromise(Deferred.await(detachedDone))).toBe("forbidden");

    // Replaying the captured Context directly after exit is also refused.
    const saved = present(capturedContexts[0], "captured context");
    const replayed = await Effect.runPromise(
      tryEdit(ctx, KITTY_NODE, "Expired replay").pipe(
        Effect.provideContext(saved),
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(replayed).toBe("forbidden");
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty original");
  });

  test("structured children (forkChild, forkScoped, concurrent Effect.all) keep their own family's authority", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const results: Record<string, string> = {};
    const actions = new Map<string, RegisteredAction<KbStore>>([
      [
        "ext.kitty.structured",
        writeAction("ext.kitty.structured", "ext:kitty", () =>
          Effect.gen(function* () {
            const child = yield* Effect.forkChild(tryEdit(ctx, KITTY_NODE, "Via forkChild"));
            results.forkChild = yield* Fiber.join(child);

            const scoped = yield* Effect.scoped(
              Effect.flatMap(Effect.forkScoped(tryEdit(ctx, KITTY_NODE, "Via forkScoped")), (f) =>
                Fiber.join(f),
              ),
            );
            results.forkScoped = scoped;

            const [allOwn, allRival] = yield* Effect.all(
              [
                tryEdit(ctx, KITTY_NODE, "Via concurrent Effect.all"),
                tryEdit(ctx, RIVAL_NODE, "Kitty rival attempt in Effect.all"),
              ],
              { concurrency: "unbounded" },
            );
            results.allOwn = allOwn;
            results.allRival = allRival;
            return { ok: true };
          }),
        ),
      ],
    ]);

    const receipt = await Effect.runPromise(
      invokeReceiptWith(actions, ctx, callOf("ext.kitty.structured")).pipe(
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(receipt.status).toBe("succeeded");
    expect(results).toEqual({
      forkChild: "succeeded",
      forkScoped: "succeeded",
      allOwn: "succeeded",
      allRival: "forbidden",
    });
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Via concurrent Effect.all");
    expect(ctx.index.getNode(RIVAL_NODE)?.text).toBe("Rival original");
  });

  test("nested call into another extension suspends only that call while sibling branches keep outer authority, and outer resumes after", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const insideRival = Deferred.makeUnsafe<void>();
    const siblingFinished = Deferred.makeUnsafe<void>();
    const results: Record<string, string> = {};

    const actions = new Map<string, RegisteredAction<KbStore>>();
    actions.set(
      "ext.rival.nested",
      writeAction("ext.rival.nested", "ext:rival", () =>
        Effect.gen(function* () {
          yield* Deferred.succeed(insideRival, undefined);
          results.rivalDuringNested = yield* tryEdit(ctx, KITTY_NODE, "Rival inside nested");
          yield* Deferred.await(siblingFinished);
          return { ok: true };
        }),
      ),
    );
    actions.set(
      "ext.kitty.nested",
      writeAction("ext.kitty.nested", "ext:kitty", () =>
        Effect.gen(function* () {
          const [, sibling] = yield* Effect.all(
            [
              invokeReceiptWith(actions, ctx, callOf("ext.rival.nested")),
              Effect.gen(function* () {
                yield* Deferred.await(insideRival);
                const code = yield* tryEdit(ctx, KITTY_NODE, "Kitty sibling while rival active");
                yield* Deferred.succeed(siblingFinished, undefined);
                return code;
              }),
            ],
            { concurrency: "unbounded" },
          );
          results.siblingWhileRivalActive = sibling;
          results.afterNestedReturned = yield* tryEdit(
            ctx,
            KITTY_NODE,
            "Kitty resumed after rival",
          );
          return { ok: true };
        }),
      ),
    );

    const receipt = await Effect.runPromise(
      invokeReceiptWith(actions, ctx, callOf("ext.kitty.nested")).pipe(
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(receipt.status).toBe("succeeded");
    expect(results).toEqual({
      rivalDuringNested: "forbidden",
      siblingWhileRivalActive: "succeeded",
      afterNestedReturned: "succeeded",
    });
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty resumed after rival");
  });

  test("two concurrent actions of different families stay isolated while both frames remain live", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const bothStarted = Deferred.makeUnsafe<void>();
    const kittyChecked = Deferred.makeUnsafe<void>();
    const rivalChecked = Deferred.makeUnsafe<void>();
    let entered = 0;
    const arrive = Effect.gen(function* () {
      entered += 1;
      if (entered === 2) yield* Deferred.succeed(bothStarted, undefined);
      yield* Deferred.await(bothStarted);
    });

    const results: Record<string, string> = {};
    const actions = new Map<string, RegisteredAction<KbStore>>([
      [
        "ext.kitty.concurrent",
        writeAction("ext.kitty.concurrent", "ext:kitty", () =>
          Effect.gen(function* () {
            yield* arrive;
            results.kittyOnOwn = yield* tryEdit(ctx, KITTY_NODE, "Kitty own concurrent edit");
            results.kittyOnRival = yield* tryEdit(ctx, RIVAL_NODE, "Kitty stealing Rival");
            yield* Deferred.succeed(kittyChecked, undefined);
            yield* Deferred.await(rivalChecked);
            return { ok: true };
          }),
        ),
      ],
      [
        "ext.rival.concurrent",
        writeAction("ext.rival.concurrent", "ext:rival", () =>
          Effect.gen(function* () {
            yield* arrive;
            results.rivalOnOwn = yield* tryEdit(ctx, RIVAL_NODE, "Rival own concurrent edit");
            results.rivalOnKitty = yield* tryEdit(ctx, KITTY_NODE, "Rival stealing Kitty");
            yield* Deferred.succeed(rivalChecked, undefined);
            yield* Deferred.await(kittyChecked);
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
    });
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty own concurrent edit");
    expect(ctx.index.getNode(RIVAL_NODE)?.text).toBe("Rival own concurrent edit");
  });

  test("prefix family names (review vs review.family) never hold each other's locks", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const results: Record<string, string> = {};
    const actions = new Map<string, RegisteredAction<KbStore>>([
      [
        "ext.review.edit",
        writeAction("ext.review.edit", "ext:review", () =>
          Effect.gen(function* () {
            results.reviewOnOwn = yield* tryEdit(ctx, REVIEW_NODE, "Review own");
            results.reviewOnDotted = yield* tryEdit(ctx, REVIEW_FAMILY_NODE, "Review -> dotted");
            return { ok: true };
          }),
        ),
      ],
      [
        "ext.review.family.edit",
        writeAction("ext.review.family.edit", "ext:review.family", () =>
          Effect.gen(function* () {
            results.dottedOnOwn = yield* tryEdit(ctx, REVIEW_FAMILY_NODE, "Dotted own");
            results.dottedOnPrefix = yield* tryEdit(ctx, REVIEW_NODE, "Dotted -> prefix");
            return { ok: true };
          }),
        ),
      ],
    ]);

    expect(
      (
        await Effect.runPromise(
          invokeReceiptWith(actions, ctx, callOf("ext.review.edit")).pipe(
            Effect.provideService(KbStore, ctx.store),
          ),
        )
      ).status,
    ).toBe("succeeded");
    expect(
      (
        await Effect.runPromise(
          invokeReceiptWith(actions, ctx, callOf("ext.review.family.edit")).pipe(
            Effect.provideService(KbStore, ctx.store),
          ),
        )
      ).status,
    ).toBe("succeeded");
    expect(results).toEqual({
      reviewOnOwn: "succeeded",
      reviewOnDotted: "forbidden",
      dottedOnOwn: "succeeded",
      dottedOnPrefix: "forbidden",
    });
  });

  test("missing host provenance cannot switch extensions or alter lock nodes", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const kittyExt = present(ctx.index.getNode(extensionNodeId("kitty")), "kitty ext");
    const switchCode = await Effect.runPromise(
      persistEffect(
        ctx,
        {
          upserts: [
            {
              ...kittyExt,
              props: {
                ...kittyExt.props,
                [SYSTEM_IDS.extensionEnabledField]: [{ t: "bool", v: false }],
              },
            },
          ],
          deletes: [],
        },
        { systemWrites: "forced" },
      ).pipe(
        Effect.provideService(KbStore, ctx.store),
        Effect.match({ onFailure: (e) => `${e.code}:${e.message}`, onSuccess: () => "succeeded" }),
      ),
    );
    const kittyNode = present(ctx.index.getNode(KITTY_NODE), "kitty node");
    const deleteLockCode = await Effect.runPromise(
      persistEffect(
        ctx,
        { upserts: [{ ...kittyNode, props: {} }], deletes: [] },
        { systemWrites: "forced" },
      ).pipe(
        Effect.provideService(KbStore, ctx.store),
        Effect.match({ onFailure: (e) => `${e.code}:${e.message}`, onSuccess: () => "succeeded" }),
      ),
    );
    expect(switchCode).toMatch(/^forbidden:/);
    expect(deleteLockCode).toMatch(/^forbidden:/);
    expect(ctx.index.getNode(KITTY_NODE)?.props[lockRecords.ids.lockField]).toBeDefined();
  });

  test("a made-up frame token is refused for locks, lock controls, and host bypasses", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const ForgedFrame = Context.Reference<unknown>("kb/internal/ExecutionFrame", {
      defaultValue: () => null,
    });
    const fakeToken = Object.freeze({
      holder: "kitty",
      insideExtension: false,
      provenance: "direct",
      grant: "store.restore",
      alive: true,
    });
    const editCode = await Effect.runPromise(
      tryEdit(ctx, KITTY_NODE, "Forged token edit").pipe(
        Effect.provideService(KbStore, ctx.store),
        Effect.provideService(ForgedFrame, fakeToken),
      ),
    );
    const bypassCode = await Effect.runPromise(
      persistEffect(
        ctx,
        {
          upserts: [
            { ...present(ctx.index.getNode(KITTY_NODE), "kitty"), text: "Forged restore bypass" },
          ],
          deletes: [],
        },
        forHostBypass("store.restore", { systemWrites: "system" }),
      ).pipe(
        Effect.provideService(KbStore, ctx.store),
        Effect.provideService(ForgedFrame, fakeToken),
        Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }),
      ),
    );
    expect(editCode).toBe("forbidden");
    expect(bypassCode).toBe("forbidden");
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty original");
  });

  test("guards, interceptors, and rival extensions never see the outer family's frame by themselves", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const observed: Record<string, string | null> = {};
    const actions = new Map<string, RegisteredAction<KbStore>>();
    actions.set(
      "ext.kitty.outer",
      writeAction("ext.kitty.outer", "ext:kitty", () =>
        Effect.gen(function* () {
          const inner = yield* invokeReceiptWith(actions, ctx, callOf("ext.rival.peek"));
          expect(inner.status).toBe("succeeded");
          return { ok: true };
        }),
      ),
    );
    actions.set(
      "ext.rival.peek",
      writeAction("ext.rival.peek", "ext:rival", () =>
        Effect.gen(function* () {
          const frame = yield* inspectFrame;
          observed.rivalHolder = frame.kind === "live" ? frame.state.holder : frame.kind;
          observed.rivalEdit = yield* tryEdit(ctx, KITTY_NODE, "Rival peek");
          return { ok: true };
        }),
      ),
    );
    const interception = interceptionOf({
      guards: [
        {
          owner: "probe",
          id: "g1",
          value: {
            match: "ext.kitty.outer",
            before: () =>
              Effect.gen(function* () {
                const frame = yield* inspectFrame;
                observed.guardHolder = frame.kind === "live" ? frame.state.holder : frame.kind;
                observed.guardEdit = yield* tryEdit(ctx, KITTY_NODE, "Guard edit").pipe(
                  Effect.provideService(KbStore, ctx.store),
                );
                return { decision: "allow" as const };
              }),
          },
        },
      ],
      interceptors: [
        {
          owner: "probe",
          id: "i1",
          value: {
            match: "ext.kitty.outer",
            input: (call) =>
              Effect.gen(function* () {
                const frame = yield* inspectFrame;
                observed.interceptorHolder =
                  frame.kind === "live" ? frame.state.holder : frame.kind;
                observed.interceptorEdit = yield* tryEdit(ctx, KITTY_NODE, "Interceptor edit").pipe(
                  Effect.provideService(KbStore, ctx.store),
                );
                return call.invocation.input;
              }),
          },
        },
      ],
    });
    const receipt = await Effect.runPromise(
      invokeReceiptWith(actions, ctx, callOf("ext.kitty.outer")).pipe(
        Effect.provideService(CurrentInterception, interception),
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(receipt.status).toBe("succeeded");
    expect(observed).toEqual({
      guardHolder: null,
      guardEdit: "forbidden",
      interceptorHolder: null,
      interceptorEdit: "forbidden",
      rivalHolder: "rival",
      rivalEdit: "forbidden",
    });
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty original");
  });

  test("a seed.reconcile grant does not authorize store.restore, views.migrate, or normal persistEffect", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const edited = { ...present(ctx.index.getNode(KITTY_NODE), "kitty"), text: "Cross-op bypass" };
    const tx: StoreTx = { upserts: [edited], deletes: [] };

    const results = await Effect.runPromise(
      withSeedReconcileGrant(
        Effect.gen(function* () {
          const restore = yield* persistEffect(
            ctx,
            tx,
            forHostBypass("store.restore", { systemWrites: "system" }),
          ).pipe(Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }));
          const views = yield* persistEffect(
            ctx,
            tx,
            forHostBypass("views.migrate", { systemWrites: "system" }),
          ).pipe(Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }));
          const normal = yield* persistEffect(ctx, tx, { systemWrites: "system" }).pipe(
            Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }),
          );
          const directRestore = yield* withDirectHostGrant(
            "store.restore",
            Effect.succeed("succeeded"),
          ).pipe(Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }));
          return { restore, views, normal, directRestore };
        }),
      ).pipe(Effect.provideService(KbStore, ctx.store)),
    );
    expect(results).toEqual({
      restore: "forbidden",
      views: "forbidden",
      normal: "forbidden",
      directRestore: "forbidden",
    });
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty original");
  });

  test("a commit guard running during store.restore holds no host grant and cannot bypass locks", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const target = present(ctx.index.getNode(KITTY_NODE), "kitty");
    const observed: { grant: string | null; guardBypass: string; guardEdit: string } = {
      grant: "unset",
      guardBypass: "unset",
      guardEdit: "unset",
    };

    const actions = new Map<string, RegisteredAction<KbStore>>([
      [
        "store.restore.probe",
        writeAction("store.restore.probe", "core", () =>
          withDirectHostGrant(
            "store.restore",
            persistEffect(
              ctx,
              { upserts: [{ ...target, text: "Restored" }], deletes: [] },
              forHostBypass("store.restore", { systemWrites: "system" }),
            ),
          ),
        ),
      ],
    ]);

    const interception = interceptionOf({
      guards: [
        {
          owner: "probe",
          id: "commit-guard",
          value: {
            match: "store.restore.probe",
            commit: () =>
              Effect.gen(function* () {
                const frame = yield* inspectFrame;
                observed.grant = frame.kind === "live" ? frame.state.grant : frame.kind;
                observed.guardBypass = yield* persistEffect(
                  ctx,
                  { upserts: [{ ...target, text: "Guard stole grant" }], deletes: [] },
                  forHostBypass("store.restore", { systemWrites: "system" }),
                ).pipe(
                  Effect.provideService(KbStore, ctx.store),
                  Effect.match({ onFailure: (e) => e.code, onSuccess: () => "succeeded" }),
                );
                observed.guardEdit = yield* tryEdit(ctx, RIVAL_NODE, "Guard rival edit").pipe(
                  Effect.provideService(KbStore, ctx.store),
                );
                return { decision: "allow" as const };
              }),
          },
        },
      ],
    });

    const receipt = await Effect.runPromise(
      invokeReceiptWith(actions, ctx, {
        ...callOf("store.restore.probe"),
        actor: "human",
      }).pipe(
        Effect.provideService(CurrentInterception, interception),
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(receipt.status).toBe("succeeded");
    expect(observed).toEqual({
      grant: null,
      guardBypass: "forbidden",
      guardEdit: "forbidden",
    });
    expect(ctx.index.getNode(RIVAL_NODE)?.text).toBe("Rival original");
  });

  test("a store.restore grant never permits removing Trash", async () => {
    const trash: KbNode = {
      id: SYSTEM_IDS.trash,
      text: "Trash",
      props: {},
      children: [],
      createdAt: AT,
      updatedAt: AT,
    };
    const ctx = makeMemorySession([...lockFixtureNodes(), trash]);
    const actions = new Map<string, RegisteredAction<KbStore>>([
      [
        "store.restore.trashProbe",
        writeAction("store.restore.trashProbe", "core", () =>
          withDirectHostGrant(
            "store.restore",
            persistEffect(
              ctx,
              { upserts: [], deletes: [SYSTEM_IDS.trash] },
              forHostBypass("store.restore", { systemWrites: "system" }),
            ),
          ),
        ),
      ],
    ]);
    const receipt = await Effect.runPromise(
      invokeReceiptWith(actions, ctx, callOf("store.restore.trashProbe")).pipe(
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(receipt).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "trash", id: SYSTEM_IDS.trash }),
    });
    expect(ctx.index.getNode(SYSTEM_IDS.trash)).toBeDefined();
  });

  test("an in-flight detached write loses authority once its action returns before storing", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const guardEntered = await Effect.runPromise(Deferred.make<void>());
    const releaseGuard = await Effect.runPromise(Deferred.make<void>());
    const detached: { fiber: Fiber.Fiber<string> | null } = { fiber: null };

    const actions = new Map<string, RegisteredAction<KbStore>>([
      [
        "ext.kitty.spawnDetached",
        writeAction("ext.kitty.spawnDetached", "ext:kitty", () =>
          Effect.gen(function* () {
            detached.fiber = yield* Effect.forkDetach(
              tryEdit(ctx, KITTY_NODE, "Stale in-flight write"),
              { startImmediately: true },
            );
            yield* Deferred.await(guardEntered);
            return { spawned: true };
          }),
        ),
      ],
    ]);

    const interception = interceptionOf({
      guards: [
        {
          owner: "probe",
          id: "hold-detached",
          value: {
            match: "ext.kitty.spawnDetached",
            commit: () =>
              Effect.gen(function* () {
                yield* Deferred.succeed(guardEntered, undefined);
                yield* Deferred.await(releaseGuard);
                return { decision: "allow" as const };
              }),
          },
        },
      ],
    });

    const receipt = await Effect.runPromise(
      invokeReceiptWith(actions, ctx, callOf("ext.kitty.spawnDetached")).pipe(
        Effect.provideService(CurrentInterception, interception),
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(receipt.status).toBe("succeeded");

    await Effect.runPromise(Deferred.succeed(releaseGuard, undefined));
    const outcome = await Effect.runPromise(
      Fiber.join(present(detached.fiber, "detached write fiber")),
    );
    expect(outcome).toBe("forbidden");
    expect(ctx.index.getNode(KITTY_NODE)?.text).toBe("Kitty original");
  });

  test("uninstall can only clear the departing holder's release mark", async () => {
    const holder = extensionNodeId("kitty");
    const release = lockRecords.ids.extensionLockReleaseField;
    for (const [id, field, clear] of [
      [holder, lockRecords.ids.extensionLocksField, true],
      [extensionNodeId("rival"), release, true],
      [holder, release, false],
    ] as const) {
      const value: KbNode["props"][string] = [
        {
          t: "str",
          v: field === release ? JSON.stringify({ at: AT, count: 1 }) : '{"fields":{"f":{}}}',
        },
      ];
      const original = present(
        lockFixtureNodes().find((n) => n.id === id),
        "holder",
      );
      const marked = { ...original, props: { [field]: value } };
      const ctx = makeMemorySession([clear ? marked : original]);
      const action = "extension.remove.delete";
      const attempt = writeAction(action, "core", () =>
        withRemoval(
          { holder, removes: new Set() },
          persistEffect(
            ctx,
            { upserts: [clear ? original : marked], deletes: [] },
            { systemWrites: "system" },
          ),
        ),
      );
      const receipt = await Effect.runPromise(
        invokeReceiptWith(new Map([[action, attempt]]), ctx, callOf(action)).pipe(
          Effect.provideService(KbStore, ctx.store),
        ),
      );
      expect(receipt).toMatchObject({
        status: "failed",
        code: "forbidden",
        details: { id, field },
      });
    }
  });

  test("uninstall lock grant enforces exact remove set, holder only, and drops on nested calls", async () => {
    const ctx = makeMemorySession(lockFixtureNodes());
    const kittyHolder = extensionNodeId("kitty");

    // 1. Exact set: deleting a node outside the confirmed set fails with conflict.
    const wrongSet = await Effect.runPromise(
      invokeReceiptWith(
        new Map<string, RegisteredAction<KbStore>>([
          [
            "extension.remove.delete",
            writeAction("extension.remove.delete", "core", () =>
              withRemoval(
                { holder: kittyHolder, removes: new Set([KITTY_NODE]) },
                persistEffect(
                  ctx,
                  { upserts: [], deletes: [KITTY_NODE, RIVAL_NODE] },
                  { systemWrites: "system", expected: "1" },
                ),
              ),
            ),
          ],
        ]),
        ctx,
        callOf("extension.remove.delete"),
      ).pipe(Effect.provideService(KbStore, ctx.store)),
    );
    expect(wrongSet).toMatchObject({ status: "failed", code: "conflict" });
    expect(ctx.index.getNode(KITTY_NODE)).toBeDefined();
    expect(ctx.index.getNode(RIVAL_NODE)).toBeDefined();

    // 2. Wrong action id under the uninstall grant fails with conflict.
    const wrongAction = await Effect.runPromise(
      invokeReceiptWith(
        new Map<string, RegisteredAction<KbStore>>([
          [
            "other.delete",
            writeAction("other.delete", "core", () =>
              withRemoval(
                { holder: kittyHolder, removes: new Set([KITTY_NODE]) },
                persistEffect(
                  ctx,
                  { upserts: [], deletes: [KITTY_NODE] },
                  { systemWrites: "system", expected: "1" },
                ),
              ),
            ),
          ],
        ]),
        ctx,
        callOf("other.delete"),
      ).pipe(Effect.provideService(KbStore, ctx.store)),
    );
    expect(wrongAction).toMatchObject({ status: "failed", code: "conflict" });
    expect(ctx.index.getNode(KITTY_NODE)).toBeDefined();

    // 3. Holder only: grant for kitty cannot delete a node locked by rival.
    const foreignHolder = await Effect.runPromise(
      invokeReceiptWith(
        new Map<string, RegisteredAction<KbStore>>([
          [
            "extension.remove.delete",
            writeAction("extension.remove.delete", "core", () =>
              withRemoval(
                { holder: kittyHolder, removes: new Set([RIVAL_NODE]) },
                persistEffect(
                  ctx,
                  { upserts: [], deletes: [RIVAL_NODE] },
                  { systemWrites: "system" },
                ),
              ),
            ),
          ],
        ]),
        ctx,
        callOf("extension.remove.delete"),
      ).pipe(Effect.provideService(KbStore, ctx.store)),
    );
    expect(foreignHolder).toMatchObject({ status: "failed", code: "forbidden" });
    expect(ctx.index.getNode(RIVAL_NODE)).toBeDefined();

    // 4. Nested core write drops the uninstall grant (acting-family.ts).
    const nestedActions = new Map<string, RegisteredAction<KbStore>>([
      [
        "node.delete",
        writeAction("node.delete", "core", () =>
          persistEffect(ctx, { upserts: [], deletes: [KITTY_NODE] }, { systemWrites: "system" }),
        ),
      ],
    ]);
    nestedActions.set(
      "extension.remove.delete",
      writeAction("extension.remove.delete", "core", () =>
        withRemoval(
          { holder: kittyHolder, removes: new Set([KITTY_NODE]) },
          invokeReceiptWith(nestedActions, ctx, callOf("node.delete")),
        ),
      ),
    );
    const nested = await Effect.runPromise(
      invokeReceiptWith(nestedActions, ctx, callOf("extension.remove.delete")).pipe(
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(nested).toMatchObject({
      status: "succeeded",
      output: { status: "failed", code: "forbidden" },
    });
    expect(ctx.index.getNode(KITTY_NODE)).toBeDefined();

    // 5. Positive: matching action, holder, and exact remove set succeeds.
    const allowed = await Effect.runPromise(
      invokeReceiptWith(
        new Map<string, RegisteredAction<KbStore>>([
          [
            "extension.remove.delete",
            writeAction("extension.remove.delete", "core", () =>
              withRemoval(
                { holder: kittyHolder, removes: new Set([KITTY_NODE]) },
                persistEffect(
                  ctx,
                  { upserts: [], deletes: [KITTY_NODE] },
                  { systemWrites: "system" },
                ),
              ),
            ),
          ],
        ]),
        ctx,
        callOf("extension.remove.delete"),
      ).pipe(Effect.provideService(KbStore, ctx.store)),
    );
    expect(allowed).toMatchObject({ status: "succeeded" });
    expect(ctx.index.getNode(KITTY_NODE)).toBeUndefined();
  });
});
