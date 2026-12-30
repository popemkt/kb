/**
 * Who created a node, and whether someone else has changed it since, over
 * every store backend (DESIGN.md → Data model → write protection): what the
 * commit writes on creation, what marks a change by another, how caller
 * writes to the record are ignored, hiding from backlinks/search/export, and
 * what copies, merges, migrations, undo/redo, Trash, seed retirement,
 * `store.restore`, reactions, and retried commits do.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { z } from "zod";
import {
  ActionReceiptSchema,
  declarationPlugin,
  defineExtension,
  onWire,
  type ActionInvocation,
  type ActionReceipt,
  type HostedFamilies,
  type KbContext,
  type MigrationGraph,
} from "@kb/contracts";
import {
  SYSTEM_IDS,
  creationOf,
  extensionNodeId,
  present,
  type DomainError,
  type KbNode,
  type StoreTx,
} from "@kb/model";
import { persistEffect, storeBackupDef } from "@kb/operations";
import { makeKernel } from "@kb/plugin";
import { backlinksQuery } from "@kb/query";
import {
  IN_PROCESS_WIRE,
  bunFileSystemLayer,
  invokeReceiptEffect,
  kbRuntimeLayer,
  openKbEffect,
  resetRegistryCache,
} from "@kb/runtime";
import {
  trustExtensionEffect,
  writeExtensionEffect,
  writeExtensionManifestEffect,
  writeTrustedExtensionEffect,
} from "./extension-files.ts";
import { raceAction } from "./writers-contract.ts";
import { CONTRACT_AT as AT, plainNode, scratchRoot, type StoreFactory } from "./store-session.ts";

const { createdByField: CREATED_BY, changedByOthersField: CHANGED_BY_OTHERS, trash } = SYSTEM_IDS;
const ALPHA = extensionNodeId("alpha");
const BETA = extensionNodeId("beta");
const RIVAL = extensionNodeId("rival");

const IdsSchema = z.object({ ids: z.array(z.string()) });
const ExportSchema = z.object({ text: z.string() });
const VerifySchema = z.object({ state: z.string(), problems: z.array(z.string()) });
const BetaCallSchema = z.object({
  made: ActionReceiptSchema,
  edited: ActionReceiptSchema,
});

const alphaExt = (retiredField = false) => `
import { ActionPoint, Effect, defineExtension, definePlugin, extensionNamespace, invokeAction, onCommit, provideAction } from "kb-ext-sdk";
const field = (id, text, at) => ({
  id,
  text,
  props: {
    "sys.f.type": [{ t: "ref", v: "sys.field" }],
    "sys.f.fieldType": [{ t: "ref", v: "sys.ft.text" }],
  },
  children: [],
  createdAt: at,
  updatedAt: at,
});
export const declaration = defineExtension({
  name: "alpha",
  label: "Alpha",
  seed: (at) => [${retiredField ? 'field("sys.f.alpha.new", "alpha new", at)' : 'field("sys.f.alpha.old", "alpha old", at)'}],
  ${retiredField ? 'retires: [{ from: "sys.f.alpha.old", to: "sys.f.alpha.new" }],' : ""}
});
const any = { parse: (v) => v };
const act = (id, effect) => provideAction({ id, title: id, description: id, mode: { kind: "write" }, inputSchema: any, outputSchema: any, effect });
const joinFiber = (fiber) => Effect.callback((resume) => { fiber.addObserver((exit) => resume(exit)); });
const add = (input) => invokeAction("node.add", {
  id: input.id,
  text: input.text,
  parent: input.parent === undefined ? null : input.parent,
  ...(input.props ? { props: input.props } : {}),
  ...(input.tags ? { tags: input.tags } : {}),
});
export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) => onCommit(ctx, { created: true }, (change, host) => Effect.gen(function* () {
    const trigger = change.writes.find((w) => w.after?.text.startsWith("react-alpha:"));
    if (trigger === undefined) return;
    const targetId = trigger.after.text.slice("react-alpha:".length);
    yield* host.invoke("node.add", { id: "n.reaction-made", text: "Reaction made", parent: null });
    yield* host.invoke("node.update", { id: targetId, text: "Reaction edited" });
  }), "alpha-reaction").pipe(Effect.andThen(Effect.forEach([
    act("make", (input) => add(input)),
    act("makeBatch", (input) => invokeAction("node.batch", {
      calls: [
        { action: "node.add", input: { id: input.id, text: input.text, parent: null } },
        { action: "node.update", input: { id: input.id, text: input.text + "!" } },
      ],
    })),
    act("edit", (input) => invokeAction("node.update", { id: input.id, text: input.text })),
    act("batchEdit", (input) => invokeAction("node.batch", {
      calls: [{ action: "node.update", input: { id: input.id, text: input.text } }],
    })),
    act("editField", (input) => invokeAction("node.update", {
      id: input.id,
      setProps: [{ field: input.field, value: { t: "str", v: input.value } }],
    })),
    act("addChild", (input) => invokeAction("node.add", { id: input.childId, text: input.text, parent: input.parent })),
    act("callBeta", (input) => Effect.gen(function* () {
      const made = yield* invokeAction("ext.beta.make", { id: input.id, text: input.text });
      const edited = yield* invokeAction("ext.beta.edit", { id: input.editId, text: input.editText });
      return { made, edited };
    })),
    act("fork", (input) => Effect.gen(function* () {
      const first = yield* Effect.forkChild(add({ id: input.ids[0], text: input.text }));
      yield* joinFiber(first);
      yield* Effect.all([
        add({ id: input.ids[1], text: input.text }),
        add({ id: input.ids[2], text: input.text }),
      ], { concurrency: "unbounded" });
      yield* Effect.scoped(Effect.flatMap(Effect.forkScoped(add({ id: input.ids[3], text: input.text })), joinFiber));
      return { ok: true };
    })),
    act("importOutline", (input) => invokeAction("node.addTree", { outline: input.outline, parent: null })),
    act("merge", (input) => invokeAction("node.merge", { id: input.id, into: input.into })),
    act("forge", (input) => invokeAction("node.update", {
      id: input.id,
      setProps: [{ field: input.field, value: input.value }],
      force: true,
    })),
  ], (entry) => ctx.contribute(ActionPoint, entry), { discard: true }))),
});
`;

const BETA_EXT = `
import { ActionPoint, Effect, defineExtension, definePlugin, extensionNamespace, invokeAction, provideAction } from "kb-ext-sdk";
export const declaration = defineExtension({ name: "beta", label: "Beta" });
const any = { parse: (v) => v };
const act = (id, effect) => provideAction({ id, title: id, description: id, mode: { kind: "write" }, inputSchema: any, outputSchema: any, effect });
export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) => Effect.forEach([
    act("make", (input) => invokeAction("node.add", {
      id: input.id,
      text: input.text,
      parent: null,
      ...(input.props ? { props: input.props } : {}),
    })),
    act("edit", (input) => invokeAction("node.update", { id: input.id, text: input.text })),
  ], (entry) => ctx.contribute(ActionPoint, entry), { discard: true }),
});
`;

const GAMMA_EXT = `
import { Effect, defineExtension, definePlugin, extensionNamespace } from "kb-ext-sdk";
const node = (id, text, props, at) => ({ id, text, props, children: [], createdAt: at, updatedAt: at });
export const declaration = defineExtension({
  name: "gamma",
  label: "Gamma",
  seed: (at) => [
    node("sys.tag.gamma.t", "gamma tag", { "sys.f.type": [{ t: "ref", v: "sys.tag" }] }, at),
  ],
});
export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: () => Effect.void,
});
`;

const GAMMA_MANIFEST = {
  description: "Gamma fixture with a values-locked tag.",
  locks: { tags: { "sys.tag.gamma.t": { parts: ["values"] } } },
};

type CallRequest = Pick<ActionInvocation, "id" | "input"> & Partial<ActionInvocation>;

interface World {
  readonly root: string;
  readonly ctx: KbContext;
  readonly other: KbContext;
  readonly otherCall: (request: CallRequest) => Effect.Effect<ActionReceipt>;
  readonly call: (request: CallRequest) => Effect.Effect<ActionReceipt>;
  readonly write: (
    tx: StoreTx,
    options?: NonNullable<Parameters<typeof persistEffect>[2]>,
  ) => Effect.Effect<unknown, DomainError>;
  readonly node: (id: string) => KbNode | undefined;
  readonly record: (id: string) => ReturnType<typeof creationOf>;
}

const ALPHA_MIGRATIONS = [
  ...["clean", "edited", "unknown"].map((id) => ({
    id,
    title: "Fold a child into its parent",
    run: (graph: MigrationGraph) => {
      const parent = graph.nodeOf("n.parent-" + id);
      const child = graph.nodeOf("n.child-" + id);
      if (!parent || !child) return { upserts: [], deletes: [] };
      return {
        upserts: [{ ...parent, text: parent.text + " " + child.text, children: [] }],
        deletes: [child.id],
      };
    },
  })),
  ...["stayEdited", "stayClean"].map((id) => ({
    id,
    title: "Move words between two surviving notes",
    run: (graph: MigrationGraph) => {
      const src = graph.nodeOf("n.src-" + id);
      const dst = graph.nodeOf("n.dst-" + id);
      if (!src || !dst || src.text === "") return { upserts: [], deletes: [] };
      return {
        upserts: [
          { ...src, text: "" },
          { ...dst, text: dst.text + " " + src.text },
        ],
        deletes: [],
      };
    },
  })),
  {
    id: "copy",
    title: "Copy an extension node",
    run: (graph: MigrationGraph) => {
      const src = graph.nodeOf("n.mig-src");
      return src === undefined || graph.nodeOf("n.mig-copy") !== undefined
        ? { upserts: [], deletes: [] }
        : { upserts: [{ ...src, id: "n.mig-copy" }], deletes: [] };
    },
  },
  {
    id: "rekeyOwn",
    title: "Give alpha's edited node a new id",
    run: (graph: MigrationGraph) => {
      const src = graph.nodeOf("n.mig-own");
      return src === undefined
        ? { upserts: [], deletes: [] }
        : { upserts: [{ ...src, id: "n.mig-own-v2" }], deletes: ["n.mig-own"] };
    },
  },
  {
    id: "rekeyPerson",
    title: "Give a person's note a new id",
    run: (graph: MigrationGraph) => {
      const src = graph.nodeOf("n.mig-person");
      return src === undefined
        ? { upserts: [], deletes: [] }
        : { upserts: [{ ...src, id: "n.mig-person-v2" }], deletes: ["n.mig-person"] };
    },
  },
  {
    id: "extractField",
    title: "Move a filled-in field to a new child node",
    run: (graph: MigrationGraph) => {
      const parent = graph.nodeOf("n.mig-parent");
      const val = parent?.props[SYSTEM_IDS.descriptionField]?.[0];
      if (parent === undefined || val?.t !== "str") return { upserts: [], deletes: [] };
      const { [SYSTEM_IDS.descriptionField]: _removed, ...rest } = parent.props;
      const child: KbNode = {
        id: "n.mig-child",
        text: val.v,
        props: {},
        children: [],
        createdAt: graph.at,
        updatedAt: graph.at,
      };
      return {
        upserts: [{ ...parent, props: rest, children: [...parent.children, child.id] }, child],
        deletes: [],
      };
    },
  },
  {
    id: "editOwn",
    title: "Edit alpha's untouched node in place",
    run: (graph: MigrationGraph) => {
      const node = graph.nodeOf("n.mig-edit-own");
      return node === undefined || node.text === "Migrated own"
        ? { upserts: [], deletes: [] }
        : { upserts: [{ ...node, text: "Migrated own" }], deletes: [] };
    },
  },
  {
    id: "rankedFull",
    title: "Create a node with its own order and rewrite alpha's nodes without the record",
    run: (graph: MigrationGraph) => {
      const full = graph.nodeOf("n.mig-full");
      if (full === undefined) return { upserts: [], deletes: [] };
      const ranked: KbNode = {
        id: "n.mig-ranked",
        text: "Ranked by migration",
        order: "zzzz",
        props: {
          [CREATED_BY]: [{ t: "ref", v: BETA }],
          [CHANGED_BY_OTHERS]: [{ t: "bool", v: false }],
        },
        children: [],
        createdAt: graph.at,
        updatedAt: graph.at,
      };
      const rewritten: KbNode = {
        id: full.id,
        text: "Rewritten in full",
        ...(full.order === undefined ? {} : { order: full.order }),
        props: {},
        children: [...full.children],
        createdAt: full.createdAt,
        updatedAt: full.updatedAt,
      };
      return { upserts: [ranked, rewritten], deletes: [] };
    },
  },
];

const opened = Effect.fn("creationContract.opened")(function* (makeStore: StoreFactory) {
  const root = yield* scratchRoot;
  const store = makeStore(root);
  yield* store
    .commitEffect({ upserts: [], deletes: [] }, { at: AT })
    .pipe(Effect.ensuring(store.closeEffect));
  yield* writeTrustedExtensionEffect(root, "alpha.ts", alphaExt(false)).pipe(
    Effect.mapError((cause) => new Error(String(cause))),
    Effect.orDie,
  );
  yield* writeTrustedExtensionEffect(root, "beta.ts", BETA_EXT).pipe(
    Effect.mapError((cause) => new Error(String(cause))),
    Effect.orDie,
  );
  yield* writeExtensionEffect(root, "gamma.ts", GAMMA_EXT);
  yield* writeExtensionManifestEffect(root, "gamma", GAMMA_MANIFEST);
  yield* trustExtensionEffect(root, "gamma.ts").pipe(
    Effect.mapError((cause) => new Error(String(cause))),
    Effect.orDie,
  );
  resetRegistryCache();
  const open = () =>
    Effect.acquireRelease(
      openKbEffect(root).pipe(Effect.provide(bunFileSystemLayer)),
      (session) => session.store.closeEffect,
    );
  const ctx = yield* open();
  const other = yield* open();
  yield* Effect.acquireRelease(Effect.void, () => Effect.sync(() => resetRegistryCache()));
  const kernel = makeKernel({ host: "server" });
  yield* kernel.load(
    declarationPlugin(
      defineExtension({
        name: "alpha",
        label: "Alpha",
        migrations: ALPHA_MIGRATIONS,
      }),
    ),
  );
  const hosted: HostedFamilies = { rows: Effect.succeed([]), kernel };
  const call = (request: CallRequest) =>
    invokeReceiptEffect(ctx, onWire(IN_PROCESS_WIRE, request)).pipe(
      Effect.provide(kbRuntimeLayer(ctx, undefined, hosted)),
    );
  const otherCall = (request: CallRequest) =>
    invokeReceiptEffect(other, onWire(IN_PROCESS_WIRE, request)).pipe(
      Effect.provide(kbRuntimeLayer(other)),
    );
  const write = (tx: StoreTx, options?: NonNullable<Parameters<typeof persistEffect>[2]>) =>
    persistEffect(ctx, tx, options).pipe(Effect.provide(kbRuntimeLayer(ctx)));
  return {
    root,
    ctx,
    other,
    otherCall,
    call,
    write,
    node: (id: string) => ctx.index.getNode(id),
    record: (id: string) => creationOf(ctx.index.getNode(id)),
  };
});

/** `outer` was an extension action that returned the receipt of a core call. */
const inner = (outer: ActionReceipt): ActionReceipt => {
  expect(outer.status).toBe("succeeded");
  return ActionReceiptSchema.parse(outer.status === "succeeded" ? outer.output : null);
};

