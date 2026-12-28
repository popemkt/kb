/**
 * Who created a node, and whether someone else has changed it since, over
 * every store backend (DESIGN.md → Data model → write protection): what the
 * commit writes on creation, what marks a change by another, who is refused
 * writing the record, and what the cases around copies, merges, undo/redo,
 * Trash and a retried commit do.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { z } from "zod";
import {
  ActionReceiptSchema,
  onWire,
  type ActionInvocation,
  type ActionReceipt,
  type KbContext,
} from "@kb/contracts";
import {
  SYSTEM_IDS,
  canonicalJson,
  creationOf,
  extensionNodeId,
  present,
  type DomainError,
  type KbNode,
  type StoreTx,
} from "@kb/model";
import { persistEffect } from "@kb/operations";
import {
  IN_PROCESS_WIRE,
  bunFileSystemLayer,
  invokeReceiptEffect,
  kbRuntimeLayer,
  openKbEffect,
  resetRegistryCache,
} from "@kb/runtime";
import { writeTrustedExtensionEffect } from "./extension-files.ts";
import { raceAction } from "./writers-contract.ts";
import { CONTRACT_AT as AT, plainNode, scratchRoot, type StoreFactory } from "./store-session.ts";

const { creationField, trash } = SYSTEM_IDS;
const IdsSchema = z.object({ ids: z.array(z.string()) });
const BetaCallSchema = z.object({
  made: ActionReceiptSchema,
  edited: ActionReceiptSchema,
});

const ALPHA_EXT = `
import { ActionPoint, Effect, defineExtension, definePlugin, extensionNamespace, invokeAction, provideAction } from "kb-ext-sdk";
export const declaration = defineExtension({ name: "alpha", label: "Alpha" });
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
  apply: (ctx) => Effect.forEach([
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
      setProps: [{ field: input.field, value: { t: "str", v: input.value } }],
      force: true,
    })),
  ], (entry) => ctx.contribute(ActionPoint, entry), { discard: true }),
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
  locks: { all: { keeps: ["values"], tags: ["sys.tag.gamma.t"] } },
});
export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: () => Effect.void,
});
`;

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

const opened = Effect.fn("creationContract.opened")(function* (makeStore: StoreFactory) {
  const root = yield* scratchRoot;
  const store = makeStore(root);
  yield* store
    .commitEffect({ upserts: [], deletes: [] }, { at: AT })
    .pipe(Effect.ensuring(store.closeEffect));
  yield* writeTrustedExtensionEffect(root, "alpha.ts", ALPHA_EXT).pipe(
    Effect.mapError((cause) => new Error(String(cause))),
    Effect.orDie,
  );
  yield* writeTrustedExtensionEffect(root, "beta.ts", BETA_EXT).pipe(
    Effect.mapError((cause) => new Error(String(cause))),
    Effect.orDie,
  );
  yield* writeTrustedExtensionEffect(root, "gamma.ts", GAMMA_EXT).pipe(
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
  const call = (request: CallRequest) =>
    invokeReceiptEffect(ctx, onWire(IN_PROCESS_WIRE, request)).pipe(
      Effect.provide(kbRuntimeLayer(ctx)),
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
  expect(receipt.status).toBe("succeeded");
  return receipt.status === "succeeded" ? receipt.output : null;
};

const failedCode = (receipt: ActionReceipt): { code: string; details?: unknown } => {
  expect(receipt.status).toBe("failed");
  return receipt.status === "failed" ? receipt : { code: "succeeded" };
};

const entry = (by: string, changed: boolean) => canonicalJson({ by, changed });

type Property = (world: World) => Effect.Effect<void, DomainError>;

const eachCaller: Property = (world) =>
  Effect.gen(function* () {
    // Seeded nodes already carry their declaration's owner; they get no record.
    for (const id of [trash, SYSTEM_IDS.tag, SYSTEM_IDS.typeField, extensionNodeId("alpha")]) {
      expect(creationOf(world.node(id))).toBeNull();
    }
    expect(
      succeeded(
        yield* world.call({
          id: "ext.alpha.make",
          input: { id: "n.alpha", text: "Alpha" },
          approved: true,
        }),
      ),
    ).toBeDefined();
    expect(creationOf(world.node("n.alpha"))).toEqual({ by: "alpha", changed: false });
    expect(world.node("n.alpha")?.props[creationField]).toEqual([
      { t: "str", v: entry("alpha", false) },
    ]);
    yield* world.call({
      id: "ext.beta.make",
      input: { id: "n.beta", text: "Beta" },
      approved: true,
    });
    expect(creationOf(world.node("n.beta"))).toEqual({ by: "beta", changed: false });

    // A person, the CLI, an agent and a script/sync write record no family.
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
      expect(world.node(id)?.props[creationField], actor).toBeUndefined();
      expect(creationOf(world.node(id))).toBeNull();
    }
    yield* world.write({ upserts: [plainNode("n.sync", "Sync")], deletes: [] });
    expect(world.node("n.sync")?.props[creationField]).toBeUndefined();
  });

const nestedAndForked: Property = (world) =>
  Effect.gen(function* () {
    // Alpha creates one node, then calls Beta's actions: Beta made the new
    // node, and Beta's edit marks Alpha's node as changed by another.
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
    expect(creationOf(world.node("n.from-beta"))).toEqual({ by: "beta", changed: false });
    expect(creationOf(world.node("n.own"))).toEqual({ by: "alpha", changed: true });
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
    expect(creationOf(world.node("n.mine"))).toEqual({ by: "alpha", changed: false });

    // Structured forks inherit the acting family.
    const ids = ["n.fork-1", "n.fork-2", "n.fork-3", "n.fork-4"];
    expect(
      succeeded(
        yield* world.call({ id: "ext.alpha.fork", input: { ids, text: "Forked" }, approved: true }),
      ),
    ).toEqual({ ok: true });
    for (const id of ids)
      expect(creationOf(world.node(id)), id).toEqual({ by: "alpha", changed: false });
  });

const batches: Property = (world) =>
  Effect.gen(function* () {
    yield* world.call({
      id: "ext.alpha.makeBatch",
      input: { id: "n.batch", text: "Batched" },
      approved: true,
    });
    expect(world.node("n.batch")?.text).toBe("Batched!");
    expect(creationOf(world.node("n.batch"))).toEqual({ by: "alpha", changed: false });

    // A batch by another caller marks the node once.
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
    expect(creationOf(world.node("n.batch2"))).toEqual({ by: "alpha", changed: true });

    // A batch of an extension calling core writes as that extension.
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
    expect(creationOf(world.node("n.beta-batch"))).toEqual({ by: "beta", changed: true });
  });

const changes: Property = (world) =>
  Effect.gen(function* () {
    const fresh = (id: string, text = id) =>
      world.call({ id: "ext.alpha.make", input: { id, text }, approved: true });
    const personUpdate = (id: string, input: Record<string, unknown>) =>
      world.call({ id: "node.update", input: { id, ...input }, actor: "human" });

    yield* fresh("n.text");
    yield* personUpdate("n.text", { text: "Changed" });
    expect(creationOf(world.node("n.text"))).toEqual({ by: "alpha", changed: true });

    yield* fresh("n.tag");
    yield* personUpdate("n.tag", {
      setProps: [{ field: SYSTEM_IDS.typeField, value: { t: "ref", v: SYSTEM_IDS.tag } }],
    });
    expect(creationOf(world.node("n.tag"))).toEqual({ by: "alpha", changed: true });

    yield* fresh("n.field");
    yield* personUpdate("n.field", {
      setProps: [{ field: SYSTEM_IDS.descriptionField, value: { t: "str", v: "A note" } }],
    });
    expect(creationOf(world.node("n.field"))).toEqual({ by: "alpha", changed: true });

    yield* fresh("n.parent");
    yield* world.call({
      id: "node.add",
      input: { id: "n.child", text: "Person child", parent: "n.parent" },
      actor: "human",
    });
    expect(creationOf(world.node("n.parent"))).toEqual({ by: "alpha", changed: true });
    expect(world.node("n.child")?.props[creationField]).toBeUndefined();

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
    expect(creationOf(world.node("n.self"))).toEqual({ by: "alpha", changed: false });
    expect(creationOf(world.node("n.self-child"))).toEqual({ by: "alpha", changed: false });

    // Another extension's edit marks it too.
    yield* fresh("n.beta-edit");
    yield* world.call({
      id: "ext.beta.edit",
      input: { id: "n.beta-edit", text: "Beta edited" },
      approved: true,
    });
    expect(creationOf(world.node("n.beta-edit"))).toEqual({ by: "alpha", changed: true });

    // The commit's record is not a value another extension's field lock
    // refuses: creating a node of a values-locked tag is ordinary work.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.locked-tag", text: "Tagged", tags: ["sys.tag.gamma.t"] },
      approved: true,
    });
    expect(creationOf(world.node("n.locked-tag"))).toEqual({ by: "alpha", changed: false });
  });

const handWrites: Property = (world) =>
  Effect.gen(function* () {
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.guard", text: "Guard" },
      approved: true,
    });
    const forged = entry("rival", true);
    for (const force of [false, true]) {
      const receipt = yield* world.call({
        id: "node.update",
        input: {
          id: "n.guard",
          setProps: [{ field: creationField, value: { t: "str", v: forged } }],
          force,
        },
        actor: "human",
      });
      expect(failedCode(receipt)).toMatchObject({
        code: "forbidden",
        details: { rule: "host_only", id: "n.guard", field: creationField },
      });
    }
    expect(creationOf(world.node("n.guard"))).toEqual({ by: "alpha", changed: false });

    const forgedCreate = yield* world.call({
      id: "node.add",
      input: {
        id: "n.forged",
        text: "Forged",
        parent: null,
        props: [{ field: creationField, value: { t: "str", v: forged } }],
      },
      actor: "human",
    });
    expect(failedCode(forgedCreate)).toMatchObject({
      code: "forbidden",
      details: { rule: "host_only", id: "n.forged", field: creationField },
    });
    expect(world.node("n.forged")).toBeUndefined();

    const byExtension = inner(
      yield* world.call({
        id: "ext.alpha.forge",
        input: { id: "n.guard", field: creationField, value: forged },
        approved: true,
      }),
    );
    expect(failedCode(byExtension)).toMatchObject({
      code: "forbidden",
      details: { rule: "host_only", id: "n.guard", field: creationField },
    });

    const current = present(world.node("n.guard"), "the guarded node");
    for (const systemWrites of ["forced", "system"] as const) {
      const refused = yield* world
        .write(
          {
            upserts: [
              {
                ...current,
                props: {
                  ...current.props,
                  [creationField]: [{ t: "str", v: forged }],
                },
              },
            ],
            deletes: [],
          },
          { systemWrites },
        )
        .pipe(
          Effect.match({
            onFailure: (error) => error,
            onSuccess: () => null,
          }),
        );
      expect(refused).toMatchObject({
        code: "forbidden",
        details: { rule: "host_only", id: "n.guard", field: creationField },
      });
    }
    expect(creationOf(world.node("n.guard"))).toEqual({ by: "alpha", changed: false });
  });

const copiesAndMerge: Property = (world) =>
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
    expect(world.node("n.copy-person")?.props[creationField]).toBeUndefined();
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.copy-alpha", text: "Source", props },
      approved: true,
    });
    expect(creationOf(world.node("n.copy-alpha"))).toEqual({ by: "alpha", changed: false });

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
      expect(creationOf(world.node(id))).toEqual({ by: "alpha", changed: false });
    const personTree = yield* world.call({
      id: "node.addTree",
      input: { outline: "- Imported by person", parent: null },
      actor: "human",
    });
    const personIds = IdsSchema.parse(succeeded(personTree)).ids;
    for (const id of personIds) expect(world.node(id)?.props[creationField]).toBeUndefined();

    // A merge keeps the target's creator, and another caller marks it.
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
    expect(creationOf(world.node("n.target"))).toEqual({ by: "alpha", changed: true });

    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.own-target", text: "Own" },
      approved: true,
    });
    yield* world.call({
      id: "ext.beta.make",
      input: { id: "n.own-source", text: "B" },
      approved: true,
    });
    yield* world.call({
      id: "ext.alpha.merge",
      input: { id: "n.own-source", into: "n.own-target" },
      approved: true,
    });
    expect(creationOf(world.node("n.own-target"))).toEqual({ by: "alpha", changed: false });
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
    expect(creationOf(world.node("n.trash"))).toEqual({ by: "alpha", changed: false });
    expect(
      succeeded(
        yield* world.call({ id: "node.restore", input: { id: "n.trash" }, actor: "human" }),
      ),
    ).toBeDefined();
    expect(creationOf(world.node("n.trash"))).toEqual({ by: "alpha", changed: false });

    // Undo of a creation deletes the node; redo puts the stored node back,
    // record included.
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
    expect(creationOf(world.node("n.undo"))).toEqual({ by: "alpha", changed: false });

    // A marked record stays marked when undo puts the node back.
    yield* world.call({
      id: "ext.alpha.make",
      input: { id: "n.marked", text: "Marked" },
      approved: true,
    });
    yield* world.call({
      id: "node.update",
      input: { id: "n.marked", text: "Person edit" },
      actor: "human",
    });
    const marked = present(world.node("n.marked"), "marked node");
    yield* world.call({ id: "node.delete", input: { id: "n.marked" }, actor: "human" });
    yield* world.call({
      id: "node.putBack",
      input: { nodes: [marked], parent: null },
      actor: "human",
    });
    expect(creationOf(world.node("n.marked"))).toEqual({ by: "alpha", changed: true });
  });

const retried: Property = (world) =>
  Effect.gen(function* () {
    // Another process writes between a putBack's plan and its commit: the
    // action is planned again and keeps the record it put back.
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
    expect(creationOf(world.node("n.race"))).toEqual({ by: "alpha", changed: false });
    expect(world.node("n.other")?.props[creationField]).toBeUndefined();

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
    expect(creationOf(world.node("n.retry"))).toEqual({ by: "alpha", changed: true });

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
    expect(creationOf(world.node("n.keep"))).toEqual({ by: "alpha", changed: true });
  });

const PROPERTIES: readonly (readonly [string, Property])[] = [
  ["each caller creates a node, and only an extension gets a record", eachCaller],
  ["one extension calling another, and forked work, write as the acting family", nestedAndForked],
  ["a batch that creates and edits keeps its commit's record", batches],
  [
    "text, tags, fields and an added child mark the record; the creator's own edits do not",
    changes,
  ],
  ["a caller writing the record by hand is refused, force included", handWrites],
  ["copies, imports and merges give a node the copier's record or keep its own", copiesAndMerge],
  ["Trash and putBack keep the record", trashAndPutBack],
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
