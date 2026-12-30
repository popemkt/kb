/**
 * The creation record on the page's own store: its commits write the record
 * for an extension-sourced action, leave a person's nodes without one, mark
 * a node a person changes, ignore caller writes to the record, hide the
 * record from the page and the extension's backlinks, and undo every edit a
 * person makes to an extension's node cleanly.
 */
import { describe, expect, it } from "vitest";
import { Effect, Layer } from "effect";
import { z } from "zod";
import {
  ActionReceiptSchema,
  CaptureTarget,
  topLevelPlan,
  kbCtxLayer,
  kbStoreLayer,
  onWire,
  PAGE_WIRE,
  ViewCatalog,
  type ActionInvocation,
  type ActionReceipt,
  type IsomorphicActionEnv,
  type KbContext,
  type WireNode,
} from "@kb/contracts";
import { BUNDLED_RULES, BUNDLED_TEXT_FORMATS, bundledDerived, bundledSeed } from "@kb/bundled";
import { creationOf, extensionNodeId, SYSTEM_IDS, type KbNode } from "@kb/model";
import {
  invokeReceiptWith,
  isomorphicActionsFor,
  noteStoreSynced,
  type RegisteredAction,
} from "@kb/operations";
import { backlinkRows } from "@kb/outline-ui";
import { GraphIndex, type NodeIndex, QueryEngineService, QueryError } from "@kb/query";
import { StoreTxLog } from "@kb/tx-log";
import { resolveVisibleProps, schemaOfGraph, wireToOutlineMap } from "@kb/ui-sdk";
import { restoreInvocations } from "@/actions/restore";
import { livePageCatalog } from "@/lib/view-catalog";
import { BrowserStore } from "@/session/browser-store";

const AT = "2026-01-01T00:00:00.000Z";
const { createdByField: CREATED_BY, changedByOthersField: CHANGED_BY_OTHERS } = SYSTEM_IDS;
const ALPHA = extensionNodeId("alpha");
const BETA = extensionNodeId("beta");

const plain = (
  id: string,
  text: string,
  props: KbNode["props"] = {},
  children: string[] = [],
): KbNode => ({
  id,
  text,
  props,
  children,
  createdAt: AT,
  updatedAt: AT,
});

const recorded = (id: string, text: string, by: string, changed = false): KbNode =>
  plain(id, text, {
    [CREATED_BY]: [{ t: "ref", v: by }],
    ...(changed ? { [CHANGED_BY_OTHERS]: [{ t: "bool", v: true }] } : {}),
  });

const joinFiber = <A, E>(fiber: { addObserver: (observer: (exit: unknown) => void) => void }) =>
  Effect.callback<A, E>((resume) => {
    fiber.addObserver((exit) => resume(exit as never));
  });

type Call = Pick<ActionInvocation, "id" | "input"> & Partial<ActionInvocation>;