const succeeded = (receipt: ActionReceipt): unknown => {
  expect(receipt.status, JSON.stringify(receipt)).toBe("succeeded");
  return receipt.status === "succeeded" ? receipt.output : null;
};

type Property = (world: World) => Effect.Effect<void, DomainError>;

const eachCaller: Property = (world) =>
  Effect.gen(function* () {
    // Seeded nodes already carry their declaration's owner; they get no record.
    for (const id of [trash, SYSTEM_IDS.tag, SYSTEM_IDS.typeField, ALPHA]) {
      expect(creationOf(world.node(id))).toBeNull();
    }
    expect(
      succeeded(
        yield* world.call({
          id: "ext.alpha.make",
          input: { id: "n.alpha", text: "Note" },
          approved: true,
        }),
      ),
    ).toBeDefined();
    expect(creationOf(world.node("n.alpha"))).toEqual({ by: ALPHA, changed: false });
    expect(world.node("n.alpha")?.props[CREATED_BY]).toEqual([{ t: "ref", v: ALPHA }]);
    expect(world.node("n.alpha")?.props[CHANGED_BY_OTHERS]).toBeUndefined();

    // The reference to the extension does not fill its backlinks, referrers, or search.
    expect(
      world.ctx.index.runDatalog(backlinksQuery(ALPHA)).map(([id]) => String(id)),
    ).not.toContain("n.alpha");
    expect(world.ctx.index.referrersOf([ALPHA]).get(ALPHA) ?? []).not.toContain("n.alpha");
    expect(world.ctx.index.search("alpha").map((n) => n.id)).not.toContain("n.alpha");
    expect(world.ctx.index.search(ALPHA).map((n) => n.id)).not.toContain("n.alpha");

    yield* world.call({
      id: "ext.beta.make",
      input: { id: "n.beta", text: "Beta" },
      approved: true,
    });
    expect(creationOf(world.node("n.beta"))).toEqual({ by: BETA, changed: false });

    // A person, the CLI, an agent and a sync write record no creator.
    const callers = [
      ["n.person", "human"],
      ["n.cli", "cli"],
      ["n.agent", "agent"],
    ] as const;
    for (const [id, actor] of callers) {
      expect(
        succeeded(
          yield* world.call({
            id: "node.add",
            input: { id, text: id, parent: null },
            actor,
            approved: true,
          }),
        ),
      ).toBeDefined();
      expect(world.node(id)?.props[CREATED_BY], actor).toBeUndefined();
      expect(world.node(id)?.props[CHANGED_BY_OTHERS], actor).toBeUndefined();
      expect(creationOf(world.node(id))).toBeNull();
    }
    yield* world.write({ upserts: [plainNode("n.sync", "Sync")], deletes: [] });
    expect(world.node("n.sync")?.props[CREATED_BY]).toBeUndefined();
  });

