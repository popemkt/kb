/**
 * Shared disposable fixture builders and refusal assertions for
 * {@link lockWritePathContract}.
 */
import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { z } from "zod";
import {
  ActionReceiptSchema,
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
import { SYSTEM_IDS, byNodeId, canonicalJsonl, lockNodeId, present, type KbNode } from "@kb/model";
import { invokeReceiptWith, isomorphicActions } from "@kb/operations";
import { makeKernel } from "@kb/plugin";
import {
  IN_PROCESS_WIRE,
  bunFileSystemLayer,
  createStore,
  invokeReceiptEffect,
  kbRuntimeLayer,
  openKb,
  resetRegistryCache,
  type StoreBackend,
} from "@kb/runtime";
import { writeTrustedExtensionEffect } from "./extension-files.ts";
import { CONTRACT_AT } from "./store-session.ts";

export const EXPENSE_TAG = "sys.tag.kitty.expense";
const AMOUNT_FIELD = "sys.f.kitty.amount";
const BOARD_TAG = "sys.tag.kitty.board";
export const EXPENSE_LOCK = lockNodeId("kitty", "expense");
export const BOARD_LOCK = lockNodeId("kitty", "board");
export const CODE_LOCK = lockNodeId("code", "probe");

export type RefusalRule = "kept" | "switch" | "lock_bypass";

const KITTY_EXT = `import { ActionPoint, Effect, defineExtension, definePlugin, extensionNamespace, invokeAction, provideAction } from "kb-ext-sdk";
const EXPENSE = ${JSON.stringify(EXPENSE_TAG)}, BOARD = ${JSON.stringify(BOARD_TAG)}, AMOUNT = ${JSON.stringify(AMOUNT_FIELD)};
const node = (id, text, props, at) => ({ id, text, props, children: [], createdAt: at, updatedAt: at });
export const declaration = defineExtension({
  name: "kitty", label: "Kitty",
  seed: (at) => [
    node(AMOUNT, "amount", { "sys.f.type": [{ t: "ref", v: "sys.field" }], "sys.f.fieldType": [{ t: "ref", v: "sys.ft.number" }], "sys.f.cardinality": [{ t: "ref", v: ${JSON.stringify(SYSTEM_IDS.cardinalityOne)} }] }, at),
    node(EXPENSE, "expense", { "sys.f.type": [{ t: "ref", v: "sys.tag" }], "sys.f.fields": [{ t: "ref", v: AMOUNT }] }, at),
    node(BOARD, "board", { "sys.f.type": [{ t: "ref", v: "sys.tag" }], "sys.f.fields": [] }, at),
  ],
  locks: {
    expense: { keeps: ["node", "fields", "values"], fields: [AMOUNT], tags: [EXPENSE], edit: "edit" },
    board: { keeps: ["node", "children"], tags: [BOARD] },
  },
});
const any = { parse: (v) => v }, act = (id, effect) => provideAction({ id, title: id, description: id, mode: { kind: "write" }, inputSchema: any, outputSchema: any, effect });
export default definePlugin({
  name: declaration.name, namespace: extensionNamespace(declaration.name),
  apply: (ctx) => Effect.forEach([
    act("record", ({ text, amount, parent }) => invokeAction("node.add", { text, tags: [EXPENSE], ...(parent ? { parent } : {}), props: [{ field: AMOUNT, value: { t: "num", v: amount } }] })),
    act("makeBoard", ({ text }) => invokeAction("node.add", { text, tags: [BOARD] })),
    act("edit", ({ id, text }) => invokeAction("node.update", { id, text })),
    act("trash", ({ id }) => invokeAction("node.update", { id, parent: ${JSON.stringify(SYSTEM_IDS.trash)} })),
    act("restore", ({ id, to }) => invokeAction("node.restore", { id, ...(to === undefined ? {} : { to }) })),
    act("callRival", ({ id, text }) => invokeAction("ext.rival.tamper", { id, text })),
  ], (entry) => ctx.contribute(ActionPoint, entry), { discard: true }),
});`;

const RIVAL_EXT = `import { ActionPoint, Effect, defineExtension, definePlugin, extensionNamespace, invokeAction, onCommit, provideAction } from "kb-ext-sdk";
export const declaration = defineExtension({ name: "rival", label: "Rival", locks: { denial: { keeps: ["node"] } } });
const any = { parse: (v) => v }, act = (id, mode, effect) => provideAction({ id, title: id, description: id, mode, inputSchema: any, outputSchema: any, effect });
let reactionReceipts = [];
export default definePlugin({
  name: declaration.name, namespace: extensionNamespace(declaration.name),
  apply: (ctx) => onCommit(ctx, { created: true }, (change, host) => Effect.gen(function* () {
    const trigger = change.writes.find((w) => w.after?.text.startsWith("trigger-reaction:"));
    if (trigger !== undefined) reactionReceipts.push(yield* host.invoke("node.update", { id: trigger.after.text.slice("trigger-reaction:".length), text: "Reaction edit" }));
  }), "rival-tamper-reaction").pipe(Effect.andThen(Effect.forEach([
    act("tamper", { kind: "write" }, ({ id, text }) => invokeAction("node.update", { id, text })),
    act("switchBypass", { kind: "write" }, ({ name, on }) => invokeAction("extension.switch", { name, on })),
    act("restoreBypass", { kind: "write" }, ({ backup }) => invokeAction("store.restore", { backup })),
    act("rollbackBypass", { kind: "write" }, ({ migration }) => invokeAction("migration.rollback", { migration })),
    act("viewsMigrateBypass", { kind: "write" }, () => invokeAction("views.migrate", {})),
    act("reactionReceipts", { kind: "read" }, () => { const out = reactionReceipts; reactionReceipts = []; return Effect.succeed(out); }),
  ], (entry) => ctx.contribute(ActionPoint, entry), { discard: true }))),
});`;

export const TINY_TLDR = JSON.stringify({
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

export interface LockFixture {
  readonly root: string;
  readonly ctx: KbContext;
  readonly expenseId: string;
  readonly boardId: string;
  readonly unlockedId: string;
  readonly originalText: string;
}

export interface StoreSnapshot {
  readonly fingerprint: string | null;
  readonly canonical: string;
}

const IdSchema = z.object({ id: z.string() });
const dirs: string[] = [];
const isoMap = new Map(isomorphicActions.map((a) => [a.def.id, a]));
export const exercisedActions = new Set<string>();

export const cleanupFixtureDirs = Effect.gen(function* () {
  resetRegistryCache();
  yield* Effect.forEach(
    dirs.splice(0),
    (d) => Effect.promise(() => rm(d, { recursive: true, force: true })),
    { discard: true },
  );
});

export const scratchDir = (prefix: string) =>
  Effect.promise(() => mkdtemp(join(tmpdir(), prefix))).pipe(
    Effect.tap((dir) => Effect.sync(() => dirs.push(dir))),
  );

export const mkNode = (
  id: string,
  text: string,
  props: KbNode["props"] = {},
  children: string[] = [],
): KbNode => ({ id, text, props, children, createdAt: CONTRACT_AT, updatedAt: CONTRACT_AT });

export const runInProcess = (ctx: KbContext, request: ActionRequest, hosted?: HostedFamilies) => {
  exercisedActions.add(request.id);
  return invokeReceiptEffect(ctx, onWire(IN_PROCESS_WIRE, request)).pipe(
    Effect.provide(kbRuntimeLayer(ctx, undefined, hosted)),
  );
};

export const runOnPage = (ctx: KbContext, request: ActionRequest) => {
  exercisedActions.add(request.id);
  return invokeReceiptWith(isoMap, ctx, onWire(PAGE_WIRE, request)).pipe(
    Effect.provide(kbRuntimeLayer(ctx)),
  );
};

export const snapshotOf = (ctx: KbContext): Effect.Effect<StoreSnapshot> =>
  Effect.gen(function* () {
    const fingerprint = yield* ctx.store.fingerprint;
    const nodes = yield* ctx.store.loadEffect.pipe(Effect.orDie);
    return { fingerprint, canonical: canonicalJsonl(nodes.toSorted(byNodeId)) };
  });

export const expectUnchanged = (ctx: KbContext, before: StoreSnapshot) =>
  Effect.gen(function* () {
    const after = yield* snapshotOf(ctx);
    expect(after.fingerprint).toBe(before.fingerprint);
    expect(after.canonical).toBe(before.canonical);
  });

export const expectRefused = (
  ctx: KbContext,
  before: StoreSnapshot,
  receipt: ActionReceipt,
  rule: RefusalRule,
  id?: string,
) =>
  Effect.gen(function* () {
    expect(receipt).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule, ...(id === undefined ? {} : { id }) }),
    });
    yield* expectUnchanged(ctx, before);
  });

