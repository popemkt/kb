/**
 * Shared disposable fixture builders and refusal assertions for
 * {@link lockWritePathContract}.
 */
import { BUNDLED_TEXT_FORMATS } from "@kb/bundled";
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
  type ActionInvocation,
  type ActionReceipt,
  type ActionRequest,
  type HostedFamilies,
  type KbContext,
  type MigrationGraph,
} from "@kb/contracts";
import {
  SYSTEM_IDS,
  byNodeId,
  canonicalJsonl,
  declaredLocksOf,
  extensionNodeId,
  present,
  type KbNode,
} from "@kb/model";
import { invokeReceiptWith, isomorphicActionsFor } from "@kb/operations";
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
import { writeExtensionManifestEffect, writeTrustedExtensionEffect } from "./extension-files.ts";
import { CONTRACT_AT } from "./store-session.ts";

export const EXPENSE_TAG = "sys.tag.kitty.expense";
export const AMOUNT_FIELD = "sys.f.kitty.amount";
export const FREE_NOTE_FIELD = "sys.f.kitty.freeNote";
export const EXTRA_FIELD = "sys.f.kitty.extra";
export const EXT_ID_FIELD = "sys.f.kitty.externalId";
const BOARD_TAG = "sys.tag.kitty.board";
/** The two lock records the new model stores in the graph. */
export const LOCK_FIELD = "sys.f.lock";
const EXTENSION_LOCKS_FIELD = "sys.f.extension.locks";
export const PEOPLE = "people";

export type RefusalRule = "kept" | "switch" | "lock_bypass" | "missing";

const KITTY_EXT = `import { ActionPoint, Effect, defineExtension, definePlugin, extensionNamespace, invokeAction, provideAction } from "kb-ext-sdk";
const EXPENSE = ${JSON.stringify(EXPENSE_TAG)}, BOARD = ${JSON.stringify(BOARD_TAG)}, AMOUNT = ${JSON.stringify(AMOUNT_FIELD)}, FREE = ${JSON.stringify(FREE_NOTE_FIELD)}, EXTRA = ${JSON.stringify(EXTRA_FIELD)}, EXT_ID = ${JSON.stringify(EXT_ID_FIELD)};
const node = (id, text, props, at) => ({ id, text, props, children: [], createdAt: at, updatedAt: at });
const field = (at, id, text, type, one) => ({ ...node(id, text, { "sys.f.type": [{ t: "ref", v: "sys.field" }], "sys.f.fieldType": [{ t: "ref", v: type }], ...(one ? { "sys.f.cardinality": [{ t: "ref", v: ${JSON.stringify(SYSTEM_IDS.cardinalityOne)} }] } : {}) }, at), children: [] });
export const declaration = defineExtension({
  name: "kitty", label: "Kitty",
  seed: (at) => [
    field(at, AMOUNT, "amount", "sys.ft.number", true),
    field(at, FREE, "free note", "sys.ft.text", true),
    field(at, EXTRA, "extra", "sys.ft.text", true),
    field(at, EXT_ID, "external id", "sys.ft.text", true),
    node(EXPENSE, "expense", { "sys.f.type": [{ t: "ref", v: "sys.tag" }], "sys.f.fields": [{ t: "ref", v: AMOUNT }, { t: "ref", v: FREE }] }, at),
    node(BOARD, "board", { "sys.f.type": [{ t: "ref", v: "sys.tag" }], "sys.f.fields": [] }, at),
  ],
});
const any = { parse: (v) => v }, act = (id, effect) => provideAction({ id, title: id, description: id, mode: { kind: "write" }, inputSchema: any, outputSchema: any, effect });
export default definePlugin({
  name: declaration.name, namespace: extensionNamespace(declaration.name),
  apply: (ctx) => Effect.forEach([
    act("record", ({ text, amount, parent }) => invokeAction("node.add", { text, tags: [EXPENSE], ...(parent ? { parent } : {}), props: [{ field: AMOUNT, value: { t: "num", v: amount } }] })),
    act("makeBoard", ({ text }) => invokeAction("node.add", { text, tags: [BOARD] })),
    act("makeNote", ({ id, text }) => invokeAction("node.add", { id, text, parent: null })),
    act("importOutline", ({ outline, parent }) => invokeAction("node.addTree", { outline, parent })),
    act("forge", ({ id, field, value }) => invokeAction("node.update", { id, setProps: [{ field, value: typeof value === "object" && value !== null ? value : { t: "str", v: value } }], force: true })),
    act("edit", ({ id, text }) => invokeAction("node.update", { id, text })),
    act("setExternal", ({ id, extId }) => invokeAction("node.update", { id, setProps: [{ field: EXT_ID, value: { t: "str", v: extId } }] })),
    act("lockNode", ({ id, parts, fields }) => invokeAction("node.lock", { id, ...(parts ? { parts } : {}), ...(fields ? { fields } : {}) })),
    act("unlockNode", ({ id, parts, fields }) => invokeAction("node.unlock", { id, ...(parts ? { parts } : {}), ...(fields ? { fields } : {}) })),
    act("trash", ({ id }) => invokeAction("node.update", { id, parent: ${JSON.stringify(SYSTEM_IDS.trash)} })),
    act("restore", ({ id, to }) => invokeAction("node.restore", { id, ...(to === undefined ? {} : { to }) })),
    act("remove", ({ id }) => invokeAction("node.delete", { id })),
    act("callRival", ({ id, text }) => invokeAction("ext.rival.tamper", { id, text })),
  ], (entry) => ctx.contribute(ActionPoint, entry), { discard: true }),
});`;