const nestedAndForked: Property = (world) =>
  Effect.gen(function* () {
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.own", text: "Own" },
      approved: true,
    });
    const nested = BetaCallSchema.parse(
      succeeded(
        yield* world.call({
          id: "ext.alpha.callBeta",
          input: {
            id: "n.from-beta",
            text: "From Beta",
            editId: "n.own",
            editText: "Edited by Beta",
          },
          approved: true,
        }),
      ),
    );
    expect(inner(nested.made).status).toBe("succeeded");
    expect(inner(nested.edited).status).toBe("succeeded");
    expect(creationOf(world.node("n.from-beta"))).toEqual({ by: BETA, changed: false });
    expect(creationOf(world.node("n.own"))).toEqual({ by: ALPHA, changed: true });
    expect(world.node("n.own")?.props[CHANGED_BY_OTHERS]).toEqual([{ t: "bool", v: true }]);
    expect(world.node("n.own")?.text).toBe("Edited by Beta");

    // Alpha's own later edit changes neither creator nor mark.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.mine", text: "Mine" },
      approved: true,
    });
    yield* world.call({
      id: "ext.alpha.edit",
      input: { id: "n.mine", text: "Mine again" },
      approved: true,
    });
    expect(creationOf(world.node("n.mine"))).toEqual({ by: ALPHA, changed: false });

    // Structured forks inherit the acting family.
    const ids = ["n.fork-1", "n.fork-2", "n.fork-3", "n.fork-4"];
    expect(
      succeeded(
        yield* world.call({ id: "ext.alpha.fork", input: { ids, text: "Forked" }, approved: true }),
      ),
    ).toEqual({ ok: true });
    for (const id of ids)
      expect(creationOf(world.node(id)), id).toEqual({ by: ALPHA, changed: false });
  });

