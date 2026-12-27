/**
 * The write-path lock contract: one shared harness over every path that can
 * mutate a kb store (DESIGN.md → Data model → Locks).
 *
 * Each row runs a protected fixture through a real entry point and asserts:
 * - `refused`: exact `code: "forbidden"`, refusal `rule` (`kept`, `switch`, or
 *   `lock_bypass`), and that the persisted store did not change;
 * - `allowed`: the holder's own action, nested core call, or migration lands;
 * - `exception`: one of the short, named, host-only exceptions (`store.restore`,
 *   `seed.reconcile`, `views.migrate`, `merge-jsonl`) or `store.backup` /
 *   `copyStore` (copying into an empty target).
 *
 * Completeness checks enforce:
 * 1. Direct store-write primitives (`.commitEffect`, `.fillEffect`,
 *    `.removeEffect`, `mergeNodeSets`) stay within a short allowlist with exact
 *    call-site counts.
 * 2. Every gated persistence call (`persistEffect`, `persistPlannedEffect`,
 *    `reconcileSeedEffect`, `createOwnStore`, `.writeHome`) is counted per file,
 *    so a new write call fails even inside an already-listed file.
 * 3. Every graph-writing action in `coreActions` is genuinely invoked during
 *    the suite (tracked live in `exercisedActions`).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { Effect } from "effect";
import { z } from "zod";
import {
  ActionPoint,
  ActionReceiptSchema,
  CurrentInterception,
  GraphWrites,
  KbRoots,
  KbStore,
  onWire,
  type ActionReceipt,
  type ActionRequest,
} from "@kb/contracts";
import {
  LEGACY_PERSPECTIVE_TAG,
  PERSPECTIVE_RENDERER_FIELD,
  SYSTEM_IDS,
  canonicalJson,
  canonicalJsonl,
  extensionNodeId,
  present,
  type KbNode,
  type StoreTx,
} from "@kb/model";
import { coreActions, interceptionOf, invokeReceiptWith, persistEffect } from "@kb/operations";
import { makeKernel } from "@kb/plugin";
import { codeDigest } from "@kb/sandbox";
import {
  IN_PROCESS_WIRE,
  bunFileSystemLayer,
  copyStore,
  kbRuntimeLayer,
  openKb,
  resetRegistryCache,
} from "@kb/runtime";
import { pointHomeAt } from "./home-env.ts";
import { CONTRACT_AT } from "./store-session.ts";
import {
  BOARD_LOCK,
  CODE_LOCK,
  EXPENSE_LOCK,
  EXPENSE_TAG,
  TINY_TLDR,
  attachLockInStore,
  cleanupFixtureDirs,
  commitFixtureNodes,
  exercisedActions,
  expectRefused,
  expectUnchanged,
  migrationHost,
  mkNode,
  openLockFixture,
  runInProcess,
  runOnPage,
  scratchDir,
  snapshotOf,
  unwrapInner,
  type LockFixture,
  type RefusalRule,
} from "./lock-write-path-fixtures.ts";

type WritePathExpectation =
  | { readonly kind: "refused" }
  | { readonly kind: "allowed"; readonly holder: string }
  | { readonly kind: "exception"; readonly exception: string };

/** Surface adapters supplied by the composition package reaching every delivery surface. */
export interface LockWritePathSurfaces {
  invokeCli(root: string, request: ActionRequest): Promise<ActionReceipt>;
  invokeHttp(root: string, request: ActionRequest): Promise<ActionReceipt>;
  invokeMcp(root: string, toolName: string, args: Record<string, unknown>): Promise<ActionReceipt>;
  commitDirectClient(
    root: string,
    mutate: (nodes: readonly KbNode[]) => {
      readonly upserts: readonly KbNode[];
      readonly deletes: readonly string[];
    },
  ): Promise<{ readonly ok: boolean; readonly code?: string; readonly message?: string }>;
  syncRoutines(
    root: string,
    nodeId: string,
    text: string,
  ): Promise<{ readonly ok: boolean; readonly receipt?: ActionReceipt }>;
  mergeJsonl(
    basePath: string,
    oursPath: string,
    theirsPath: string,
  ): Promise<{ readonly exitCode: number; readonly merged: string }>;
}

const BackupSchema = z.object({ backup: z.object({ id: z.string() }) });
const PairCodeSchema = z.object({ code: z.string(), deviceId: z.string() });
const ReceiptsSchema = z.array(ActionReceiptSchema);