function pageSession(extra: KbNode[] = []) {
  const initial = [...bundledSeed(AT), plain(ALPHA, "Alpha"), plain(BETA, "Beta"), ...extra];
  const store = new BrowserStore(initial);
  const index = new GraphIndex(initial, { derived: bundledDerived() });
  const ctx: KbContext<NodeIndex> = {
    root: "page-test",
    store,
    index,
    get rules() {
      return BUNDLED_RULES;
    },
    log: new StoreTxLog(store.txTail),
    get nodes(): KbNode[] {
      return index.storedNodes();
    },
  };
  noteStoreSynced(ctx, Effect.runSync(store.fingerprint));
  const base = Layer.mergeAll(
    kbStoreLayer(store),
    kbCtxLayer(ctx),
    Layer.succeed(QueryEngineService, {
      runDatalog: () =>
        Effect.fail(new QueryError({ cause: new Error("page test asks no query") })),
    }),
    Layer.succeed(ViewCatalog, livePageCatalog),
    Layer.succeed(CaptureTarget, topLevelPlan),
  );
  const actions = new Map<string, RegisteredAction<IsomorphicActionEnv>>(
    isomorphicActionsFor(BUNDLED_TEXT_FORMATS).map((action) => [action.def.id, action]),
  );
  const call = (request: Call): Effect.Effect<ActionReceipt> =>
    invokeReceiptWith(actions, ctx, onWire(PAGE_WIRE, request)).pipe(Effect.provide(base));
  const act = <I>(
    id: string,
    family: string | null,
    schema: { parse: (value: unknown) => I },
    effect: (input: I) => Effect.Effect<unknown, unknown>,
  ) => {
    const entry: RegisteredAction<IsomorphicActionEnv> = {
      def: {
        id,
        title: id,
        description: id,
        mode: { kind: "write" },
        inputSchema: schema,
        outputSchema: { parse: (value: unknown) => value },
      },
      effect: (input: I) => effect(input).pipe(Effect.orDie),
      source: family === null ? "core" : `ext:${family}`,
      aliases: [],
    };
    actions.set(id, entry);
  };
  const MakeSchema = z.object({ id: z.string(), text: z.string() });
  act("ext.alpha.make", "alpha", MakeSchema, (input) =>
    call({ id: "node.add", input: { id: input.id, text: input.text, parent: null } }),
  );
  act("ext.beta.make", "beta", MakeSchema, (input) =>
    call({ id: "node.add", input: { id: input.id, text: input.text, parent: null } }),
  );
  act("ext.beta.edit", "beta", MakeSchema, (input) =>
    call({ id: "node.update", input: { id: input.id, text: input.text } }),
  );
  act(
    "ext.alpha.callBeta",
    "alpha",
    MakeSchema.extend({ editId: z.string(), editText: z.string() }),
    (input) =>
      Effect.gen(function* () {
        const made = yield* call({
          id: "ext.beta.make",
          input: { id: input.id, text: input.text },
        });
        const edited = yield* call({
          id: "ext.beta.edit",
          input: { id: input.editId, text: input.editText },
        });
        return { made, edited };
      }),
  );
  act("ext.alpha.batch", "alpha", MakeSchema, (input) =>
    call({
      id: "node.batch",
      input: {
        calls: [
          { action: "node.add", input: { id: input.id, text: input.text, parent: null } },
          { action: "node.update", input: { id: input.id, text: `${input.text}!` } },
        ],
      },
    }),
  );
  act(
    "ext.alpha.fork",
    "alpha",
    z.object({ ids: z.array(z.string()), text: z.string() }),
    (input) =>
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(
          call({
            id: "node.add",
            input: { id: input.ids[0], text: input.text, parent: null },
          }),
        );
        yield* joinFiber(first);
        yield* Effect.all(
          [input.ids[1], input.ids[2]].map((id) =>
            call({ id: "node.add", input: { id, text: input.text, parent: null } }),
          ),
          { concurrency: "unbounded" },
        );
        yield* Effect.scoped(
          Effect.flatMap(
            Effect.forkScoped(
              call({
                id: "node.add",
                input: { id: input.ids[3], text: input.text, parent: null },
              }),
            ),
            joinFiber,
          ),
        );
        return { ok: true };
      }),
  );
  return { store, index, ctx, call };
}

const succeeded = (receipt: ActionReceipt): ActionReceipt => {
  expect(receipt.status).toBe("succeeded");
  return receipt;
};
const outputReceipt = (receipt: ActionReceipt): ActionReceipt => {
  const outer = succeeded(receipt);
  return ActionReceiptSchema.parse(outer.status === "succeeded" ? outer.output : null);
};

const snapshot = (index: GraphIndex): WireNode[] => structuredClone(index.storedNodes());