const batches: Property = (world) =>
  Effect.gen(function* () {
    yield* world.call({
      id: "ext.alpha.makeBatch",
      input: { id: "n.batch", text: "Batched" },
      approved: true,
    });
    expect(world.node("n.batch")?.text).toBe("Batched!");
    expect(creationOf(world.node("n.batch"))).toEqual({ by: ALPHA, changed: false });

    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.batch2", text: "Two" },
      approved: true,
    });
    yield* world.call({
      id: "node.batch",
      input: {
        calls: [{ action: "node.update", input: { id: "n.batch2", text: "Two, edited" } }],
      },
      actor: "human",
    });
    expect(creationOf(world.node("n.batch2"))).toEqual({ by: ALPHA, changed: true });

    yield* world.call({
      id: "ext.beta.make",
      input: { id: "n.beta-batch", text: "B" },
      approved: true,
    });
    yield* world.call({
      id: "ext.alpha.batchEdit",
      input: { id: "n.beta-batch", text: "Edited by alpha" },
      approved: true,
    });
    expect(creationOf(world.node("n.beta-batch"))).toEqual({ by: BETA, changed: true });
  });

const changes: Property = (world) =>
  Effect.gen(function* () {
    const fresh = (id: string, text = id) =>
      world.call({ id: "ext.alpha.make", input: { id, text }, approved: true });
    const personUpdate = (id: string, input: Record<string, unknown>) =>
      world.call({ id: "node.update", input: { id, ...input }, actor: "human" });

    yield* fresh("n.text");
    yield* personUpdate("n.text", { text: "Changed" });
    expect(creationOf(world.node("n.text"))).toEqual({ by: ALPHA, changed: true });

    yield* fresh("n.tag");
    yield* personUpdate("n.tag", {
      setProps: [{ field: SYSTEM_IDS.typeField, value: { t: "ref", v: SYSTEM_IDS.tag } }],
    });
    expect(creationOf(world.node("n.tag"))).toEqual({ by: ALPHA, changed: true });

    yield* fresh("n.field");
    yield* personUpdate("n.field", {
      setProps: [{ field: SYSTEM_IDS.descriptionField, value: { t: "str", v: "A note" } }],
    });
    expect(creationOf(world.node("n.field"))).toEqual({ by: ALPHA, changed: true });

    yield* fresh("n.parent");
    yield* world.call({
      id: "node.add",
      input: { id: "n.child", text: "Person child", parent: "n.parent" },
      actor: "human",
    });
    expect(creationOf(world.node("n.parent"))).toEqual({ by: ALPHA, changed: true });
    expect(world.node("n.child")?.props[CREATED_BY]).toBeUndefined();

    // The creator's own writes on its node do not mark it.
    yield* fresh("n.self");
    yield* world.call({
      id: "ext.alpha.edit",
      input: { id: "n.self", text: "Own edit" },
      approved: true,
    });
    yield* world.call({
      id: "ext.alpha.editField",
      input: { id: "n.self", field: SYSTEM_IDS.descriptionField, value: "Own field" },
      approved: true,
    });
    yield* world.call({
      id: "ext.alpha.addChild",
      input: { parent: "n.self", childId: "n.self-child", text: "Own child" },
      approved: true,
    });
    expect(creationOf(world.node("n.self"))).toEqual({ by: ALPHA, changed: false });
    expect(creationOf(world.node("n.self-child"))).toEqual({ by: ALPHA, changed: false });

    // Another extension's edit marks it too.
    yield* fresh("n.beta-edit");
    yield* world.call({
      id: "ext.beta.edit",
      input: { id: "n.beta-edit", text: "Beta edited" },
      approved: true,
    });
    expect(creationOf(world.node("n.beta-edit"))).toEqual({ by: ALPHA, changed: true });

    // The commit's record is not a value another extension's field lock
    // refuses: creating a node of a values-locked tag is ordinary work.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.locked-tag", text: "Tagged", tags: ["sys.tag.gamma.t"] },
      approved: true,
    });
    expect(creationOf(world.node("n.locked-tag"))).toEqual({ by: ALPHA, changed: false });
  });

