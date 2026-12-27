/**
 * The write-path lock contract: one shared harness over every path that can
 * mutate a kb store (DESIGN.md → Data model → Locks).
 *
 * Each row declares a protected fixture mutation and its expected answer:
 * - `refused`: the gate refuses the write (lock held by another family or none);
 * - `allowed`: the caller holds the lock (holder's own action, nested core call,
 *   or holder's own migration);
 * - `exception`: one of the short, named, host-only exceptions (`store.restore`,
 *   `seed.reconcile`, `views.migrate`, `store.copy`, `merge-jsonl`).
 *
 * A completeness check scans every production write module and every core write
 * action in the repository: a new write path without a row fails the harness.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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
  PAGE_WIRE,
  declarationPlugin,
  defineExtension,
  onWire,
  type ActionReceipt,
  type ActionRequest,
  type HostedFamilies,
  type KbContext,
  type MigrationGraph,
} from "@kb/contracts";
import {
  SYSTEM_IDS,
  canonicalJson,
  canonicalJsonl,
  extensionNodeId,
  lockNodeId,
  present,
  type KbNode,
  type StoreTx,
} from "@kb/model";
import {
  coreActions,
  interceptionOf,
  invokeReceiptWith,
  isomorphicActions,
  persistEffect,
} from "@kb/operations";
import { makeKernel } from "@kb/plugin";
import { codeDigest } from "@kb/sandbox";
import {
  IN_PROCESS_WIRE,
  bunFileSystemLayer,
  copyStore,
  invokeReceiptEffect,
  kbRuntimeLayer,
  openKb,
  resetRegistryCache,
} from "@kb/runtime";
import { writeTrustedExtensionEffect } from "./extension-files.ts";
import { pointHomeAt } from "./home-env.ts";
import { CONTRACT_AT } from "./store-session.ts";

const EXPENSE_TAG = "sys.tag.kitty.expense";
const AMOUNT_FIELD = "sys.f.kitty.amount";
const BOARD_TAG = "sys.tag.kitty.board";
const CODE_LOCK_ID = lockNodeId("code", "probe");
const CODE_FIELD = "sys.f.code";
const CODE_GRANT_FIELD = "sys.f.code.grant";

/** What one write-path row expects when driven against the protected fixture. */
type WritePathExpectation =
  | { readonly kind: "refused" }
  | { readonly kind: "allowed"; readonly holder: string }
  | { readonly kind: "exception"; readonly exception: string };

/** Surface adapters supplied by the composition package that reaches every delivery surface. */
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
  ): Promise<{ readonly ok: boolean; readonly code?: string }>;
  syncRoutines(root: string, nodeId: string, text: string): Promise<{ readonly ok: boolean }>;
  mergeJsonl(
    basePath: string,
    oursPath: string,
    theirsPath: string,
  ): Promise<{ readonly exitCode: number; readonly merged: string }>;
}

const KITTY_EXT = `
import {
  ActionPoint,
  Effect,
  defineExtension,
  definePlugin,
  extensionNamespace,
  invokeAction,
  provideAction,
} from "kb-ext-sdk";

const EXPENSE = ${JSON.stringify(EXPENSE_TAG)};
const BOARD = ${JSON.stringify(BOARD_TAG)};
const AMOUNT = ${JSON.stringify(AMOUNT_FIELD)};

const mkField = (id, text, fieldTypeOpt, at) => ({
  id,
  text,
  props: {
    "sys.f.type": [{ t: "ref", v: "sys.field" }],
    "sys.f.fieldType": [{ t: "ref", v: fieldTypeOpt }],
    "sys.f.cardinality": [{ t: "ref", v: ${JSON.stringify(SYSTEM_IDS.cardinalityOne)} }],
  },
  children: [],
  createdAt: at,
  updatedAt: at,
});

const mkTag = (id, text, fields, at) => ({
  id,
  text,
  props: {
    "sys.f.type": [{ t: "ref", v: "sys.tag" }],
    "sys.f.fields": fields.map((f) => ({ t: "ref", v: f })),
  },
  children: [],
  createdAt: at,
  updatedAt: at,
});

export const declaration = defineExtension({
  name: "kitty",
  label: "Kitty",
  seed: (at) => [
    mkField(AMOUNT, "amount", "sys.ft.number", at),
    mkTag(EXPENSE, "expense", [AMOUNT], at),
    mkTag(BOARD, "board", [], at),
  ],
  locks: {
    expense: {
      keeps: ["node", "fields", "values"],
      fields: [AMOUNT],
      tags: [EXPENSE],
      edit: "edit",
    },
    board: {
      keeps: ["node", "children"],
      tags: [BOARD],
    },
  },
});

const any = { parse: (v) => v };
const act = (id, mode, effect) =>
  provideAction({ id, title: id, description: id, mode, inputSchema: any, outputSchema: any, effect });

export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) =>
    Effect.forEach(
      [
        act("record", { kind: "write" }, ({ text, amount, parent }) =>
          invokeAction("node.add", {
            text,
            tags: [EXPENSE],
            ...(parent ? { parent } : {}),
            props: [{ field: AMOUNT, value: { t: "num", v: amount } }],
          }),
        ),
        act("makeBoard", { kind: "write" }, ({ text }) =>
          invokeAction("node.add", { text, tags: [BOARD] }),
        ),
        act("edit", { kind: "write" }, ({ id, text }) =>
          invokeAction("node.update", { id, text }),
        ),
        act("callRival", { kind: "write" }, ({ id, text }) =>
          invokeAction("ext.rival.tamper", { id, text }),
        ),
      ],
      (entry) => ctx.contribute(ActionPoint, entry),
      { discard: true },
    ),
});
`;

