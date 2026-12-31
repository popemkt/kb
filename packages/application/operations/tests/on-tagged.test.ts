import {
  KbCtx,
  KbStore,
  PAGE_WIRE,
  onWire,
  requestOf,
  envelopeOf,
  switchWrites,
  type ActionRequest,
} from "@kb/contracts";
import {
  extensionNodeId,
  planRemoval,
  present,
  seededTag,
  SYSTEM_IDS,
  type KbNode,
} from "@kb/model";
import { lockRecords, bundledFold, BUNDLED_DECLARATIONS, BUNDLED_TEXT_FORMATS } from "@kb/bundled";
import { test, expect } from "bun:test";
import { Effect, Result } from "effect";
import { isomorphicActionsFor } from "../src/isomorphic-actions.ts";
import { coreNative, invokeReceiptWith, type RegisteredAction } from "../src/invoke.ts";
import { nodeBatchDef, nodeBatchEffect } from "../src/node-batch.ts";
import { nodeUpdateDef, nodeUpdateEffect } from "../src/actions.ts";
import { graphRulesOf } from "../src/index.ts";
import { makeMemorySession } from "./memory-session.ts";

const AT = "2026-12-27T00:00:00.000Z";
const note: KbNode = {
  id: "n.free",
  text: "Before",
  props: {},
  children: [],
  createdAt: AT,
  updatedAt: AT,
};
test.each([false, true])(
  "tag rules plan once in order before a children lock decides (locked %p)",
  async (blocked) => {
    const tag = seededTag("t.sample", "Sample", [], AT);
    const type = SYSTEM_IDS.typeField;
    const value = { t: "ref" as const, v: tag.id };
    const generated = { ...note, id: "generated", props: { [type]: [value] } };
    const calls: string[] = [];
    const rules = graphRulesOf([
      ...BUNDLED_DECLARATIONS,
      {
        name: "first",
        graph: {
          onTagged: ({ nodes, node, gained, source }) => {
            calls.push([source, node.id, ...gained].join("/"));
            nodes.put(generated);
            return {
              node: { ...node, children: [...node.children, generated.id] },
              written: [generated.id],
            };
          },
        },
      },
      {
        name: "second",
        graph: {
          onTagged: ({ nodes, node }) => {
            calls.push([node.id, ...node.children].join("/"));
            expect(nodes.get(generated.id)).toEqual(generated);
            return { node };
          },
        },
      },
    ]);
    const original: KbNode = {
      ...note,
      children: ["first-child"],
      props: blocked
        ? {
            [lockRecords.ids.lockField]: [
              {
                t: "str" as const,
                v: JSON.stringify({ holder: extensionNodeId("kitty"), parts: ["children"] }),
              },
            ],
          }
        : {},
    };
    const ctx = makeMemorySession(
      [...bundledFold(AT).nodes, tag, original, { ...note, id: "first-child" }],
      rules,
    );
    const result = await Effect.runPromise(
      nodeUpdateEffect({ id: note.id, setProps: [{ field: type, value }] }).pipe(
        Effect.provideService(KbCtx, ctx),
        Effect.provideService(KbStore, ctx.store),
        Effect.result,
      ),
    );
    expect(calls).toEqual(["update/n.free/t.sample", "n.free/first-child/generated"]);
    if (Result.isFailure(result)) expect(result.failure.message).toContain("kitty");
    expect(result._tag).toBe(blocked ? "Failure" : "Success");
    expect(ctx.nodes.find((n) => n.id === generated.id)?.props).toEqual(
      blocked ? undefined : generated.props,
    );
    expect(ctx.nodes.find((n) => n.id === note.id)?.children).toEqual(
      blocked ? ["first-child"] : ["first-child", generated.id],
    );
    expect(ctx.nodes.find((n) => n.id === note.id)?.props).toEqual(
      blocked ? original.props : generated.props,
    );
  },
);

test.each([true, false])(
  "a tag leaving can take back a row in the same edit (Trash %p)",
  async (trash) => {
    const tag = seededTag("t.row", "Row", [], AT);
    const value = { t: "ref" as const, v: tag.id };
    const type = SYSTEM_IDS.typeField;
    const child = { ...note, id: "child" };
    const original = { ...note, children: [child.id], props: { [type]: [value] } };
    const seed = bundledFold(AT).nodes.map((n) =>
      n.id === extensionNodeId("core")
        ? {
            ...n,
            props: {
              ...n.props,
              [SYSTEM_IDS.trashEnabledField]: [{ t: "bool" as const, v: trash }],
            },
          }
        : n,
    );
    const ctx = makeMemorySession(
      [...seed, tag, original, child],
      graphRulesOf([
        ...BUNDLED_DECLARATIONS,
        {
          name: "sample",
          graph: {
            onTagged: ({ nodes, node, before, gained }) => {
              expect(before?.props[type]).toEqual([value]);
              expect(gained).toEqual([]);
              const { written, deletes } = planRemoval(
                nodes,
                child.id,
                { going: new Map(), referrersOf: () => [] },
                node.updatedAt,
              );
              return {
                node: { ...node, children: present(nodes.get(node.id), "parent").children },
                written: written.filter((id) => id !== node.id),
                deletes,
              };
            },
          },
        },
      ]),
    );
    const { node } = await Effect.runPromise(
      nodeUpdateEffect({ id: note.id, unsetProps: [{ field: type, value }] }).pipe(
        Effect.provideService(KbCtx, ctx),
        Effect.provideService(KbStore, ctx.store),
      ),
    );
    expect(node.children).toEqual([]);
    expect(node.props[type]).toBeUndefined();
    expect(ctx.nodes.some((n) => n.id === child.id)).toBe(trash);
    expect(ctx.nodes.find((n) => n.id === SYSTEM_IDS.trash)?.children.includes(child.id)).toBe(
      trash,
    );
  },
);