const RIVAL_EXT = `import { ActionPoint, Effect, defineExtension, definePlugin, extensionNamespace, invokeAction, onCommit, provideAction } from "kb-ext-sdk";
export const declaration = defineExtension({ name: "rival", label: "Rival" });
const any = { parse: (v) => v }, act = (id, mode, effect) => provideAction({ id, title: id, description: id, mode, inputSchema: any, outputSchema: any, effect });
let reactionReceipts = [];
export default definePlugin({
  name: declaration.name, namespace: extensionNamespace(declaration.name),
  apply: (ctx) => onCommit(ctx, { created: true }, (change, host) => Effect.gen(function* () {
    const trigger = change.writes.find((w) => w.after?.text.startsWith("trigger-reaction:"));
    if (trigger !== undefined) reactionReceipts.push(yield* host.invoke("node.update", { id: trigger.after.text.slice("trigger-reaction:".length), text: "Reaction edit" }));
  }), "rival-tamper-reaction").pipe(Effect.andThen(Effect.forEach([
    act("changeTags", { kind: "write" }, input => invokeAction("node.update", input)),
    act("tamper", { kind: "write" }, ({ id, text }) => invokeAction("node.update", { id, text })),
    act("switchBypass", { kind: "write" }, ({ name, on }) => invokeAction("extension.switch", { name, on })),
    act("releaseBypass", { kind: "write" }, ({ holder }) => invokeAction("lock.release", { holder })),
    act("adoptBypass", { kind: "write" }, ({ holder }) => invokeAction("lock.adopt", { holder })),
    act("restoreBypass", { kind: "write" }, ({ backup }) => invokeAction("store.restore", { backup })),
    act("rollbackBypass", { kind: "write" }, ({ migration }) => invokeAction("migration.rollback", { migration })),
    act("viewsMigrateBypass", { kind: "write" }, () => invokeAction("views.migrate", {})),
    act("lockNode", { kind: "write" }, ({ id, parts, fields }) => invokeAction("node.lock", { id, ...(parts ? { parts } : {}), ...(fields ? { fields } : {}) })),
    act("unlockNode", { kind: "write" }, ({ id, parts, fields }) => invokeAction("node.unlock", { id, ...(parts ? { parts } : {}), ...(fields ? { fields } : {}) })),
    act("reactionReceipts", { kind: "read" }, () => { const out = reactionReceipts; reactionReceipts = []; return Effect.succeed(out); }),
  ], (entry) => ctx.contribute(ActionPoint, entry), { discard: true }))),
});`;

const KITTY_MANIFEST = {
  description: "Kitty test fixture with declared locks.",
  locks: {
    tags: {
      [EXPENSE_TAG]: {
        parts: ["node", "fields", "values"],
        fields: [AMOUNT_FIELD],
        edit: "edit",
      },
      [BOARD_TAG]: { parts: ["node", "children"] },
    },
    fields: { [EXT_ID_FIELD]: { edit: "setExternal" } },
  },
};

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
  readonly extPlacedId: string;
  readonly personPlacedId: string;
  readonly originalText: string;
}