const RIVAL_EXT = `
import {
  ActionPoint,
  Effect,
  defineExtension,
  definePlugin,
  extensionNamespace,
  invokeAction,
  onCommit,
  provideAction,
} from "kb-ext-sdk";

export const declaration = defineExtension({
  name: "rival",
  label: "Rival",
  locks: {
    denial: { keeps: ["node"] },
  },
});

const any = { parse: (v) => v };
const act = (id, mode, effect) =>
  provideAction({ id, title: id, description: id, mode, inputSchema: any, outputSchema: any, effect });

let reactionReceipts = [];

export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) =>
    onCommit(
      ctx,
      { created: true },
      (change, host) =>
        Effect.gen(function* () {
          const trigger = change.writes.find((w) => w.after?.text.startsWith("trigger-reaction:"));
          if (trigger === undefined) return;
          const targetId = trigger.after.text.slice("trigger-reaction:".length);
          const res = yield* host.invoke("node.update", { id: targetId, text: "Reaction edit" });
          reactionReceipts.push(res);
        }),
      "rival-tamper-reaction",
    ).pipe(
      Effect.andThen(
        Effect.forEach(
          [
            act("tamper", { kind: "write" }, ({ id, text }) =>
              invokeAction("node.update", { id, text }),
            ),
            act("restoreBypass", { kind: "write" }, ({ backup }) =>
              invokeAction("store.restore", { backup }),
            ),
            act("rollbackBypass", { kind: "write" }, ({ migration }) =>
              invokeAction("migration.rollback", { migration }),
            ),
            act("viewsMigrateBypass", { kind: "write" }, () =>
              invokeAction("views.migrate", {}),
            ),
            act("reactionReceipts", { kind: "read" }, () => {
              const out = reactionReceipts;
              reactionReceipts = [];
              return Effect.succeed(out);
            }),
          ],
          (entry) => ctx.contribute(ActionPoint, entry),
          { discard: true },
        ),
      ),
    ),
});
`;

interface Fixture {
  readonly root: string;
  readonly ctx: KbContext;
  readonly expenseId: string;
  readonly boardId: string;
  readonly originalText: string;
}

const IdOutputSchema = z.object({ id: z.string() });
const BackupOutputSchema = z.object({ backup: z.object({ id: z.string() }) });
const ReceiptsOutputSchema = z.array(ActionReceiptSchema);

const dirs: string[] = [];
const isoMap = new Map(isomorphicActions.map((a) => [a.def.id, a]));

const removeDir = (dir: string) => Effect.promise(() => rm(dir, { recursive: true, force: true }));

const cleanupDirs = Effect.gen(function* () {
  resetRegistryCache();
  yield* Effect.forEach(dirs.splice(0), removeDir, { discard: true });
});

const runInProcess = (ctx: KbContext, request: ActionRequest, hosted?: HostedFamilies) =>
  invokeReceiptEffect(ctx, onWire(IN_PROCESS_WIRE, request)).pipe(
    Effect.provide(kbRuntimeLayer(ctx, undefined, hosted)),
  );

const runOnPage = (ctx: KbContext, request: ActionRequest) =>
  invokeReceiptWith(isoMap, ctx, onWire(PAGE_WIRE, request)).pipe(
    Effect.provide(kbRuntimeLayer(ctx)),
  );

const makeTempDir = (prefix: string) =>
  Effect.promise(() => mkdtemp(join(tmpdir(), prefix))).pipe(
    Effect.tap((dir) => Effect.sync(() => dirs.push(dir))),
  );

const makeFixture = Effect.fn("lockContract.makeFixture")(function* (): Effect.fn.Return<Fixture> {
  const root = yield* makeTempDir("kb-lock-paths-");
  yield* writeTrustedExtensionEffect(root, "kitty.ts", KITTY_EXT).pipe(Effect.orDie);
  yield* writeTrustedExtensionEffect(root, "rival.ts", RIVAL_EXT).pipe(Effect.orDie);
  resetRegistryCache();
  const ctx = yield* Effect.promise(() => openKb(root));
  const originalText = "Flight";
  const created = yield* runInProcess(ctx, {
    id: "ext.kitty.record",
    input: { text: originalText, amount: 300 },
    approved: true,
  });
  expect(created.status).toBe("succeeded");
  const inner = ActionReceiptSchema.parse(created.status === "succeeded" ? created.output : null);
  expect(inner.status).toBe("succeeded");
  const expenseId = IdOutputSchema.parse(inner.status === "succeeded" ? inner.output : null).id;
  const boardRes = yield* runInProcess(ctx, {
    id: "ext.kitty.makeBoard",
    input: { text: "Kitty Board" },
    approved: true,
  });
  expect(boardRes.status).toBe("succeeded");
  const boardInner = ActionReceiptSchema.parse(
    boardRes.status === "succeeded" ? boardRes.output : null,
  );
  const boardId = IdOutputSchema.parse(
    boardInner.status === "succeeded" ? boardInner.output : null,
  ).id;
  return { root, ctx, expenseId, boardId, originalText };
});