const handWritesIgnored: Property = (world) =>
  Effect.gen(function* () {
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.guard", text: "Guard" },
      approved: true,
    });
    for (const force of [false, true]) {
      const receipt = yield* world.call({
        id: "node.update",
        input: {
          id: "n.guard",
          setProps: [
            { field: CREATED_BY, value: { t: "ref", v: BETA } },
            { field: CHANGED_BY_OTHERS, value: { t: "bool", v: true } },
          ],
          force,
        },
        actor: "human",
      });
      expect(receipt.status).toBe("succeeded");
    }
    // Caller-supplied values are ignored; no real content changed, so it stays untouched alpha.
    expect(creationOf(world.node("n.guard"))).toEqual({ by: ALPHA, changed: false });
    expect(world.node("n.guard")?.props[CREATED_BY]).toEqual([{ t: "ref", v: ALPHA }]);
    expect(world.node("n.guard")?.props[CHANGED_BY_OTHERS]).toBeUndefined();

    // A person creating a node with hand-written creation fields succeeds without storing them.
    const forgedCreate = yield* world.call({
      id: "node.add",
      input: {
        id: "n.forged",
        text: "Forged",
        parent: null,
        props: [
          { field: CREATED_BY, value: { t: "ref", v: ALPHA } },
          { field: CHANGED_BY_OTHERS, value: { t: "bool", v: false } },
        ],
      },
      actor: "human",
    });
    expect(forgedCreate.status).toBe("succeeded");
    expect(world.node("n.forged")?.props[CREATED_BY]).toBeUndefined();
    expect(world.node("n.forged")?.props[CHANGED_BY_OTHERS]).toBeUndefined();
    expect(creationOf(world.node("n.forged"))).toBeNull();

    // Even the creating extension cannot rewrite its creator, set changed on an
    // existing untouched node, or clear a changed mark.
    const markOnExisting = inner(
      yield* world.call({
        id: "ext.alpha.forge",
        input: { id: "n.guard", field: CHANGED_BY_OTHERS, value: { t: "bool", v: true } },
        approved: true,
      }),
    );
    expect(markOnExisting.status).toBe("succeeded");
    expect(creationOf(world.node("n.guard"))).toEqual({ by: ALPHA, changed: false });

    yield* world.call({
      id: "node.update",
      input: { id: "n.guard", text: "Person edited" },
      actor: "human",
    });
    expect(creationOf(world.node("n.guard"))).toEqual({ by: ALPHA, changed: true });

    const byExtension = inner(
      yield* world.call({
        id: "ext.alpha.forge",
        input: { id: "n.guard", field: CREATED_BY, value: { t: "ref", v: BETA } },
        approved: true,
      }),
    );
    expect(byExtension.status).toBe("succeeded");
    expect(creationOf(world.node("n.guard"))).toEqual({ by: ALPHA, changed: true });

    const current = present(world.node("n.guard"), "the guarded node");
    for (const systemWrites of ["forced", "system"] as const) {
      yield* world.write(
        {
          upserts: [
            {
              ...current,
              props: {
                ...current.props,
                [CREATED_BY]: [{ t: "ref", v: RIVAL }],
                [CHANGED_BY_OTHERS]: [{ t: "bool", v: false }],
              },
            },
          ],
          deletes: [],
        },
        { systemWrites },
      );
      expect(creationOf(world.node("n.guard"))).toEqual({ by: ALPHA, changed: true });
    }
  });

const copiesAndExport: Property = (world) =>
  Effect.gen(function* () {
    yield* world.call({
      id: "ext.beta.make",
      input: { id: "n.source", text: "Source" },
      approved: true,
    });
    const props = [{ field: SYSTEM_IDS.descriptionField, value: { t: "str", v: "Copied" } }];

    // A duplicate is a new node made by whoever copies.
    yield* world.call({
      id: "node.add",
      input: { id: "n.copy-person", text: "Source", parent: null, props },
      actor: "human",
    });
    expect(world.node("n.copy-person")?.props[CREATED_BY]).toBeUndefined();
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.copy-alpha", text: "Source", props },
      approved: true,
    });
    expect(creationOf(world.node("n.copy-alpha"))).toEqual({ by: ALPHA, changed: false });

    yield* world.call({
      id: "ext.alpha.make",
      input: {
        id: "n.unmarked",
        text: "Original",
        props: [{ field: CHANGED_BY_OTHERS, value: { t: "bool", v: false } }],
      },
      approved: true,
    });
    expect(world.record("n.unmarked")).toEqual({ by: ALPHA, changed: false });

    // When an extension copies its own person-edited note to a new id and sends
    // changedByOthers: true, that mark is kept (forged creator stays ignored);
    // a person sending the same gets no record.
    yield* world.call({
      id: "ext.alpha.make",
      input: {
        id: "n.copied-edited",
        text: "Copied edited note",
        props: [
          { field: CREATED_BY, value: { t: "ref", v: BETA } },
          { field: CHANGED_BY_OTHERS, value: { t: "bool", v: true } },
        ],
      },
      approved: true,
    });
    expect(creationOf(world.node("n.copied-edited"))).toEqual({ by: ALPHA, changed: true });
    yield* world.call({
      id: "node.add",
      input: {
        id: "n.person-marked",
        text: "Person marked",
        parent: null,
        props: [{ field: CHANGED_BY_OTHERS, value: { t: "bool", v: true } }],
      },
      actor: "human",
    });
    expect(creationOf(world.node("n.person-marked"))).toBeNull();
    expect(world.node("n.person-marked")?.props[CHANGED_BY_OTHERS]).toBeUndefined();

    // Export with ids, then node.addTree, leaves out the creation record and succeeds.
    for (const format of ["tana", "md"] as const) {
      const exported = ExportSchema.parse(
        succeeded(
          yield* world.call({
            id: "node.export",
            input: { ids: ["n.copy-alpha"], format, refs: "id" },
            actor: "human",
          }),
        ),
      );
      expect(exported.text, format).not.toContain(CREATED_BY);
      expect(exported.text, format).not.toContain(CHANGED_BY_OTHERS);
      expect(exported.text, format).not.toContain(ALPHA);
      const pasted = yield* world.call({
        id: "node.addTree",
        input: { outline: exported.text, parent: null },
        actor: "human",
      });
      for (const id of IdsSchema.parse(succeeded(pasted)).ids) {
        expect(creationOf(world.node(id)), `${format}:${id}`).toBeNull();
      }
    }

    // Importing creates nodes for the importer.
    const imported = inner(
      yield* world.call({
        id: "ext.alpha.importOutline",
        input: { outline: "- Imported by alpha" },
        approved: true,
      }),
    );
    expect(imported.status).toBe("succeeded");
    const alphaIds = IdsSchema.parse(imported.status === "succeeded" ? imported.output : null).ids;
    for (const id of alphaIds)
      expect(creationOf(world.node(id))).toEqual({ by: ALPHA, changed: false });
    const personTree = yield* world.call({
      id: "node.addTree",
      input: { outline: "- Imported by person", parent: null },
      actor: "human",
    });
    const personIds = IdsSchema.parse(succeeded(personTree)).ids;
    for (const id of personIds) expect(world.node(id)?.props[CREATED_BY]).toBeUndefined();
  });