export type LockPart = "node" | "children" | "fields" | "values";

/** One placed-lock entry as the record stores it. */
export const lockEntry = (
  holder: string,
  parts: readonly LockPart[],
  fields?: readonly string[],
  edit?: string,
): string =>
  JSON.stringify({
    holder,
    parts,
    ...(fields === undefined || fields.length === 0 ? {} : { fields }),
    ...(edit === undefined ? {} : { edit }),
  });

const aspectRef = (v: string) => ({ t: "ref" as const, v });
const aspectStr = (v: string) => ({ t: "str" as const, v });

/** Nodes and locks covering the four parts, a field-level value lock, and Trash provenance. */
export const aspectFixture = (ctx: LockFixture["ctx"]) =>
  Effect.gen(function* () {
    const kitty = extensionNodeId("kitty");
    const placed = (
      parts: readonly LockPart[],
      opts: { readonly fields?: readonly string[]; readonly edit?: string } = {},
    ): KbNode["props"] => ({
      [LOCK_FIELD]: [{ t: "str", v: lockEntry(kitty, parts, opts.fields, opts.edit) }],
    });
    const field = (id: string, text: string) =>
      mkNode(id, text, { [SYSTEM_IDS.typeField]: [aspectRef(SYSTEM_IDS.field)] });
    const existing = declaredLocksOf(ctx.index.getNode(kitty));
    yield* declareLockInStore(ctx, kitty, {
      ...existing,
      fields: { ...existing?.fields, "f.tracked": {} },
    });
    yield* commitFixtureNodes(ctx, [
      field("f.amount", "amount"),
      field("f.aspect", "aspect"),
      field("f.note", "note"),
      field("f.other", "other"),
      field("f.tracked", "tracked"),
      mkNode("n.children", "Children locked", placed(["children"]), ["n.children.kid"]),
      mkNode("n.children.kid", "Kid"),
      mkNode("n.fields", "Fields locked", {
        ...placed(["fields"]),
        "f.aspect": [aspectStr("kept")],
      }),
      mkNode("n.values", "Values locked", {
        ...placed(["values"], { fields: ["f.amount"] }),
        "f.amount": [{ t: "num", v: 1 }],
      }),
      mkNode("n.field", "Field locked", { "f.tracked": [aspectStr("value")] }),
      mkNode("n.noField", "No field", { "f.other": [aspectStr("other")] }),
      mkNode("n.prov", "Provenance", {
        ...placed(["values"]),
        "f.note": [aspectStr("note")],
      }),
      mkNode("n.wrapChildren", "Wrap children", {}, ["n.deepChildren"]),
      mkNode("n.deepChildren", "Deep children", placed(["children"]), ["n.deepChildren.kid"]),
      mkNode("n.deepChildren.kid", "Deep kid"),
      mkNode("n.wrapFields", "Wrap fields", {}, ["n.deepFields"]),
      mkNode("n.deepFields", "Deep fields", {
        ...placed(["fields"]),
        "f.aspect": [aspectStr("x")],
      }),
      mkNode("n.wrapValues", "Wrap values", {}, ["n.deepValues"]),
      mkNode("n.deepValues", "Deep values", {
        ...placed(["values"], { fields: ["f.amount"] }),
        "f.amount": [{ t: "num", v: 1 }],
      }),
      mkNode("n.wrapField", "Wrap field", {}, ["n.deepField"]),
      mkNode("n.deepField", "Deep field", { "f.tracked": [aspectStr("v")] }),
    ]);
    return {
      targets: {
        children: "n.children",
        fields: "n.fields",
        values: "n.values",
        field: "n.field",
      } as const,
      wrappers: {
        children: { wrapper: "n.wrapChildren", deep: "n.deepChildren" },
        fields: { wrapper: "n.wrapFields", deep: "n.deepFields" },
        values: { wrapper: "n.wrapValues", deep: "n.deepValues" },
        field: { wrapper: "n.wrapField", deep: "n.deepField" },
      } as const,
      noField: "n.noField",
      prov: "n.prov",
    };
  });

export interface StoreSnapshot {
  readonly fingerprint: string | null;
  readonly canonical: string;
}

const IdSchema = z.object({ id: z.string() });
const dirs: string[] = [];
const isoMap = new Map(isomorphicActionsFor(BUNDLED_TEXT_FORMATS).map((a) => [a.def.id, a]));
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