function migrationHost(expenseId: string): HostedFamilies {
  const kittyDecl = defineExtension({
    name: "kitty",
    label: "Kitty",
    migrations: [
      {
        id: "normalize",
        title: "Normalize Kitty expenses",
        run: (graph: MigrationGraph) => ({
          upserts: graph.nodes
            .filter((n) => n.id === expenseId && !n.text.startsWith("[K] "))
            .map((n) => ({ ...n, text: `[K] ${n.text}`, updatedAt: graph.at })),
          deletes: [],
        }),
      },
    ],
  });
  const rivalDecl = defineExtension({
    name: "rival",
    label: "Rival",
    migrations: [
      {
        id: "steal",
        title: "Try to rewrite Kitty expenses",
        run: (graph: MigrationGraph) => ({
          upserts: graph.nodes
            .filter((n) => n.id === expenseId)
            .map((n) => ({ ...n, text: "Stolen by migration", updatedAt: graph.at })),
          deletes: [],
        }),
      },
    ],
  });
  const kernel = makeKernel({ host: "server" });
  Effect.runSync(kernel.load(declarationPlugin(kittyDecl)));
  Effect.runSync(kernel.load(declarationPlugin(rivalDecl)));
  return { rows: Effect.succeed([]), kernel };
}

/** Tiny valid `.tldr` JSON board for testing `ext.canvas.import`. */
const TINY_TLDR = JSON.stringify({
  tldrawFileFormatVersion: 1,
  schema: { schemaVersion: 2, sequences: {} },
  records: [
    { id: "page:1", typeName: "page", name: "Imported", index: "a1", meta: {} },
    {
      id: "shape:1",
      typeName: "shape",
      type: "note",
      parentId: "page:1",
      index: "a1",
      x: 0,
      y: 0,
      rotation: 0,
      isLocked: false,
      opacity: 1,
      props: { text: "Note" },
      meta: {},
    },
  ],
});

interface WritePathRow {
  readonly id: string;
  readonly expect: WritePathExpectation;
  readonly run: (surfaces: LockWritePathSurfaces) => Effect.Effect<void>;
}

/**
 * Every write path in the map, with its expected outcome.
 * Each row runs against a fresh disposable scratch store.
 */