interface WritePathRow {
  readonly id: string;
  readonly expect: WritePathExpectation;
  readonly run: (surfaces: LockWritePathSurfaces) => Effect.Effect<void>;
}

function checkFailure(eff: Effect.Effect<unknown, { code: string; details?: unknown }>) {
  return eff.pipe(
    Effect.match({
      onFailure: (err) => ({ code: err.code, details: err.details }),
      onSuccess: () => "succeeded",
    }),
  );
}

/** Shared helper for rows that drive one refusal check against a fresh protected fixture. */
function refusedRow(
  id: string,
  invoke: (
    fixture: LockFixture,
    surfaces: LockWritePathSurfaces,
  ) => Effect.Effect<readonly [ActionReceipt, RefusalRule, string | undefined]>,
): WritePathRow {
  return {
    id,
    expect: { kind: "refused" },
    run: (surfaces) =>
      Effect.gen(function* () {
        const fixture = yield* openLockFixture();
        const before = yield* snapshotOf(fixture.ctx);
        const [receipt, rule, nodeId] = yield* invoke(fixture, surfaces);
        yield* expectRefused(fixture.ctx, before, receipt, rule, nodeId);
      }),
  };
}

const LOCK_WRITE_PATHS: readonly WritePathRow[] = [
  refusedRow("page-isomorphic-replica", ({ ctx, expenseId }) =>
    runOnPage(ctx, { id: "node.update", input: { id: expenseId, text: "Page edit" } }).pipe(
      Effect.map((r) => [r, "kept", expenseId] as const),
    ),
  ),
  refusedRow("cli", ({ root, expenseId }, surfaces) => {
    exercisedActions.add("node.update");
    return Effect.promise(() =>
      surfaces.invokeCli(root, {
        id: "node.update",
        input: { id: expenseId, text: "CLI edit", force: true },
      }),
    ).pipe(Effect.map((r) => [r, "kept", expenseId] as const));
  }),
  refusedRow("http", ({ root, expenseId }, surfaces) => {
    exercisedActions.add("node.update");
    return Effect.promise(() =>
      surfaces.invokeHttp(root, {
        id: "node.update",
        input: { id: expenseId, text: "HTTP edit", force: true },
      }),
    ).pipe(Effect.map((r) => [r, "kept", expenseId] as const));
  }),
  refusedRow("mcp", ({ root, expenseId }, surfaces) => {
    exercisedActions.add("node.update");
    return Effect.promise(() =>
      surfaces.invokeMcp(root, "node_update", { id: expenseId, text: "MCP edit", force: true }),
    ).pipe(Effect.map((r) => [r, "kept", expenseId] as const));
  }),
  refusedRow("nested-other-ext", ({ ctx, expenseId }) =>
    runInProcess(ctx, {
      id: "ext.kitty.callRival",
      input: { id: expenseId, text: "Rival via Kitty" },
      approved: true,
    }).pipe(Effect.map((outer) => [unwrapInner(unwrapInner(outer)), "kept", expenseId] as const)),
  ),
  {
    id: "core-node-actions",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, unlockedId } = yield* openLockFixture();
        const before = yield* snapshotOf(ctx);
        const cases: ReadonlyArray<readonly [ActionRequest, string | undefined]> = [
          [{ id: "node.add", input: { text: "Forged expense", tags: [EXPENSE_TAG] } }, undefined],
          [
            {
              id: "node.batch",
              input: {
                calls: [{ action: "node.update", input: { id: expenseId, text: "Batch edit" } }],
              },
            },
            expenseId,
          ],
          [{ id: "node.merge", input: { id: expenseId, into: unlockedId } }, expenseId],
          [
            {
              id: "view.propose",
              input: { view: "outline.list", host: expenseId, params: { filters: [] } },
            },
            expenseId,
          ],
        ];
        for (const [req, id] of cases) {
          yield* expectRefused(ctx, before, yield* runInProcess(ctx, req), "kept", id);
        }
      }),
  },
  {
    id: "schema-define-actions",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx } = yield* openLockFixture();
        yield* attachLockInStore(ctx, SYSTEM_IDS.field, SYSTEM_IDS.locksTaggedField, EXPENSE_LOCK);
        yield* attachLockInStore(ctx, SYSTEM_IDS.tag, SYSTEM_IDS.locksTaggedField, EXPENSE_LOCK);
        const before = yield* snapshotOf(ctx);
        for (const req of [
          { id: "field.define", input: { name: "Blocked field" } },
          { id: "tag.define", input: { name: "Blocked tag" } },
        ] satisfies ActionRequest[]) {
          yield* expectRefused(ctx, before, yield* runInProcess(ctx, req), "kept");
        }
      }),
  },
  {
    id: "capture-actions",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, boardId } = yield* openLockFixture();
        const beforeSubmit = yield* snapshotOf(ctx);
        yield* expectRefused(
          ctx,
          beforeSubmit,
          yield* runInProcess(ctx, {
            id: "capture.submit",
            input: {
              captureId: "11111111-1111-4111-8111-111111111111",
              capturedAt: CONTRACT_AT,
              text: "Blocked capture",
              target: { parent: boardId },
            },
          }),
          "kept",
          boardId,
        );
        const issued = yield* runInProcess(ctx, {
          id: "capture.pairCode",
          input: {},
        });
        expect(issued.status).toBe("succeeded");
        const { code, deviceId } = PairCodeSchema.parse(
          issued.status === "succeeded" ? issued.output : null,
        );
        yield* attachLockInStore(ctx, deviceId, SYSTEM_IDS.locksField, EXPENSE_LOCK);
        yield* attachLockInStore(ctx, "sys.capture.devices", SYSTEM_IDS.locksField, BOARD_LOCK);
        const beforeDevice = yield* snapshotOf(ctx);
        for (const [req, id] of [
          [{ id: "capture.pair", input: { code, deviceName: "Phone" } }, deviceId],
          [{ id: "capture.revoke", input: { deviceId } }, deviceId],
          [{ id: "capture.pairCode", input: {} }, "sys.capture.devices"],
        ] as const) {
          yield* expectRefused(ctx, beforeDevice, yield* runInProcess(ctx, req), "kept", id);
        }
      }),
  },
  {
    id: "script",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx } = yield* openLockFixture();
        yield* commitFixtureNodes(ctx, [
          mkNode(CODE_LOCK, "Code lock", {
            [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.lockTag }],
            [SYSTEM_IDS.lockHolderField]: [{ t: "ref", v: extensionNodeId("code") }],
            [SYSTEM_IDS.lockKeepsField]: [{ t: "ref", v: SYSTEM_IDS.lockKeepsNode }],
          }),
          mkNode("n.script-subject", "Subject", {}, ["n.code-locked"]),
          mkNode("n.code-locked", "Code locked", {
            [SYSTEM_IDS.locksField]: [{ t: "ref", v: CODE_LOCK }],
          }),
        ]);
        const scriptCode = `await kb.invoke("node.update", { id: "n.code-locked", text: "Script bypassed" });`;
        const grant = { reads: "subject" as const, actions: ["node.update"] };
        expect(
          yield* runInProcess(ctx, {
            id: "node.add",
            input: {
              id: "s.lock-probe",
              text: "Probe lock",
              tags: ["script"],
              props: [
                { field: "sys.f.code", value: { t: "str", v: scriptCode } },
                { field: "sys.f.code.grant", value: { t: "str", v: canonicalJson(grant) } },
              ],
            },
          }),
        ).toMatchObject({ status: "succeeded" });
        const digest = yield* codeDigest(scriptCode, grant);
        expect(
          yield* runInProcess(ctx, { id: "sandbox.trust", input: { digest }, approved: true }),
        ).toMatchObject({ status: "succeeded" });
        const before = yield* snapshotOf(ctx);
        yield* runInProcess(ctx, {
          id: "ext.code.script.run",
          input: { script: "s.lock-probe", subject: "n.script-subject" },
          approved: true,
        });
        yield* expectUnchanged(ctx, before);
      }),
  },
  {
    id: "ext-holder-action",
    expect: { kind: "allowed", holder: "kitty" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* openLockFixture();
        const kernel = makeKernel({ host: "server" });
        yield* kernel
          .load({
            name: "kitty",
            namespace: "ext.kitty",
            apply: (pluginCtx) =>
              pluginCtx.contribute(ActionPoint, {
                id: "directCommit",
                value: {
                  title: "directCommit",
                  description: "directCommit",
                  mode: { kind: "write" },
                  inputSchema: { parse: (v: unknown) => v },
                  outputSchema: { parse: (v: unknown) => v },
                  effect: ({ id, text }: { id: string; text: string }) =>
                    Effect.gen(function* () {
                      const writes = yield* GraphWrites;
                      yield* writes.commit((stored) => {
                        const n = stored.get(id);
                        return Effect.succeed(
                          n === undefined
                            ? null
                            : { upserts: [{ ...n, text, updatedAt: CONTRACT_AT }], deletes: [] },
                        );
                      });
                      return { id, text };
                    }),
                },
              }),
          })
          .pipe(Effect.orDie);
        expect(
          yield* runInProcess(
            ctx,
            {
              id: "ext.kitty.directCommit",
              input: { id: expenseId, text: "Kitty direct edit" },
              approved: true,
            },
            { rows: Effect.succeed([]), kernel },
          ),
        ).toMatchObject({ status: "succeeded" });
        expect(ctx.index.getNode(expenseId)?.text).toBe("Kitty direct edit");
      }),
  },
  {
    id: "ext-rival-and-switch",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* openLockFixture();
        const before = yield* snapshotOf(ctx);
        yield* expectRefused(
          ctx,
          before,
          unwrapInner(
            yield* runInProcess(ctx, {
              id: "ext.rival.tamper",
              input: { id: expenseId, text: "Rival" },
              approved: true,
            }),
          ),
          "kept",
          expenseId,
        );
        exercisedActions.add("extension.switch");
        yield* expectRefused(
          ctx,
          before,
          unwrapInner(
            yield* runInProcess(ctx, {
              id: "ext.rival.switchBypass",
              input: { name: "kitty", on: false },
              approved: true,
            }),
          ),
          "switch",
          extensionNodeId("kitty"),
        );
      }),
  },
  {
    id: "nested-core",
    expect: { kind: "allowed", holder: "kitty" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* openLockFixture();
        const inner = unwrapInner(
          yield* runInProcess(ctx, {
            id: "ext.kitty.edit",
            input: { id: expenseId, text: "Kitty nested core edit" },
            approved: true,
          }),
        );
        expect(inner.status).toBe("succeeded");
        expect(ctx.index.getNode(expenseId)?.text).toBe("Kitty nested core edit");
      }),
  },
  {
    id: "reaction",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* openLockFixture();
        expect(
          yield* runInProcess(ctx, {
            id: "node.add",
            input: { text: `trigger-reaction:${expenseId}` },
          }),
        ).toMatchObject({ status: "succeeded" });
        const receipts = yield* runInProcess(ctx, { id: "ext.rival.reactionReceipts", input: {} });
        const list = ReceiptsSchema.parse(receipts.status === "succeeded" ? receipts.output : []);
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", id: expenseId }),
        });
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "guard-and-interceptor",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* openLockFixture();
        const target = present(ctx.index.getNode(expenseId), "expense node");
        const before = yield* snapshotOf(ctx);
        const failures: Record<string, unknown> = {};
        const tryWrite = (slot: string, label: string) =>
          persistEffect(ctx, { upserts: [{ ...target, text: label }], deletes: [] }).pipe(
            Effect.provideService(KbStore, ctx.store),
            Effect.match({
              onFailure: (err) => {
                failures[slot] = { code: err.code, details: err.details };
              },
              onSuccess: () => {
                failures[slot] = "succeeded";
              },
            }),
          );
        const actions = new Map([
          [
            "ext.kitty.noop",
            {
              def: {
                id: "ext.kitty.noop",
                title: "noop",
                description: "noop",
                mode: { kind: "write" as const },
                inputSchema: { parse: (v: unknown) => v },
                outputSchema: { parse: (v: unknown) => v },
              },
              effect: () => Effect.succeed({ ok: true }),
              source: "ext:kitty",
              aliases: [],
            },
          ],
        ]);
        const interception = interceptionOf({
          guards: [
            {
              owner: "probe",
              id: "g",
              value: {
                match: "ext.kitty.noop",
                before: () =>
                  tryWrite("guard", "Guard write").pipe(Effect.as({ decision: "allow" as const })),
              },
            },
          ],
          interceptors: [
            {
              owner: "probe",
              id: "i",
              value: {
                match: "ext.kitty.noop",
                input: (call) =>
                  tryWrite("interceptor", "Interceptor write").pipe(
                    Effect.as(call.invocation.input),
                  ),
              },
            },
          ],
        });
        yield* invokeReceiptWith(
          actions,
          ctx,
          onWire(IN_PROCESS_WIRE, { id: "ext.kitty.noop", input: {} }),
        ).pipe(
          Effect.provideService(CurrentInterception, interception),
          Effect.provideService(KbStore, ctx.store),
        );
        expect(failures).toEqual({
          guard: {
            code: "forbidden",
            details: expect.objectContaining({ rule: "kept", id: expenseId }),
          },
          interceptor: {
            code: "forbidden",
            details: expect.objectContaining({ rule: "kept", id: expenseId }),
          },
        });
        yield* expectUnchanged(ctx, before);
      }),
  },
  {
    id: "migration-lifecycle",
    expect: { kind: "allowed", holder: "kitty" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* openLockFixture();
        const hosted = migrationHost(expenseId);
        const run = (
          id: string,
          input: Record<string, unknown> = { migration: "kitty.normalize" },
        ) => runInProcess(ctx, { id, input, approved: true }, hosted);
        for (const [id, input] of [
          ["store.backup", {}],
          ["migration.preview", { migration: "kitty.normalize" }],
          ["migration.apply", { migration: "kitty.normalize" }],
          ["migration.verify", { migration: "kitty.normalize" }],
        ] as const) {
          expect(yield* run(id, input)).toMatchObject({ status: "succeeded" });
        }
        expect(ctx.index.getNode(expenseId)?.text).toBe("[K] Flight");
        const beforeAttack = yield* snapshotOf(ctx);
        yield* expectRefused(
          ctx,
          beforeAttack,
          unwrapInner(yield* run("ext.rival.rollbackBypass")),
          "lock_bypass",
        );
        expect(yield* run("migration.rollback")).toMatchObject({ status: "succeeded" });
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
        for (const [id, input] of [
          ["store.backup", {}],
          ["migration.preview", { migration: "kitty.normalize" }],
          ["migration.apply", { migration: "kitty.normalize" }],
          ["migration.verify", { migration: "kitty.normalize" }],
          ["migration.keep", { migration: "kitty.normalize" }],
        ] as const) {
          expect(yield* run(id, input)).toMatchObject({ status: "succeeded" });
        }
      }),
  },
  {
    id: "migration-apply-rival",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* openLockFixture();
        const hosted = migrationHost(expenseId);
        yield* runInProcess(ctx, { id: "store.backup", input: {}, approved: true }, hosted);
        yield* runInProcess(
          ctx,
          { id: "migration.preview", input: { migration: "rival.steal" }, approved: true },
          hosted,
        );
        const before = yield* snapshotOf(ctx);
        yield* expectRefused(
          ctx,
          before,
          yield* runInProcess(
            ctx,
            { id: "migration.apply", input: { migration: "rival.steal" }, approved: true },
            hosted,
          ),
          "kept",
          expenseId,
        );
      }),
  },
  {
    id: "import-and-paste-outline",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { root, ctx, boardId } = yield* openLockFixture();
        const before = yield* snapshotOf(ctx);
        yield* expectRefused(
          ctx,
          before,
          yield* runInProcess(ctx, {
            id: "node.addTree",
            input: { outline: "- Imported row", parent: boardId },
          }),
          "kept",
          boardId,
        );
        yield* expectRefused(
          ctx,
          before,
          yield* runOnPage(ctx, {
            id: "node.addTree",
            input: { outline: "- Pasted row", parent: boardId },
          }),
          "kept",
          boardId,
        );
        const tldrPath = join(root, "board.tldr");
        yield* Effect.promise(() => writeFile(tldrPath, TINY_TLDR));
        yield* expectRefused(
          ctx,
          before,
          yield* runInProcess(ctx, {
            id: "ext.canvas.import",
            input: { path: tldrPath, parent: boardId },
            approved: true,
          }),
          "kept",
          boardId,
        );
      }),
  },
  {
    id: "undo-put-back-and-redo-delete",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, boardId, expenseId } = yield* openLockFixture();
        const before = yield* snapshotOf(ctx);
        yield* expectRefused(
          ctx,
          before,
          yield* runOnPage(ctx, {
            id: "node.putBack",
            input: { nodes: [mkNode("n.restored", "Restored")], parent: boardId },
          }),
          "kept",
          boardId,
        );
        yield* expectRefused(
          ctx,
          before,
          yield* runOnPage(ctx, { id: "node.delete", input: { id: expenseId } }),
          "kept",
          expenseId,
        );
      }),
  },
  {
    id: "sync-routines",
    expect: { kind: "refused" },
    run: (surfaces) =>
      Effect.gen(function* () {
        const { root, ctx, expenseId } = yield* openLockFixture();
        const before = yield* snapshotOf(ctx);
        const result = yield* Effect.promise(() =>
          surfaces.syncRoutines(root, expenseId, "Routines sync edit"),
        );
        expect(result.ok).toBe(false);
        yield* expectRefused(
          ctx,
          before,
          present(result.receipt, "routines write receipt"),
          "kept",
          expenseId,
        );
      }),
  },
  {
    id: "seed-reconcile",
    expect: { kind: "exception", exception: "seed.reconcile" },
    run: () =>
      Effect.gen(function* () {
        const { root, ctx, expenseId, originalText } = yield* openLockFixture();
        const seeded = present(
          ctx.nodes.find((n) => n.id.startsWith("sys.") && Object.keys(n.props).length > 0),
          "seeded node with props",
        );
        const [dropped] = Object.keys(seeded.props);
        const key = present(dropped, "prop key");
        const { [key]: _gone, ...kept } = seeded.props;
        yield* commitFixtureNodes(ctx, [{ ...seeded, props: kept }]);
        const tailBefore = ctx.store.txTail.entries().length;
        resetRegistryCache();
        const reopened = yield* Effect.promise(() => openKb(root));
        expect(reopened.store.txTail.entries().length).toBe(tailBefore + 1);
        expect(reopened.index.getNode(seeded.id)?.props[key]).toEqual(seeded.props[key]);
        expect(reopened.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "views-migrate",
    expect: { kind: "exception", exception: "views.migrate" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* openLockFixture();
        const lensRenderer = present(
          ctx.index.getNode(PERSPECTIVE_RENDERER_FIELD),
          "seeded lens.renderer",
        );
        const legacyTree = "sys.graph.renderer.tree";
        yield* commitFixtureNodes(ctx, [
          mkNode(LEGACY_PERSPECTIVE_TAG, "graph-perspective", {
            [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
          }),
          mkNode(legacyTree, "Tree"),
          { ...lensRenderer, children: [legacyTree] },
          mkNode("p.legacy", "Old view", {
            [SYSTEM_IDS.typeField]: [{ t: "ref", v: LEGACY_PERSPECTIVE_TAG }],
            [PERSPECTIVE_RENDERER_FIELD]: [{ t: "ref", v: legacyTree }],
          }),
        ]);
        const beforeExt = yield* snapshotOf(ctx);
        yield* expectRefused(
          ctx,
          beforeExt,
          unwrapInner(
            yield* runInProcess(ctx, {
              id: "ext.rival.viewsMigrateBypass",
              input: {},
              approved: true,
            }),
          ),
          "lock_bypass",
        );
        expect(
          yield* runInProcess(ctx, { id: "views.migrate", input: {}, approved: true }),
        ).toMatchObject({
          status: "succeeded",
          output: expect.objectContaining({ changed: true }),
        });
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "store-restore-and-backup-copy",
    expect: { kind: "exception", exception: "store.restore" },
    run: () =>
      Effect.gen(function* () {
        const { root, ctx, expenseId, originalText } = yield* openLockFixture();
        const backup = yield* runInProcess(ctx, { id: "store.backup", input: {}, approved: true });
        const backupId = BackupSchema.parse(backup.status === "succeeded" ? backup.output : null)
          .backup.id;
        const copyTarget = yield* scratchDir("kb-lock-copy-");
        const copied = yield* copyStore(
          { root, backend: "jsonl" },
          { root: copyTarget, backend: "jsonl" },
        ).pipe(Effect.provide(bunFileSystemLayer), Effect.orDie);
        expect(copied.nodes.find((n) => n.id === expenseId)?.text).toBe(originalText);
        yield* runInProcess(ctx, {
          id: "ext.kitty.edit",
          input: { id: expenseId, text: "Changed before restore" },
          approved: true,
        });
        const beforeAttack = yield* snapshotOf(ctx);
        yield* expectRefused(
          ctx,
          beforeAttack,
          unwrapInner(
            yield* runInProcess(ctx, {
              id: "ext.rival.restoreBypass",
              input: { backup: backupId },
              approved: true,
            }),
          ),
          "lock_bypass",
        );
        expect(
          yield* runInProcess(ctx, {
            id: "store.restore",
            input: { backup: backupId },
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "direct-client",
    expect: { kind: "refused" },
    run: (surfaces) =>
      Effect.gen(function* () {
        const { root, ctx, expenseId } = yield* openLockFixture();
        const before = yield* snapshotOf(ctx);
        const result = yield* Effect.promise(() =>
          surfaces.commitDirectClient(root, (nodes) => {
            const target = present(
              nodes.find((n) => n.id === expenseId),
              "expense node",
            );
            return { upserts: [{ ...target, text: "Direct client edit" }], deletes: [] };
          }),
        );
        expect(result).toMatchObject({ ok: false, code: "forbidden" });
        expect(result.message).toContain("kept by Kitty");
        yield* expectUnchanged(ctx, before);
      }),
  },
  {
    id: "merge-jsonl",
    expect: { kind: "exception", exception: "merge-jsonl" },
    run: (surfaces) =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* openLockFixture();
        const dir = yield* scratchDir("kb-lock-merge-");
        const baseNodes = ctx.nodes;
        const target = present(
          baseNodes.find((n) => n.id === expenseId),
          "expense node",
        );
        const theirsNodes = baseNodes.map((n) =>
          n.id === expenseId ? { ...target, text: "Merged edit" } : n,
        );
        const [basePath, oursPath, theirsPath] = [
          join(dir, "base.jsonl"),
          join(dir, "ours.jsonl"),
          join(dir, "theirs.jsonl"),
        ] as const;
        yield* Effect.promise(() =>
          Promise.all([
            writeFile(basePath, canonicalJsonl(baseNodes)),
            writeFile(oursPath, canonicalJsonl(baseNodes)),
            writeFile(theirsPath, canonicalJsonl(theirsNodes)),
          ]),
        );
        const res = yield* Effect.promise(() =>
          surfaces.mergeJsonl(basePath, oursPath, theirsPath),
        );
        expect(res.exitCode).toBe(0);
        expect(res.merged).toContain("Merged edit");
      }),
  },
  {
    id: "system-writes-and-home-write",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { root, ctx, expenseId } = yield* openLockFixture();
        const before = yield* snapshotOf(ctx);
        const target = present(ctx.index.getNode(expenseId), "expense node");
        const tx: StoreTx = { upserts: [{ ...target, text: "System write bypass" }], deletes: [] };
        expect(
          yield* checkFailure(
            persistEffect(ctx, tx, { systemWrites: "system" }).pipe(
              Effect.provideService(KbStore, ctx.store),
            ),
          ),
        ).toEqual({
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", id: expenseId }),
        });
        yield* expectUnchanged(ctx, before);
        const restoreHome = pointHomeAt(root);
        yield* Effect.gen(function* () {
          expect(
            yield* checkFailure(
              Effect.gen(function* () {
                const roots = yield* KbRoots;
                return yield* roots.writeHome(ctx, () => Effect.succeed(tx));
              }).pipe(Effect.provide(kbRuntimeLayer(ctx))),
            ),
          ).toEqual({
            code: "forbidden",
            details: expect.objectContaining({ rule: "kept", id: expenseId }),
          });
          yield* expectUnchanged(ctx, before);
        }).pipe(Effect.ensuring(Effect.sync(restoreHome)));
      }),
  },
];

/** Short allowlist of production modules permitted to invoke direct store write primitives, with exact counts. */
const DIRECT_STORE_WRITE_ALLOWLIST: Readonly<Record<string, number>> = {
  "packages/application/operations/src/session.ts": 1,
  "packages/app/runtime/src/store-selection.ts": 5,
  "packages/app/cli/src/commands/merge-driver.ts": 1,
  "packages/domain/model/src/merge.ts": 1,
};

/** Exact call-site counts of gated persistence calls across production files (catches new calls inside listed files). */
const GATED_WRITE_CALLS: Readonly<Record<string, number>> = {
  "packages/app/cli/src/commands/store.ts": 1,
  "packages/app/client/src/index.ts": 1,
  "packages/app/runtime/src/own-write.ts": 2,
  "packages/app/runtime/src/roots.ts": 1,
  "packages/app/runtime/src/session-schema.ts": 1,
  "packages/app/runtime/src/store-selection.ts": 1,
  "packages/application/operations/src/actions.ts": 4,
  "packages/application/operations/src/capture-devices.ts": 3,
  "packages/application/operations/src/capture-submit.ts": 1,
  "packages/application/operations/src/extensions.ts": 1,
  "packages/application/operations/src/graph-writes.ts": 1,
  "packages/application/operations/src/migration.ts": 5,
  "packages/application/operations/src/node-add-tree.ts": 1,
  "packages/application/operations/src/node-batch.ts": 1,
  "packages/application/operations/src/node-put-back.ts": 1,
  "packages/application/operations/src/seed-reconcile.ts": 1,
  "packages/application/operations/src/store-backup.ts": 1,
  "packages/application/operations/src/view-propose.ts": 1,
  "packages/application/operations/src/views-migrate.ts": 1,
  "packages/extension/locations-fs/src/actions.ts": 1,
};

/** Core write actions that mutate only off-graph host state (no graph nodes). */
const NON_GRAPH_WRITE_ACTIONS: ReadonlySet<string> = new Set([
  "asset.upload",
  "extension.install",
  "extension.update",
  "extension.remove",
  "extension.link",
  "extension.unlink",
  "extension.gc",
  "extension.marketplace.add",
  "extension.marketplace.remove",
  "extension.marketplace.update",
  "procedure.step",
  "sandbox.trust",
  "sandbox.trust.import",
  "sandbox.untrust",
  "ui.navigate",
  "ui.select",
]);

const DIRECT_WRITE_RE = /\.(?:commitEffect|fillEffect|removeEffect)\s*\(|\bmergeNodeSets\s*\(/g;
const GATED_WRITE_RE =
  /\b(?:persistEffect|persistPlannedEffect|reconcileSeedEffect|createOwnStore)\s*\(|\.writeHome\s*\(/g;
const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "public",
  "tests",
  "tests-render",
  "test-support",
]);

const walkProductionFiles = Effect.fn("lockContract.walkProductionFiles")(function* (
  dir: string,
  repoRoot: string,
  out: string[],
): Effect.fn.Return<void> {
  const entries = yield* Effect.promise(() => readdir(dir, { withFileTypes: true }));
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (relative(repoRoot, full).replaceAll("\\", "/") === "packages/app/test-kit") continue;
      yield* walkProductionFiles(full, repoRoot, out);
    } else if (
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) &&
      !/\.test\.tsx?$/.test(entry.name)
    ) {
      out.push(full);
    }
  }
});

/** Run the shared write-path lock contract over every write path in the map. */
export function lockWritePathContract(surfaces: LockWritePathSurfaces): void {
  describe("lock write-path contract", () => {
    afterAll(() => Effect.runPromise(cleanupFixtureDirs));

    test("direct store write primitives stay within the short allowlist and every gated write call is accounted for", () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const repoRoot = resolve(import.meta.dir, "../../../..");
          const files: string[] = [];
          yield* walkProductionFiles(join(repoRoot, "packages"), repoRoot, files);
          const direct: Record<string, number> = {};
          const gated: Record<string, number> = {};
          for (const file of files) {
            const rel = relative(repoRoot, file).replaceAll("\\", "/");
            const content = yield* Effect.promise(() => readFile(file, "utf8"));
            const dm = content.match(DIRECT_WRITE_RE);
            if (dm !== null) direct[rel] = dm.length;
            const gm = content.match(GATED_WRITE_RE);
            if (gm !== null) gated[rel] = gm.length;
          }
          expect(direct).toEqual(DIRECT_STORE_WRITE_ALLOWLIST);
          expect(gated).toEqual(GATED_WRITE_CALLS);
        }),
      ));

    for (const row of LOCK_WRITE_PATHS) {
      const label =
        row.expect.kind === "allowed"
          ? `allowed (${row.expect.holder})`
          : row.expect.kind === "exception"
            ? `exception (${row.expect.exception})`
            : "refused";
      test(`${row.id}: ${label}`, () => Effect.runPromise(row.run(surfaces)));
    }

    test("every graph-writing core action was genuinely exercised by a row above", () => {
      const graphWriteActions = coreActions
        .filter((a) => a.def.mode.kind === "write" && !NON_GRAPH_WRITE_ACTIONS.has(a.def.id))
        .map((a) => a.def.id);
      expect(graphWriteActions.filter((id) => !exercisedActions.has(id))).toEqual([]);
    });
  });
}