describe("the creation record on the page's store", () => {
  it("records an extension-sourced action and leaves a person's node alone", async () => {
    const { ctx, call } = pageSession();
    await Effect.runPromise(call({ id: "ext.alpha.make", input: { id: "n.ext", text: "Ext" } }));
    expect(creationOf(ctx.index.getNode("n.ext"))).toEqual({ by: ALPHA, changed: false });
    expect(ctx.index.getNode("n.ext")?.props[CREATED_BY]).toEqual([{ t: "ref", v: ALPHA }]);
    expect(ctx.index.getNode("n.ext")?.props[CHANGED_BY_OTHERS]).toBeUndefined();

    await Effect.runPromise(
      call({ id: "node.add", input: { id: "n.person", text: "Person", parent: null } }),
    );
    expect(ctx.index.getNode("n.person")?.props[CREATED_BY]).toBeUndefined();
    expect(creationOf(ctx.index.getNode("n.person"))).toBeNull();
  });

  it("hides the creation record on the page and keeps it out of the extension's backlinks", async () => {
    const { index, call } = pageSession();
    await Effect.runPromise(call({ id: "ext.alpha.make", input: { id: "n.ext", text: "Note" } }));
    await Effect.runPromise(
      call({ id: "node.update", input: { id: "n.ext", text: "Edited note" } }),
    );
    const wire = index.storedNodes();
    const schema = schemaOfGraph(wireToOutlineMap(wire));
    const row = schema.get("n.ext");
    if (row === undefined) throw new Error("expected n.ext");
    expect(resolveVisibleProps(row, schema).map((p) => p.fieldId)).toEqual([]);
    const backlinks = backlinkRows((edn) => index.runDatalog(edn), schema, index, ALPHA);
    expect(backlinks.map((r) => r.id)).not.toContain("n.ext");
  });

  it("undoes setting a field, adding a tag, splitting, and moving a row under an extension's node", async () => {
    const { index, call } = pageSession([
      plain("tag.custom", "custom", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      }),
      plain("n.sibling", "Sibling"),
    ]);
    await Effect.runPromise(
      call({ id: "ext.alpha.make", input: { id: "n.ext", text: "Hello world" } }),
    );
    expect(creationOf(index.getNode("n.ext"))).toEqual({ by: ALPHA, changed: false });

    const undoStep = async (before: WireNode[]) => {
      const after = snapshot(index);
      const actions = restoreInvocations(after, before, "undo");
      expect(actions.length).toBeGreaterThan(0);
      for (const action of actions) {
        succeeded(await Effect.runPromise(call({ id: action.id, input: action.input })));
      }
    };

    // 1. Set a field, then undo.
    let before = snapshot(index);
    succeeded(
      await Effect.runPromise(
        call({
          id: "node.update",
          input: {
            id: "n.ext",
            setProps: [{ field: SYSTEM_IDS.descriptionField, value: { t: "str", v: "Note" } }],
          },
        }),
      ),
    );
    expect(creationOf(index.getNode("n.ext"))).toEqual({ by: ALPHA, changed: true });
    await undoStep(before);
    expect(index.getNode("n.ext")?.props[SYSTEM_IDS.descriptionField]).toBeUndefined();

    // 2. Add a tag, then undo.
    before = snapshot(index);
    succeeded(
      await Effect.runPromise(
        call({
          id: "node.update",
          input: {
            id: "n.ext",
            setProps: [{ field: SYSTEM_IDS.typeField, value: { t: "ref", v: "tag.custom" } }],
          },
        }),
      ),
    );
    await undoStep(before);
    expect(index.getNode("n.ext")?.props[SYSTEM_IDS.typeField]).toBeUndefined();

    // 3. Split (edit text + add sibling), then undo.
    before = snapshot(index);
    succeeded(
      await Effect.runPromise(
        call({
          id: "node.batch",
          input: {
            calls: [
              { action: "node.update", input: { id: "n.ext", text: "Hello" } },
              { action: "node.add", input: { id: "n.split-tail", text: " world", parent: null } },
            ],
          },
        }),
      ),
    );
    await undoStep(before);
    expect(index.getNode("n.ext")?.text).toBe("Hello world");
    expect(index.getNode("n.split-tail")).toBeUndefined();

    // 4. Move a row under the extension's node, then undo.
    before = snapshot(index);
    succeeded(
      await Effect.runPromise(
        call({ id: "node.update", input: { id: "n.sibling", parent: "n.ext" } }),
      ),
    );
    expect(index.getNode("n.ext")?.children).toEqual(["n.sibling"]);
    await undoStep(before);
    expect(index.getNode("n.ext")?.children).toEqual([]);
  });

  it("marks a node a person edits on the page, and keeps the mark through putBack", async () => {
    const { ctx, call } = pageSession([recorded("n.ext", "Ext", ALPHA)]);
    expect(
      await Effect.runPromise(
        call({ id: "node.update", input: { id: "n.ext", text: "Edited on page" } }),
      ),
    ).toMatchObject({ status: "succeeded" });
    expect(creationOf(ctx.index.getNode("n.ext"))).toEqual({ by: ALPHA, changed: true });
    const stored = ctx.index.getNode("n.ext");
    if (stored === undefined) throw new Error("node was not stored");

    await Effect.runPromise(call({ id: "node.delete", input: { id: "n.ext" } }));
    await Effect.runPromise(call({ id: "node.putBack", input: { nodes: [stored], parent: null } }));
    expect(creationOf(ctx.index.getNode("n.ext"))).toEqual({ by: ALPHA, changed: true });
  });

  it("one extension calling another, and forked work, write as the acting family", async () => {
    const { ctx, call } = pageSession();
    await Effect.runPromise(call({ id: "ext.alpha.make", input: { id: "n.own", text: "Own" } }));
    const nested = succeeded(
      await Effect.runPromise(
        call({
          id: "ext.alpha.callBeta",
          input: { id: "n.beta", text: "Beta", editId: "n.own", editText: "Beta edit" },
        }),
      ),
    );
    const result = (nested.status === "succeeded" ? nested.output : null) as {
      made: ActionReceipt;
      edited: ActionReceipt;
    };
    expect(outputReceipt(result.made).status).toBe("succeeded");
    expect(outputReceipt(result.edited).status).toBe("succeeded");
    expect(creationOf(ctx.index.getNode("n.beta"))).toEqual({ by: BETA, changed: false });
    expect(creationOf(ctx.index.getNode("n.own"))).toEqual({ by: ALPHA, changed: true });

    const ids = ["n.fork-1", "n.fork-2", "n.fork-3", "n.fork-4"];
    await Effect.runPromise(call({ id: "ext.alpha.fork", input: { ids, text: "Forked" } }));
    for (const id of ids)
      expect(creationOf(ctx.index.getNode(id)), id).toEqual({
        by: ALPHA,
        changed: false,
      });
  });

  it("records a batch that creates and edits, and marks a node another batch edits", async () => {
    const { ctx, call } = pageSession();
    await Effect.runPromise(
      call({ id: "ext.alpha.batch", input: { id: "n.batch", text: "Batch" } }),
    );
    expect(ctx.index.getNode("n.batch")?.text).toBe("Batch!");
    expect(creationOf(ctx.index.getNode("n.batch"))).toEqual({ by: ALPHA, changed: false });

    await Effect.runPromise(
      call({
        id: "node.batch",
        input: {
          calls: [{ action: "node.update", input: { id: "n.batch", text: "Batch, edited" } }],
        },
      }),
    );
    expect(creationOf(ctx.index.getNode("n.batch"))).toEqual({ by: ALPHA, changed: true });
  });

  it("ignores a caller writing the record by hand, force included", async () => {
    const { ctx, call } = pageSession([recorded("n.guard", "Guard", ALPHA)]);
    expect(creationOf(ctx.index.getNode("n.guard"))).toEqual({ by: ALPHA, changed: false });
    const receipt = await Effect.runPromise(
      call({
        id: "node.update",
        input: {
          id: "n.guard",
          setProps: [
            { field: CREATED_BY, value: { t: "ref", v: BETA } },
            { field: CHANGED_BY_OTHERS, value: { t: "bool", v: true } },
          ],
          force: true,
        },
      }),
    );
    expect(receipt).toMatchObject({ status: "succeeded" });
    expect(creationOf(ctx.index.getNode("n.guard"))).toEqual({ by: ALPHA, changed: false });
  });
});