const merges: Property = (world) =>
  Effect.gen(function* () {
    // A merge by someone else marks target changed.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.target", text: "Target" },
      approved: true,
    });
    yield* world.call({
      id: "ext.beta.make",
      input: { id: "n.merged", text: "Merged" },
      approved: true,
    });
    yield* world.call({
      id: "node.merge",
      input: { id: "n.merged", into: "n.target" },
      actor: "human",
    });
    expect(world.node("n.merged")).toBeUndefined();
    expect(creationOf(world.node("n.target"))).toEqual({ by: ALPHA, changed: true });

    // Even when alpha merges a person's node (or beta's node) into its own,
    // the result holds someone else's notes, so the careful answer is changed: true.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.own-target", text: "Own" },
      approved: true,
    });
    yield* world.call({
      id: "node.add",
      input: { id: "n.person-notes", text: "Person notes", parent: null },
      actor: "human",
    });
    yield* world.call({
      id: "ext.alpha.merge",
      input: { id: "n.person-notes", into: "n.own-target" },
      approved: true,
    });
    expect(creationOf(world.node("n.own-target"))).toEqual({ by: ALPHA, changed: true });

    // Alpha merging beta's node into its own marks the target changed.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.alpha-beta-target", text: "Alpha target" },
      approved: true,
    });
    yield* world.call({
      id: "ext.beta.make",
      input: { id: "n.beta-source", text: "Beta source" },
      approved: true,
    });
    yield* world.call({
      id: "ext.alpha.merge",
      input: { id: "n.beta-source", into: "n.alpha-beta-target" },
      approved: true,
    });
    expect(creationOf(world.node("n.alpha-beta-target"))).toEqual({ by: ALPHA, changed: true });

    // Alpha merging its own node that a person edited into another of its own marks the target changed.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.alpha-edited-target", text: "Alpha clean" },
      approved: true,
    });
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.alpha-edited-source", text: "Alpha before edit" },
      approved: true,
    });
    yield* world.call({
      id: "node.update",
      input: { id: "n.alpha-edited-source", text: "Person edited alpha" },
      actor: "human",
    });
    expect(creationOf(world.node("n.alpha-edited-source"))).toEqual({ by: ALPHA, changed: true });
    yield* world.call({
      id: "ext.alpha.merge",
      input: { id: "n.alpha-edited-source", into: "n.alpha-edited-target" },
      approved: true,
    });
    expect(creationOf(world.node("n.alpha-edited-target"))).toEqual({ by: ALPHA, changed: true });

    // Alpha merging its own untouched node into its own keeps changed: false.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.same-target", text: "Same A" },
      approved: true,
    });
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.same-source", text: "Same B" },
      approved: true,
    });
    yield* world.call({
      id: "ext.alpha.merge",
      input: { id: "n.same-source", into: "n.same-target" },
      approved: true,
    });
    expect(creationOf(world.node("n.same-target"))).toEqual({ by: ALPHA, changed: false });
  });

const trashAndPutBack: Property = (world) =>
  Effect.gen(function* () {
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.trash", text: "Trashed" },
      approved: true,
    });
    yield* world.call({
      id: "node.update",
      input: { id: "n.trash", parent: trash },
      actor: "human",
    });
    expect(creationOf(world.node("n.trash"))).toEqual({ by: ALPHA, changed: false });
    expect(
      succeeded(
        yield* world.call({ id: "node.restore", input: { id: "n.trash" }, actor: "human" }),
      ),
    ).toBeDefined();
    expect(creationOf(world.node("n.trash"))).toEqual({ by: ALPHA, changed: false });

    // An extension's child going to Trash and back leaves its parent untouched.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.trash-parent", text: "Parent" },
      approved: true,
    });
    yield* world.call({
      id: "ext.alpha.addChild",
      input: { parent: "n.trash-parent", childId: "n.trash-child", text: "Child" },
      approved: true,
    });
    yield* world.call({
      id: "node.update",
      input: { id: "n.trash-child", parent: trash },
      actor: "human",
    });
    expect(creationOf(world.node("n.trash-parent"))).toEqual({ by: ALPHA, changed: false });
    expect(
      succeeded(
        yield* world.call({ id: "node.restore", input: { id: "n.trash-child" }, actor: "human" }),
      ),
    ).toBeDefined();
    expect(creationOf(world.node("n.trash-parent"))).toEqual({ by: ALPHA, changed: false });
    expect(creationOf(world.node("n.trash-child"))).toEqual({ by: ALPHA, changed: false });

    // PutBack comes from the caller, so it proves nothing: keep by, always write changed: true.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.undo", text: "Undo" },
      approved: true,
    });
    const stored = present(world.node("n.undo"), "stored node");
    yield* world.call({ id: "node.delete", input: { id: "n.undo" }, actor: "human" });
    expect(world.node("n.undo")).toBeUndefined();
    yield* world.call({
      id: "node.putBack",
      input: { nodes: [stored], parent: null },
      actor: "human",
    });
    expect(creationOf(world.node("n.undo"))).toEqual({ by: ALPHA, changed: true });

    // A person putting back a new id with a hand-made clean record gets changed: true.
    const handmade: KbNode = {
      ...plainNode("n.handmade", "Person's words"),
      props: { [CREATED_BY]: [{ t: "ref", v: ALPHA }] },
    };
    yield* world.call({
      id: "node.putBack",
      input: { nodes: [handmade], parent: null },
      actor: "human",
    });
    expect(creationOf(world.node("n.handmade"))).toEqual({ by: ALPHA, changed: true });

    // One batch by a person that deletes a changed node, puts it back with a
    // clean record, and edits its text cannot clean the mark.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.launder", text: "Original" },
      approved: true,
    });
    const cleanSnapshot = present(world.node("n.launder"), "clean snapshot");
    yield* world.call({
      id: "node.update",
      input: { id: "n.launder", text: "Person edited" },
      actor: "human",
    });
    expect(creationOf(world.node("n.launder"))).toEqual({ by: ALPHA, changed: true });
    yield* world.call({
      id: "node.batch",
      input: {
        calls: [
          { action: "node.delete", input: { id: "n.launder" } },
          { action: "node.putBack", input: { nodes: [cleanSnapshot], parent: null } },
          { action: "node.update", input: { id: "n.launder", text: "Person's own words" } },
        ],
      },
      actor: "human",
    });
    expect(world.node("n.launder")?.text).toBe("Person's own words");
    expect(creationOf(world.node("n.launder"))).toEqual({ by: ALPHA, changed: true });
  });