export const runInProcess = (
  ctx: KbContext,
  request: ActionRequest | ActionInvocation,
  hosted?: HostedFamilies,
) => {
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

export const placeLockInStore = (ctx: KbContext, nodeId: string, entry: string) =>
  Effect.suspend(() => {
    const current = present(ctx.index.getNode(nodeId), `fixture node ${nodeId}`);
    const existing = current.props[LOCK_FIELD] ?? [];
    return commitFixtureNodes(ctx, [
      {
        ...current,
        props: { ...current.props, [LOCK_FIELD]: [...existing, { t: "str", v: entry }] },
      },
    ]);
  });

export const declareLockInStore = (ctx: KbContext, extensionNode: string, declaration: unknown) =>
  Effect.suspend(() => {
    const current = present(ctx.index.getNode(extensionNode), `fixture node ${extensionNode}`);
    return commitFixtureNodes(ctx, [
      {
        ...current,
        props: {
          ...current.props,
          [EXTENSION_LOCKS_FIELD]: [{ t: "str", v: JSON.stringify(declaration) }],
        },
      },
    ]);
  });

export const dottedHolders = Effect.fn("lockContract.dottedHolders")(function* (
  backend: StoreBackend,
) {
  const root = yield* scratchDir("kb-lock-names-");
  if (backend !== "jsonl")
    yield* createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer), Effect.orDie);
  const tag = "sys.tag.review.family.expense";
  for (const name of ["review", "review.family"]) {
    yield* writeExtensionManifestEffect(root, name, {
      locks: { tags: { [tag]: { parts: ["node"] } } },
    }).pipe(Effect.orDie);
    yield* writeTrustedExtensionEffect(
      root,
      name + ".ts",
      KITTY_EXT.replaceAll("kitty", name),
    ).pipe(Effect.orDie);
  }
  resetRegistryCache();
  return yield* Effect.promise(() => openKb(root));
});

export const openLockFixture = Effect.fn("lockContract.openLockFixture")(function* (
  backend: StoreBackend = "jsonl",
): Effect.fn.Return<LockFixture> {
  const root = yield* scratchDir("kb-lock-paths-");
  if (backend !== "jsonl") {
    yield* createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer), Effect.orDie);
  }
  yield* writeExtensionManifestEffect(root, "kitty", KITTY_MANIFEST).pipe(Effect.orDie);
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
  const extPlaced = yield* runInProcess(ctx, {
    id: "node.add",
    input: {
      text: "Extension locked",
      props: [
        { field: AMOUNT_FIELD, value: { t: "num", v: 1 } },
        { field: FREE_NOTE_FIELD, value: { t: "str", v: "free one" } },
      ],
    },
  });
  const extPlacedId = IdSchema.parse(extPlaced.status === "succeeded" ? extPlaced.output : null).id;
  const extLocked = unwrapInner(
    yield* runInProcess(ctx, {
      id: "ext.kitty.lockNode",
      input: {
        id: extPlacedId,
        parts: ["node", "children", "fields", "values"],
        fields: [AMOUNT_FIELD],
      },
      approved: true,
    }),
  );
  expect(extLocked.status).toBe("succeeded");
  const personPlaced = yield* runInProcess(ctx, {
    id: "node.add",
    input: {
      text: "Person locked",
      props: [
        { field: AMOUNT_FIELD, value: { t: "num", v: 2 } },
        { field: FREE_NOTE_FIELD, value: { t: "str", v: "free two" } },
      ],
    },
  });
  const personPlacedId = IdSchema.parse(
    personPlaced.status === "succeeded" ? personPlaced.output : null,
  ).id;
  const personLocked = yield* runInProcess(ctx, {
    id: "node.lock",
    input: {
      id: personPlacedId,
      parts: ["node", "children", "fields", "values"],
      fields: [AMOUNT_FIELD],
    },
  });
  expect(personLocked).toMatchObject({ status: "succeeded" });
  return {
    root,
    ctx,
    expenseId: IdSchema.parse(created.status === "succeeded" ? created.output : null).id,
    boardId: IdSchema.parse(board.status === "succeeded" ? board.output : null).id,
    unlockedId: IdSchema.parse(unlocked.status === "succeeded" ? unlocked.output : null).id,
    extPlacedId,
    personPlacedId,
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