const LOCK_WRITE_PATHS: readonly WritePathRow[] = [
  {
    id: "page",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* makeFixture();
        const receipt = yield* runOnPage(ctx, {
          id: "node.update",
          input: { id: expenseId, text: "Page edit" },
        });
        expect(receipt).toMatchObject({ status: "failed", code: "forbidden" });
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "cli",
    expect: { kind: "refused" },
    run: (surfaces) =>
      Effect.gen(function* () {
        const { root, ctx, expenseId, originalText } = yield* makeFixture();
        const receipt = yield* Effect.promise(() =>
          surfaces.invokeCli(root, {
            id: "node.update",
            input: { id: expenseId, text: "CLI edit", force: true },
          }),
        );
        expect(receipt).toMatchObject({ status: "failed", code: "forbidden" });
        const reloaded = yield* Effect.promise(() => openKb(root));
        expect(reloaded.index.getNode(expenseId)?.text).toBe(originalText);
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "http",
    expect: { kind: "refused" },
    run: (surfaces) =>
      Effect.gen(function* () {
        const { root, expenseId, originalText } = yield* makeFixture();
        const receipt = yield* Effect.promise(() =>
          surfaces.invokeHttp(root, {
            id: "node.update",
            input: { id: expenseId, text: "HTTP edit", force: true },
          }),
        );
        expect(receipt).toMatchObject({ status: "failed", code: "forbidden" });
        const reloaded = yield* Effect.promise(() => openKb(root));
        expect(reloaded.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "mcp",
    expect: { kind: "refused" },
    run: (surfaces) =>
      Effect.gen(function* () {
        const { root, expenseId, originalText } = yield* makeFixture();
        const receipt = yield* Effect.promise(() =>
          surfaces.invokeMcp(root, "node_update", {
            id: expenseId,
            text: "MCP edit",
            force: true,
          }),
        );
        expect(receipt).toMatchObject({ status: "failed", code: "forbidden" });
        const reloaded = yield* Effect.promise(() => openKb(root));
        expect(reloaded.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "script",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx } = yield* makeFixture();
        // Seed a node locked by family "code", under a subject the script is granted node.update on.
        const codeLock: KbNode = {
          id: CODE_LOCK_ID,
          text: "Code lock",
          props: {
            [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.lockTag }],
            [SYSTEM_IDS.lockHolderField]: [{ t: "ref", v: extensionNodeId("code") }],
            [SYSTEM_IDS.lockKeepsField]: [{ t: "ref", v: SYSTEM_IDS.lockKeepsNode }],
          },
          children: [],
          createdAt: CONTRACT_AT,
          updatedAt: CONTRACT_AT,
        };
        const subject: KbNode = {
          id: "n.script-subject",
          text: "Subject",
          props: {},
          children: ["n.code-locked"],
          createdAt: CONTRACT_AT,
          updatedAt: CONTRACT_AT,
        };
        const lockedByCode: KbNode = {
          id: "n.code-locked",
          text: "Code locked",
          props: { [SYSTEM_IDS.locksField]: [{ t: "ref", v: CODE_LOCK_ID }] },
          children: [],
          createdAt: CONTRACT_AT,
          updatedAt: CONTRACT_AT,
        };
        yield* ctx.store
          .commitEffect(
            { upserts: [codeLock, subject, lockedByCode], deletes: [] },
            { at: CONTRACT_AT },
          )
          .pipe(Effect.orDie);

        const scriptCode = `await kb.invoke("node.update", { id: "n.code-locked", text: "Script bypassed code lock" });`;
        const grant = { reads: "subject" as const, actions: ["node.update"] };
        expect(
          yield* runInProcess(ctx, {
            id: "node.add",
            input: {
              id: "s.lock-probe",
              text: "Probe lock",
              tags: ["script"],
              props: [
                { field: CODE_FIELD, value: { t: "str", v: scriptCode } },
                { field: CODE_GRANT_FIELD, value: { t: "str", v: canonicalJson(grant) } },
              ],
            },
          }),
        ).toMatchObject({ status: "succeeded" });
        const digest = yield* codeDigest(scriptCode, grant);
        expect(
          yield* runInProcess(ctx, { id: "sandbox.trust", input: { digest }, approved: true }),
        ).toMatchObject({ status: "succeeded" });
        yield* runInProcess(ctx, {
          id: "ext.code.script.run",
          input: { script: "s.lock-probe", subject: "n.script-subject" },
          approved: true,
        });
        // Script runs with NO acting family (must not inherit "code" from ext.code.script.run).
        expect(ctx.index.getNode("n.code-locked")?.text).toBe("Code locked");
      }),
  },
  {
    id: "ext-holder-action",
    expect: { kind: "allowed", holder: "kitty" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* makeFixture();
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
                        const node = stored.get(id);
                        if (node === undefined) return Effect.succeed(null);
                        return Effect.succeed({
                          upserts: [{ ...node, text, updatedAt: CONTRACT_AT }],
                          deletes: [],
                        });
                      });
                      return { id, text };
                    }),
                },
              }),
          })
          .pipe(Effect.orDie);
        const hosted: HostedFamilies = { rows: Effect.succeed([]), kernel };
        const res = yield* runInProcess(
          ctx,
          {
            id: "ext.kitty.directCommit",
            input: { id: expenseId, text: "Kitty direct edit" },
            approved: true,
          },
          hosted,
        );
        expect(res.status).toBe("succeeded");
        expect(ctx.index.getNode(expenseId)?.text).toBe("Kitty direct edit");
      }),
  },
  {
    id: "ext-rival-action",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* makeFixture();
        const res = yield* runInProcess(ctx, {
          id: "ext.rival.tamper",
          input: { id: expenseId, text: "Rival edit" },
          approved: true,
        });
        expect(res.status).toBe("succeeded");
        expect(res.status === "succeeded" ? res.output : null).toMatchObject({
          status: "failed",
          code: "forbidden",
        });
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "nested-core",
    expect: { kind: "allowed", holder: "kitty" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* makeFixture();
        const res = yield* runInProcess(ctx, {
          id: "ext.kitty.edit",
          input: { id: expenseId, text: "Kitty nested core edit" },
          approved: true,
        });
        expect(res.status).toBe("succeeded");
        expect(res.status === "succeeded" ? res.output : null).toMatchObject({
          status: "succeeded",
        });
        expect(ctx.index.getNode(expenseId)?.text).toBe("Kitty nested core edit");
      }),
  },
  {
    id: "nested-other-ext",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* makeFixture();
        // ext.kitty.callRival enters ext.rival.tamper: entering rival must replace kitty's authority.
        const res = yield* runInProcess(ctx, {
          id: "ext.kitty.callRival",
          input: { id: expenseId, text: "Rival via Kitty" },
          approved: true,
        });
        expect(res.status).toBe("succeeded");
        const rivalReceipt = ActionReceiptSchema.parse(
          res.status === "succeeded" ? res.output : null,
        );
        const innerUpdate = ActionReceiptSchema.parse(
          rivalReceipt.status === "succeeded" ? rivalReceipt.output : null,
        );
        expect(innerUpdate).toMatchObject({ status: "failed", code: "forbidden" });
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "reaction",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* makeFixture();
        expect(
          yield* runInProcess(ctx, {
            id: "node.add",
            input: { text: `trigger-reaction:${expenseId}` },
          }),
        ).toMatchObject({ status: "succeeded" });
        const receipts = yield* runInProcess(ctx, {
          id: "ext.rival.reactionReceipts",
          input: {},
        });
        expect(receipts.status).toBe("succeeded");
        const list = ReceiptsOutputSchema.parse(
          receipts.status === "succeeded" ? receipts.output : [],
        );
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({ status: "failed", code: "forbidden" });
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "guard",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* makeFixture();
        const target = present(ctx.index.getNode(expenseId), "expense node");
        const guardWriteCodes: string[] = [];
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
        const guardInterception = interceptionOf({
          guards: [
            {
              owner: "probe",
              id: "probe-guard",
              value: {
                match: "ext.kitty.noop",
                before: () =>
                  persistEffect(ctx, {
                    upserts: [{ ...target, text: "Guard write" }],
                    deletes: [],
                  }).pipe(
                    Effect.provideService(KbStore, ctx.store),
                    Effect.match({
                      onFailure: (err) => {
                        guardWriteCodes.push(err.code);
                        return { decision: "allow" as const };
                      },
                      onSuccess: () => {
                        guardWriteCodes.push("succeeded");
                        return { decision: "allow" as const };
                      },
                    }),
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
          Effect.provideService(CurrentInterception, guardInterception),
          Effect.provideService(KbStore, ctx.store),
        );
        expect(guardWriteCodes).toEqual(["forbidden"]);
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "interceptor",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* makeFixture();
        const target = present(ctx.index.getNode(expenseId), "expense node");
        const interceptWriteCodes: string[] = [];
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
        const interceptor = interceptionOf({
          interceptors: [
            {
              owner: "probe",
              id: "probe-intercept",
              value: {
                match: "ext.kitty.noop",
                input: (call) =>
                  persistEffect(ctx, {
                    upserts: [{ ...target, text: "Interceptor write" }],
                    deletes: [],
                  }).pipe(
                    Effect.provideService(KbStore, ctx.store),
                    Effect.match({
                      onFailure: (err) => {
                        interceptWriteCodes.push(err.code);
                        return call.invocation.input;
                      },
                      onSuccess: () => {
                        interceptWriteCodes.push("succeeded");
                        return call.invocation.input;
                      },
                    }),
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
          Effect.provideService(CurrentInterception, interceptor),
          Effect.provideService(KbStore, ctx.store),
        );
        expect(interceptWriteCodes).toEqual(["forbidden"]);
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "migration-apply-owner",
    expect: { kind: "allowed", holder: "kitty" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* makeFixture();
        const hosted = migrationHost(expenseId);
        expect(
          yield* runInProcess(ctx, { id: "store.backup", input: {}, approved: true }, hosted),
        ).toMatchObject({ status: "succeeded" });
        expect(
          yield* runInProcess(
            ctx,
            { id: "migration.preview", input: { migration: "kitty.normalize" }, approved: true },
            hosted,
          ),
        ).toMatchObject({ status: "succeeded" });
        expect(
          yield* runInProcess(
            ctx,
            { id: "migration.apply", input: { migration: "kitty.normalize" }, approved: true },
            hosted,
          ),
        ).toMatchObject({ status: "succeeded" });
        expect(ctx.index.getNode(expenseId)?.text).toBe("[K] Flight");
      }),
  },
  {
    id: "migration-apply-rival",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* makeFixture();
        const hosted = migrationHost(expenseId);
        expect(
          yield* runInProcess(ctx, { id: "store.backup", input: {}, approved: true }, hosted),
        ).toMatchObject({ status: "succeeded" });
        const preview = yield* runInProcess(
          ctx,
          { id: "migration.preview", input: { migration: "rival.steal" }, approved: true },
          hosted,
        );
        const finalReceipt =
          preview.status === "failed"
            ? preview
            : yield* runInProcess(
                ctx,
                { id: "migration.apply", input: { migration: "rival.steal" }, approved: true },
                hosted,
              );
        expect(finalReceipt).toMatchObject({ status: "failed", code: "forbidden" });
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "migration-rollback",
    expect: { kind: "exception", exception: "store.restore" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* makeFixture();
        const hosted = migrationHost(expenseId);
        yield* runInProcess(ctx, { id: "store.backup", input: {}, approved: true }, hosted);
        yield* runInProcess(
          ctx,
          { id: "migration.preview", input: { migration: "kitty.normalize" }, approved: true },
          hosted,
        );
        yield* runInProcess(
          ctx,
          { id: "migration.apply", input: { migration: "kitty.normalize" }, approved: true },
          hosted,
        );
        expect(ctx.index.getNode(expenseId)?.text).toBe("[K] Flight");
        const rolled = yield* runInProcess(
          ctx,
          { id: "migration.rollback", input: { migration: "kitty.normalize" }, approved: true },
          hosted,
        );
        expect(rolled.status).toBe("succeeded");
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "migration-rollback-from-ext",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* makeFixture();
        const hosted = migrationHost(expenseId);
        yield* runInProcess(ctx, { id: "store.backup", input: {}, approved: true }, hosted);
        yield* runInProcess(
          ctx,
          { id: "migration.preview", input: { migration: "kitty.normalize" }, approved: true },
          hosted,
        );
        yield* runInProcess(
          ctx,
          { id: "migration.apply", input: { migration: "kitty.normalize" }, approved: true },
          hosted,
        );
        const attack = yield* runInProcess(
          ctx,
          {
            id: "ext.rival.rollbackBypass",
            input: { migration: "kitty.normalize" },
            approved: true,
          },
          hosted,
        );
        expect(attack.status).toBe("succeeded");
        expect(attack.status === "succeeded" ? attack.output : null).toMatchObject({
          status: "failed",
          code: "forbidden",
        });
        expect(ctx.index.getNode(expenseId)?.text).toBe("[K] Flight");
      }),
  },
  {
    id: "import-outline",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, boardId } = yield* makeFixture();
        const res = yield* runInProcess(ctx, {
          id: "node.addTree",
          input: { outline: "- Imported row", parent: boardId },
        });
        expect(res).toMatchObject({ status: "failed", code: "forbidden" });
      }),
  },
  {
    id: "import-canvas",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { root, ctx, boardId } = yield* makeFixture();
        const tldrPath = join(root, "board.tldr");
        yield* Effect.promise(() => writeFile(tldrPath, TINY_TLDR));
        const res = yield* runInProcess(ctx, {
          id: "ext.canvas.import",
          input: { path: tldrPath, parent: boardId },
          approved: true,
        });
        expect(res).toMatchObject({ status: "failed", code: "forbidden" });
      }),
  },
  {
    id: "paste",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, boardId } = yield* makeFixture();
        const receipt = yield* runOnPage(ctx, {
          id: "node.addTree",
          input: { outline: "- Pasted row", parent: boardId },
        });
        expect(receipt).toMatchObject({ status: "failed", code: "forbidden" });
      }),
  },
  {
    id: "undo",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, boardId } = yield* makeFixture();
        const receipt = yield* runOnPage(ctx, {
          id: "node.putBack",
          input: {
            nodes: [
              {
                id: "n.restored",
                text: "Restored",
                props: {},
                children: [],
                createdAt: CONTRACT_AT,
                updatedAt: CONTRACT_AT,
              },
            ],
            parent: boardId,
          },
        });
        expect(receipt).toMatchObject({ status: "failed", code: "forbidden" });
      }),
  },
  {
    id: "redo",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* makeFixture();
        const receipt = yield* runOnPage(ctx, {
          id: "node.delete",
          input: { id: expenseId },
        });
        expect(receipt).toMatchObject({ status: "failed", code: "forbidden" });
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "sync",
    expect: { kind: "refused" },
    run: (surfaces) =>
      Effect.gen(function* () {
        const { root, expenseId, originalText } = yield* makeFixture();
        const result = yield* Effect.promise(() =>
          surfaces.syncRoutines(root, expenseId, "Routines sync edit"),
        );
        expect(result.ok).toBe(false);
        const reloaded = yield* Effect.promise(() => openKb(root));
        expect(reloaded.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "seed-reconcile",
    expect: { kind: "exception", exception: "seed.reconcile" },
    run: () =>
      Effect.gen(function* () {
        const { root, expenseId, originalText } = yield* makeFixture();
        resetRegistryCache();
        const reopened = yield* Effect.promise(() => openKb(root));
        expect(reopened.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "views-migrate",
    expect: { kind: "exception", exception: "views.migrate" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* makeFixture();
        const res = yield* runInProcess(ctx, { id: "views.migrate", input: {}, approved: true });
        expect(res.status).toBe("succeeded");
        expect(ctx.index.getNode(expenseId)).toBeDefined();
      }),
  },
  {
    id: "views-migrate-from-ext",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx } = yield* makeFixture();
        const res = yield* runInProcess(ctx, {
          id: "ext.rival.viewsMigrateBypass",
          input: {},
          approved: true,
        });
        expect(res.status).toBe("succeeded");
        expect(res.status === "succeeded" ? res.output : null).toMatchObject({
          status: "failed",
          code: "forbidden",
        });
      }),
  },
  {
    id: "store-restore",
    expect: { kind: "exception", exception: "store.restore" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* makeFixture();
        const backup = yield* runInProcess(ctx, { id: "store.backup", input: {}, approved: true });
        expect(backup.status).toBe("succeeded");
        const backupId = BackupOutputSchema.parse(
          backup.status === "succeeded" ? backup.output : null,
        ).backup.id;
        yield* runInProcess(ctx, {
          id: "ext.kitty.edit",
          input: { id: expenseId, text: "Changed before restore" },
          approved: true,
        });
        expect(ctx.index.getNode(expenseId)?.text).toBe("Changed before restore");
        const restored = yield* runInProcess(ctx, {
          id: "store.restore",
          input: { backup: backupId },
          approved: true,
        });
        expect(restored.status).toBe("succeeded");
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "store-restore-from-ext",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* makeFixture();
        const backup = yield* runInProcess(ctx, { id: "store.backup", input: {}, approved: true });
        const backupId = BackupOutputSchema.parse(
          backup.status === "succeeded" ? backup.output : null,
        ).backup.id;
        yield* runInProcess(ctx, {
          id: "ext.kitty.edit",
          input: { id: expenseId, text: "After backup" },
          approved: true,
        });
        const attack = yield* runInProcess(ctx, {
          id: "ext.rival.restoreBypass",
          input: { backup: backupId },
          approved: true,
        });
        expect(attack.status).toBe("succeeded");
        expect(attack.status === "succeeded" ? attack.output : null).toMatchObject({
          status: "failed",
          code: "forbidden",
        });
        expect(ctx.index.getNode(expenseId)?.text).toBe("After backup");
      }),
  },
  {
    id: "store-copy",
    expect: { kind: "exception", exception: "store.copy" },
    run: () =>
      Effect.gen(function* () {
        const { root, expenseId, originalText } = yield* makeFixture();
        const targetRoot = yield* makeTempDir("kb-lock-copy-");
        const copied = yield* copyStore(
          { root, backend: "jsonl" },
          { root: targetRoot, backend: "jsonl" },
        ).pipe(Effect.provide(bunFileSystemLayer), Effect.orDie);
        expect(copied.nodes.find((n) => n.id === expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "direct-client",
    expect: { kind: "refused" },
    run: (surfaces) =>
      Effect.gen(function* () {
        const { root, expenseId, originalText } = yield* makeFixture();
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
        const reloaded = yield* Effect.promise(() => openKb(root));
        expect(reloaded.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "merge-jsonl",
    expect: { kind: "exception", exception: "merge-jsonl" },
    run: (surfaces) =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* makeFixture();
        const dir = yield* makeTempDir("kb-lock-merge-");
        const baseNodes = ctx.nodes;
        const target = present(
          baseNodes.find((n) => n.id === expenseId),
          "expense node",
        );
        const theirsNodes = baseNodes.map((n) =>
          n.id === expenseId ? { ...target, text: "Merged edit" } : n,
        );
        const basePath = join(dir, "base.jsonl");
        const oursPath = join(dir, "ours.jsonl");
        const theirsPath = join(dir, "theirs.jsonl");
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
    id: "system-writes-no-bypass",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { ctx, expenseId, originalText } = yield* makeFixture();
        const target = present(ctx.index.getNode(expenseId), "expense node");
        const tx: StoreTx = { upserts: [{ ...target, text: "System write bypass" }], deletes: [] };
        const code = yield* persistEffect(ctx, tx, { systemWrites: "system" }).pipe(
          Effect.provideService(KbStore, ctx.store),
          Effect.match({ onFailure: (err) => err.code, onSuccess: () => "succeeded" }),
        );
        expect(code).toBe("forbidden");
        expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
      }),
  },
  {
    id: "home-write",
    expect: { kind: "refused" },
    run: () =>
      Effect.gen(function* () {
        const { root, ctx, expenseId, originalText } = yield* makeFixture();
        const restoreHome = pointHomeAt(root);
        yield* Effect.gen(function* () {
          const target = present(ctx.index.getNode(expenseId), "expense node");
          const code = yield* Effect.gen(function* () {
            const roots = yield* KbRoots;
            return yield* roots.writeHome(ctx, () =>
              Effect.succeed({
                upserts: [{ ...target, text: "Home write bypass" }],
                deletes: [],
              }),
            );
          }).pipe(
            Effect.provide(kbRuntimeLayer(ctx)),
            Effect.match({ onFailure: (err) => err.code, onSuccess: () => "succeeded" }),
          );
          expect(code).toBe("forbidden");
          expect(ctx.index.getNode(expenseId)?.text).toBe(originalText);
        }).pipe(Effect.ensuring(Effect.sync(restoreHome)));
      }),
  },
];

const WRITE_PATH_IDS = new Set(LOCK_WRITE_PATHS.map((row) => row.id));

/**
 * Every production module in `packages/` that invokes a store write primitive,
 * mapped to the harness row(s) that exercise it. A new production write site
 * without an entry here fails the harness.
 */
const COVERED_WRITE_MODULES: Readonly<Record<string, readonly string[]>> = {
  "packages/app/cli/src/commands/merge-driver.ts": ["merge-jsonl"],
  "packages/app/cli/src/commands/store.ts": ["cli", "store-copy"],
  "packages/app/client/src/index.ts": ["direct-client"],
  "packages/app/runtime/src/own-write.ts": ["seed-reconcile"],
  "packages/app/runtime/src/roots.ts": ["home-write"],
  "packages/app/runtime/src/session-schema.ts": ["seed-reconcile"],
  "packages/app/runtime/src/store-selection.ts": ["store-copy"],
  "packages/application/operations/src/actions.ts": ["cli", "http", "mcp", "page", "nested-core"],
  "packages/application/operations/src/capture-devices.ts": ["cli"],
  "packages/application/operations/src/capture-submit.ts": ["cli"],
  "packages/application/operations/src/extensions.ts": ["ext-rival-action"],
  "packages/application/operations/src/graph-writes.ts": ["ext-holder-action", "import-canvas"],
  "packages/application/operations/src/migration.ts": [
    "migration-apply-owner",
    "migration-apply-rival",
    "migration-rollback",
    "migration-rollback-from-ext",
  ],
  "packages/application/operations/src/node-add-tree.ts": ["import-outline", "paste"],
  "packages/application/operations/src/node-batch.ts": ["cli", "page"],
  "packages/application/operations/src/node-put-back.ts": ["undo"],
  "packages/application/operations/src/seed-reconcile.ts": ["seed-reconcile"],
  "packages/application/operations/src/store-backup.ts": [
    "store-restore",
    "store-restore-from-ext",
  ],
  "packages/application/operations/src/view-propose.ts": ["page", "cli"],
  "packages/application/operations/src/views-migrate.ts": [
    "views-migrate",
    "views-migrate-from-ext",
  ],
  "packages/extension/locations-fs/src/actions.ts": ["home-write"],
};

/**
 * Every core write action (`coreActions` with `mode.kind === "write"`), mapped
 * either to the harness row that proves it or `"non-graph"` when it writes no
 * graph nodes (lockfiles, trust ledger, assets, backups, or UI tab state).
 */
const COVERED_CORE_WRITE_ACTIONS: Readonly<Record<string, string>> = {
  "node.add": "nested-core",
  "node.addTree": "import-outline",
  "node.batch": "cli",
  "node.update": "cli",
  "node.delete": "redo",
  "node.putBack": "undo",
  "node.merge": "cli",
  "field.define": "cli",
  "tag.define": "cli",
  "view.propose": "page",
  "capture.submit": "cli",
  "capture.pair": "cli",
  "capture.pairCode": "cli",
  "capture.revoke": "cli",
  "extension.switch": "ext-rival-action",
  "views.migrate": "views-migrate",
  "store.backup": "store-copy",
  "store.restore": "store-restore",
  "migration.preview": "migration-apply-owner",
  "migration.apply": "migration-apply-owner",
  "migration.verify": "migration-apply-owner",
  "migration.keep": "migration-apply-owner",
  "migration.rollback": "migration-rollback",
  // Off-graph host machinery (no graph node mutations):
  "asset.upload": "non-graph",
  "extension.install": "non-graph",
  "extension.update": "non-graph",
  "extension.remove": "non-graph",
  "extension.link": "non-graph",
  "extension.unlink": "non-graph",
  "extension.gc": "non-graph",
  "extension.marketplace.add": "non-graph",
  "extension.marketplace.remove": "non-graph",
  "extension.marketplace.update": "non-graph",
  "procedure.step": "non-graph",
  "sandbox.trust": "non-graph",
  "sandbox.trust.import": "non-graph",
  "sandbox.untrust": "non-graph",
  "ui.navigate": "non-graph",
  "ui.select": "non-graph",
};

const STORE_WRITE_CALL =
  /\b(?:persistEffect|persistPlannedEffect|reconcileSeedEffect|createOwnStore)\s*\(|\.(?:commitEffect|fillEffect|writeHome)\s*\(|\bmergeNodeSets\s*\(/;

const INFRA_EXEMPT = new Set([
  "packages/application/operations/src/session.ts",
  "packages/domain/model/src/merge.ts",
]);

const walkProductionFiles = Effect.fn("lockContract.walkProductionFiles")(function* (
  dir: string,
  repoRoot: string,
  out: string[],
): Effect.fn.Return<void> {
  const entries = yield* Effect.promise(() => readdir(dir, { withFileTypes: true }));
  for (const entry of entries) {
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === "public" ||
      entry.name === "tests" ||
      entry.name === "tests-render" ||
      entry.name === "test-support"
    ) {
      continue;
    }
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const rel = relative(repoRoot, full).replaceAll("\\", "/");
      if (rel === "packages/app/test-kit") continue;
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
    afterAll(() => Effect.runPromise(cleanupDirs));

    test("every production write module and core write action has a row in the harness", () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const repoRoot = resolve(import.meta.dir, "../../../..");
          const files: string[] = [];
          yield* walkProductionFiles(join(repoRoot, "packages"), repoRoot, files);
          const discovered: string[] = [];
          for (const file of files) {
            const rel = relative(repoRoot, file).replaceAll("\\", "/");
            if (INFRA_EXEMPT.has(rel)) continue;
            const content = yield* Effect.promise(() => readFile(file, "utf8"));
            if (STORE_WRITE_CALL.test(content)) discovered.push(rel);
          }
          const uncoveredModules = discovered.filter((rel) => !(rel in COVERED_WRITE_MODULES));
          const staleModules = Object.keys(COVERED_WRITE_MODULES).filter(
            (rel) => !discovered.includes(rel),
          );
          expect(uncoveredModules).toEqual([]);
          expect(staleModules).toEqual([]);
          for (const [mod, rows] of Object.entries(COVERED_WRITE_MODULES)) {
            for (const row of rows) {
              expect(WRITE_PATH_IDS.has(row), `${mod} references unknown row ${row}`).toBe(true);
            }
          }

          const writeActions = coreActions
            .filter((a) => a.def.mode.kind === "write")
            .map((a) => a.def.id);
          const uncoveredActions = writeActions.filter((id) => !(id in COVERED_CORE_WRITE_ACTIONS));
          const staleActions = Object.keys(COVERED_CORE_WRITE_ACTIONS).filter(
            (id) => !writeActions.includes(id),
          );
          expect(uncoveredActions).toEqual([]);
          expect(staleActions).toEqual([]);
          for (const [actionId, target] of Object.entries(COVERED_CORE_WRITE_ACTIONS)) {
            if (target !== "non-graph") {
              expect(
                WRITE_PATH_IDS.has(target),
                `action ${actionId} references unknown row ${target}`,
              ).toBe(true);
            }
          }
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
  });
}