const applyAndVerify = (world: World, migration: string) =>
  Effect.gen(function* () {
    succeeded(yield* world.call({ id: "store.backup", input: {} }));
    succeeded(
      yield* world.call({
        id: "migration.preview",
        input: { migration },
        actor: "human",
        approved: true,
      }),
    );
    succeeded(
      yield* world.call({
        id: "migration.apply",
        input: { migration },
        actor: "human",
        approved: true,
      }),
    );
    return VerifySchema.parse(
      succeeded(
        yield* world.call({
          id: "migration.verify",
          input: { migration },
          actor: "human",
        }),
      ),
    );
  });

const movedWords: Property = (world) =>
  Effect.gen(function* () {
    // Moving words between two surviving notes marks dst when src was edited by a person,
    // and keeps dst untouched when both are alpha's own untouched notes.
    for (const kind of ["stayEdited", "stayClean"] as const) {
      const src = "n.src-" + kind;
      const dst = "n.dst-" + kind;
      succeeded(
        yield* world.call({
          id: "ext.alpha.make",
          input: { id: src, text: "Alpha words" },
          approved: true,
        }),
      );
      succeeded(
        yield* world.call({
          id: "ext.alpha.make",
          input: { id: dst, text: "Target" },
          approved: true,
        }),
      );
      if (kind === "stayEdited")
        succeeded(
          yield* world.call({
            id: "node.update",
            input: { id: src, text: "Person words" },
            actor: "human",
          }),
        );
      expect(yield* applyAndVerify(world, "alpha." + kind)).toEqual({
        state: "verified",
        problems: [],
      });
      expect(world.record(dst)).toEqual({ by: ALPHA, changed: kind === "stayEdited" });
    }
  });

const migrations: Property = (world) =>
  Effect.gen(function* () {
    for (const kind of ["clean", "edited", "unknown"]) {
      const parent = "n.parent-" + kind;
      const id = "n.child-" + kind;
      succeeded(
        yield* world.call({
          id: "ext.alpha.make",
          input: { id: parent, text: "Expense" },
          approved: true,
        }),
      );
      succeeded(
        yield* world.call({
          id: kind === "unknown" ? "node.add" : "ext.alpha.make",
          input: { id, parent: kind === "unknown" ? null : parent, text: "detail" },
          actor: "human",
          approved: true,
        }),
      );
      if (kind === "edited")
        succeeded(
          yield* world.call({
            id: "node.update",
            input: { id, text: "Person words" },
            actor: "human",
          }),
        );
      expect(world.record(parent)).toEqual({ by: ALPHA, changed: false });
      expect(yield* applyAndVerify(world, "alpha." + kind)).toEqual({
        state: "verified",
        problems: [],
      });
      expect(world.record(parent)).toEqual({ by: ALPHA, changed: kind !== "clean" });
    }
    // 1. Copying another extension's node creates a node for the migrating family, changed: true.
    yield* world.call({
      id: "ext.beta.make",
      input: { id: "n.mig-src", text: "From Beta" },
      approved: true,
    });
    expect(yield* applyAndVerify(world, "alpha.copy")).toEqual({ state: "verified", problems: [] });
    expect(creationOf(world.node("n.mig-copy"))).toEqual({ by: ALPHA, changed: true });

    // 2. Giving alpha's own node a new id after a person edited it: changed: true.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.mig-own", text: "Alpha original" },
      approved: true,
    });
    yield* world.call({
      id: "node.update",
      input: { id: "n.mig-own", text: "Person edited" },
      actor: "human",
    });
    expect(yield* applyAndVerify(world, "alpha.rekeyOwn")).toEqual({
      state: "verified",
      problems: [],
    });
    expect(creationOf(world.node("n.mig-own-v2"))).toEqual({ by: ALPHA, changed: true });

    // 3. Giving a person's note a new id: changed: true.
    yield* world.call({
      id: "node.add",
      input: { id: "n.mig-person", text: "Person note", parent: null },
      actor: "human",
    });
    expect(yield* applyAndVerify(world, "alpha.rekeyPerson")).toEqual({
      state: "verified",
      problems: [],
    });
    expect(creationOf(world.node("n.mig-person-v2"))).toEqual({ by: ALPHA, changed: true });

    // 4. Moving a field a person filled in to a new child node: child is changed: true.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.mig-parent", text: "Parent" },
      approved: true,
    });
    yield* world.call({
      id: "node.update",
      input: {
        id: "n.mig-parent",
        setProps: [{ field: SYSTEM_IDS.descriptionField, value: { t: "str", v: "Person words" } }],
      },
      actor: "human",
    });
    expect(yield* applyAndVerify(world, "alpha.extractField")).toEqual({
      state: "verified",
      problems: [],
    });
    expect(creationOf(world.node("n.mig-child"))).toEqual({ by: ALPHA, changed: true });

    // 5. Editing alpha's own untouched node in place keeps changed: false.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.mig-edit-own", text: "Before migration" },
      approved: true,
    });
    expect(yield* applyAndVerify(world, "alpha.editOwn")).toEqual({
      state: "verified",
      problems: [],
    });
    expect(creationOf(world.node("n.mig-edit-own"))).toEqual({ by: ALPHA, changed: false });

    // 6. Creating a node with its own order and rewriting alpha's own nodes in full
    // without the creation record still verifies cleanly.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.mig-full", text: "Before full rewrite" },
      approved: true,
    });
    expect(yield* applyAndVerify(world, "alpha.rankedFull")).toEqual({
      state: "verified",
      problems: [],
    });
    expect(creationOf(world.node("n.mig-ranked"))).toEqual({ by: ALPHA, changed: true });
    expect(creationOf(world.node("n.mig-full"))).toEqual({ by: ALPHA, changed: false });
  });