const actions = new Map<string, RegisteredAction<KbCtx | KbStore>>(
  isomorphicActionsFor(BUNDLED_TEXT_FORMATS).map(({ def }) => [
    def.id,
    { def, source: "core", aliases: [] },
  ]),
);
actions.set("node.update", coreNative(nodeUpdateDef, nodeUpdateEffect));
actions.set("node.batch", coreNative(nodeBatchDef, nodeBatchEffect));

function invoke(ctx: ReturnType<typeof makeMemorySession>, request: ActionRequest) {
  const wire = requestOf(envelopeOf(request));
  if ("invalid" in wire) throw new Error(wire.invalid);
  return Effect.runPromise(
    invokeReceiptWith(actions, ctx, onWire(PAGE_WIRE, wire.request)).pipe(
      Effect.provideService(KbCtx, ctx),
      Effect.provideService(KbStore, ctx.store),
    ),
  );
}

test("later rules see the original title and the preceding draft even when it restored the tag", async () => {
  const tag = seededTag("t.sample", "Sample", [], AT);
  const field = SYSTEM_IDS.typeField;
  const value = { t: "ref" as const, v: tag.id };
  const original = { ...note, props: { [field]: [value] } };
  const calls: unknown[] = [];
  const ctx = makeMemorySession(
    [...bundledFold(AT).nodes, tag, original],
    graphRulesOf([
      ...BUNDLED_DECLARATIONS,
      {
        name: "first",
        graph: {
          onTagged: ({ before, node }) => {
            calls.push([before?.text, node.text, node.props[field]]);
            return { node: { ...node, props: original.props } };
          },
        },
      },
      {
        name: "last",
        graph: {
          onTagged: ({ before, node, gained }) => {
            calls.push([before?.text, node.text, node.props[field], gained]);
            return { node };
          },
        },
      },
    ]),
  );
  const result = await invoke(ctx, {
    id: "node.update",
    input: { id: note.id, text: "After", unsetProps: [{ field, value }] },
  });
  expect(result.status).toBe("succeeded");
  expect(calls).toEqual([
    ["Before", "After", undefined],
    ["Before", "After", [value], []],
  ]);
  await invoke(ctx, { id: "node.update", input: { id: note.id, setProps: [{ field, value }] } });
  expect(calls).toHaveLength(2);
});

test.each([true, false])("tagging consults the current family switch (enabled %p)", async (on) => {
  const family = { name: "sample", label: "Sample" };
  const tag = seededTag("t.sample", "Sample", [], AT);
  const value = { t: "ref" as const, v: tag.id };
  let calls = 0;
  const ctx = makeMemorySession(
    [...bundledFold(AT).nodes, note, tag, ...switchWrites(family, on, () => undefined, AT)],
    graphRulesOf([
      ...BUNDLED_DECLARATIONS,
      {
        ...family,
        graph: {
          onTagged: ({ node }) => {
            calls++;
            return { node };
          },
        },
      },
    ]),
  );
  expect(
    (
      await invoke(ctx, {
        id: "node.update",
        input: { id: note.id, setProps: [{ field: SYSTEM_IDS.typeField, value }] },
      })
    ).status,
  ).toBe("succeeded");
  expect(calls).toBe(Number(on));
});

test.each(["node.update", "node.batch"])(
  "%s replays only page history, still subject to locks",
  async (action) => {
    const tag = seededTag("t.restore", "Restore", [], AT);
    const value = { t: "ref" as const, v: tag.id };
    const locked = {
      ...note,
      id: "held",
      props: {
        [lockRecords.ids.lockField]: [
          {
            t: "str" as const,
            v: JSON.stringify({ holder: extensionNodeId("kitty"), parts: ["node"] }),
          },
        ],
      },
    };
    let calls = 0;
    const replayed = { ...note, id: "replayed" };
    const ctx = makeMemorySession(
      [...bundledFold(AT).nodes, note, tag, locked, replayed],
      graphRulesOf([
        ...BUNDLED_DECLARATIONS,
        {
          name: "sample",
          graph: {
            onTagged: ({ node }) => {
              calls++;
              return { node };
            },
          },
        },
      ]),
    );
    const run = (id: string, extra: Partial<ActionRequest> = {}) => {
      const input = { id, source: "restore", setProps: [{ field: SYSTEM_IDS.typeField, value }] };
      return invoke(ctx, {
        id: action,
        input: action === "node.batch" ? { calls: [{ action: "node.update", input }] } : input,
        ...extra,
      });
    };
    expect((await run(note.id)).status).toBe("succeeded");
    expect(calls).toBe(1);
    expect((await run(locked.id, { caller: "program" })).status).toBe("failed");
    expect(calls).toBe(2);
    for (const extra of [
      { caller: "program" as const, approved: true },
      { script: { subject: replayed.id, grant: { reads: "graph", actions: [action] } } },
    ]) {
      expect(await run(replayed.id, { history: "undo", ...extra })).toMatchObject({
        status: "failed",
        code: "forbidden",
      });
    }
    expect((await run(replayed.id, { history: "undo" })).status).toBe("succeeded");
    expect(ctx.nodes.find((n) => n.id === replayed.id)?.props[SYSTEM_IDS.typeField]).toEqual([
      value,
    ]);
    expect((await run(locked.id, { history: "redo" })).status).toBe("failed");
    expect(calls).toBe(2);
    expect(ctx.nodes.find((n) => n.id === note.id)?.props[SYSTEM_IDS.typeField]).toEqual([value]);
    expect(ctx.nodes.find((n) => n.id === locked.id)?.props[SYSTEM_IDS.typeField]).toBeUndefined();
  },
);