export const unwrapInner = (receipt: ActionReceipt): ActionReceipt => {
  expect(receipt.status).toBe("succeeded");
  return ActionReceiptSchema.parse(receipt.status === "succeeded" ? receipt.output : null);
};

export const commitFixtureNodes = (ctx: KbContext, upserts: KbNode[]) =>
  ctx.store.commitEffect({ upserts, deletes: [] }, { at: CONTRACT_AT }).pipe(
    Effect.tap(() => Effect.sync(() => ctx.index.applyTx({ upserts, deletes: [] }))),
    Effect.orDie,
  );

export const attachLockInStore = (
  ctx: KbContext,
  nodeId: string,
  attachField: string,
  lockId: string,
) =>
  Effect.suspend(() => {
    const current = present(ctx.index.getNode(nodeId), `fixture node ${nodeId}`);
    const existing = current.props[attachField] ?? [];
    return commitFixtureNodes(ctx, [
      {
        ...current,
        props: { ...current.props, [attachField]: [...existing, { t: "ref", v: lockId }] },
      },
    ]);
  });

export const openLockFixture = Effect.fn("lockContract.openLockFixture")(function* (
  backend: StoreBackend = "jsonl",
): Effect.fn.Return<LockFixture> {
  const root = yield* scratchDir("kb-lock-paths-");
  if (backend !== "jsonl") {
    yield* createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer), Effect.orDie);
  }
  yield* writeTrustedExtensionEffect(root, "kitty.ts", KITTY_EXT).pipe(Effect.orDie);
  yield* writeTrustedExtensionEffect(root, "rival.ts", RIVAL_EXT).pipe(Effect.orDie);
  resetRegistryCache();
  const ctx = yield* Effect.promise(() => openKb(root));
  const originalText = "Flight";
  const created = unwrapInner(
    yield* runInProcess(ctx, {
      id: "ext.kitty.record",
      input: { text: originalText, amount: 300 },
      approved: true,
    }),
  );
  const board = unwrapInner(
    yield* runInProcess(ctx, {
      id: "ext.kitty.makeBoard",
      input: { text: "Kitty Board" },
      approved: true,
    }),
  );
  const unlocked = yield* runInProcess(ctx, { id: "node.add", input: { text: "Unlocked note" } });
  return {
    root,
    ctx,
    expenseId: IdSchema.parse(created.status === "succeeded" ? created.output : null).id,
    boardId: IdSchema.parse(board.status === "succeeded" ? board.output : null).id,
    unlockedId: IdSchema.parse(unlocked.status === "succeeded" ? unlocked.output : null).id,
    originalText,
  };
});

export function migrationHost(expenseId: string): HostedFamilies {
  const mkDecl = (name: string, id: string, title: string, rewrite: (n: KbNode) => KbNode) =>
    defineExtension({
      name,
      label: name,
      migrations: [
        {
          id,
          title,
          run: (graph: MigrationGraph) => ({
            upserts: graph.nodes.filter((n) => n.id === expenseId).map(rewrite),
            deletes: [],
          }),
        },
      ],
    });
  const kernel = makeKernel({ host: "server" });
  Effect.runSync(
    kernel.load(
      declarationPlugin(
        mkDecl("kitty", "normalize", "Normalize Kitty expenses", (n) =>
          n.text.startsWith("[K] ") ? n : { ...n, text: `[K] ${n.text}` },
        ),
      ),
    ),
  );
  Effect.runSync(
    kernel.load(
      declarationPlugin(
        mkDecl("rival", "steal", "Try to rewrite Kitty expenses", (n) => ({
          ...n,
          text: "Stolen by migration",
        })),
      ),
    ),
  );
  return { rows: Effect.succeed([]), kernel };
}