const upkeepRestoreAndReactions: Property = (world) =>
  Effect.gen(function* () {
    // store.restore keeps the backup's record as the backup held it.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.backed", text: "Before backup" },
      approved: true,
    });
    const { backup } = storeBackupDef.outputSchema.parse(
      succeeded(yield* world.call({ id: "store.backup", input: {} })),
    );
    yield* world.call({
      id: "node.update",
      input: { id: "n.backed", text: "Edited after backup" },
      actor: "human",
    });
    expect(creationOf(world.node("n.backed"))).toEqual({ by: ALPHA, changed: true });
    succeeded(
      yield* world.call({
        id: "store.restore",
        input: { backup: backup.id },
        actor: "human",
        approved: true,
      }),
    );
    expect(world.node("n.backed")?.text).toBe("Before backup");
    expect(creationOf(world.node("n.backed"))).toEqual({ by: ALPHA, changed: false });

    // Reactions run with no holder: a reaction calling core actions gets no
    // record on nodes it adds and marks even its own family's edited nodes.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.react-target", text: "Target" },
      approved: true,
    });
    yield* world.call({
      id: "node.add",
      input: { id: "n.trigger", text: "react-alpha:n.react-target", parent: null },
      actor: "human",
    });
    expect(creationOf(world.node("n.reaction-made"))).toBeNull();
    expect(world.node("n.react-target")?.text).toBe("Reaction edited");
    expect(creationOf(world.node("n.react-target"))).toEqual({ by: ALPHA, changed: true });

    // Host upkeep (seed.reconcile retiring an extension's own field) leaves
    // that extension's nodes untouched.
    yield* world.call({
      id: "ext.alpha.make",
      input: {
        id: "n.retire",
        text: "Has old field",
        props: [{ field: "sys.f.alpha.old", value: { t: "str", v: "kept" } }],
      },
      approved: true,
    });
    expect(creationOf(world.node("n.retire"))).toEqual({ by: ALPHA, changed: false });
    yield* writeTrustedExtensionEffect(world.root, "alpha.ts", alphaExt(true)).pipe(
      Effect.mapError((cause) => new Error(String(cause))),
      Effect.orDie,
    );
    resetRegistryCache();
    yield* Effect.scoped(
      Effect.gen(function* () {
        const reopened = yield* Effect.acquireRelease(
          openKbEffect(world.root).pipe(Effect.provide(bunFileSystemLayer)),
          (session) => session.store.closeEffect,
        );
        expect(reopened.index.getNode("n.retire")?.props["sys.f.alpha.new"]).toEqual([
          { t: "str", v: "kept" },
        ]);
        expect(creationOf(reopened.index.getNode("n.retire"))).toEqual({
          by: ALPHA,
          changed: false,
        });
      }),
    );
  });

const retried: Property = (world) =>
  Effect.gen(function* () {
    // Another process writes between a putBack's plan and its commit: the
    // action is planned again and keeps the creator, marked changed: true.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.race", text: "Race" },
      approved: true,
    });
    const racedNode = present(world.node("n.race"), "the node to put back");
    yield* world.call({ id: "node.delete", input: { id: "n.race" }, actor: "human" });
    const raced = yield* raceAction(
      world.ctx,
      {
        id: "node.putBack",
        input: { nodes: [racedNode], parent: null },
      },
      world.otherCall({
        id: "node.add",
        input: { id: "n.other", text: "Other", parent: null },
        actor: "human",
      }),
    );
    expect(raced.attempts).toBe(2);
    expect(raced.receipt.status).toBe("succeeded");
    expect(creationOf(world.node("n.race"))).toEqual({ by: ALPHA, changed: true });
    expect(world.node("n.other")?.props[CREATED_BY]).toBeUndefined();

    // A person's edit tried again after another process's extension edit
    // marks the node from the state it lands on.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.retry", text: "Start" },
      approved: true,
    });
    const edited = yield* raceAction(
      world.ctx,
      {
        id: "node.update",
        input: { id: "n.retry", text: "Person edit" },
      },
      world.otherCall({
        id: "ext.alpha.edit",
        input: { id: "n.retry", text: "Alpha edit" },
        approved: true,
      }),
    );
    expect(edited.attempts).toBe(2);
    expect(edited.receipt.status).toBe("succeeded");
    expect(world.node("n.retry")?.text).toBe("Person edit");
    expect(creationOf(world.node("n.retry"))).toEqual({ by: ALPHA, changed: true });

    // A person's edit tried again after another person marked the node
    // keeps the mark.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.keep", text: "Keep" },
      approved: true,
    });
    const kept = yield* raceAction(
      world.ctx,
      {
        id: "node.update",
        input: { id: "n.keep", text: "Second person edit" },
      },
      world.otherCall({
        id: "node.update",
        input: { id: "n.keep", text: "Person mark" },
        actor: "human",
      }),
    );
    expect(kept.attempts).toBe(2);
    expect(kept.receipt.status).toBe("succeeded");
    expect(creationOf(world.node("n.keep"))).toEqual({ by: ALPHA, changed: true });
  });

const PROPERTIES: readonly (readonly [string, Property])[] = [
  ["each caller creates a node, and only an extension gets a record", eachCaller],
  ["one extension calling another, and forked work, write as the acting family", nestedAndForked],
  ["a batch that creates and edits keeps its commit's record", batches],
  [
    "text, tags, fields and an added child mark the record; the creator's own edits do not",
    changes,
  ],
  ["caller writes to the record are ignored, not refused", handWritesIgnored],
  ["copies, exports and imports give a node the right record", copiesAndExport],
  ["merges mark the target changed whenever another party's node enters it", merges],
  ["Trash leaves node and parent untouched; putBack keeps by with changed true", trashAndPutBack],
  ["migrations mark created nodes changed, keep edited own nodes, and verify cleanly", migrations],
  [
    "a migration that moves words between two kept nodes marks both only when someone else wrote",
    movedWords,
  ],
  [
    "store.restore, reactions and host upkeep each keep the record right",
    upkeepRestoreAndReactions,
  ],
  ["a commit tried again after another process wrote keeps the record right", retried],
];

const holding = (makeStore: StoreFactory, property: Property): Promise<void> => {
  const run = opened(makeStore);
  return Effect.runPromise(Effect.scoped(Effect.flatMap(run, (world) => property(world))));
};

/** The creation record over the adapter `makeStore` opens. */
export function creationRecordContract(name: string, makeStore: StoreFactory): void {
  describe(`${name}: creation record`, () => {
    for (const [title, property] of PROPERTIES) test(title, () => holding(makeStore, property));
  });
}
