import { KbCtx, KbStore } from "@kb/contracts";
import {
  extensionNodeId,
  planRemoval,
  present,
  seededTag,
  SYSTEM_IDS,
  type KbNode,
} from "@kb/model";
import { lockRecords, bundledFold, BUNDLED_DECLARATIONS } from "@kb/bundled";
import { test, expect } from "bun:test";
import { Effect, Result } from "effect";
import { nodeUpdateEffect } from "../src/actions.ts";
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

test("replaying a tag edit restores the saved values once, still subject to locks", async () => {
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
  const ctx = makeMemorySession(
    [...bundledFold(AT).nodes, note, tag, locked],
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
  const replay = (id: string) =>
    Effect.runPromise(
      nodeUpdateEffect({
        id,
        source: "restore",
        setProps: [{ field: SYSTEM_IDS.typeField, value }],
      }).pipe(
        Effect.provideService(KbCtx, ctx),
        Effect.provideService(KbStore, ctx.store),
        Effect.result,
      ),
    );
  expect(Result.isSuccess(await replay(note.id))).toBe(true);
  expect(Result.isFailure(await replay(locked.id))).toBe(true);
  expect(calls).toBe(0);
  expect(ctx.nodes.find((n) => n.id === note.id)?.props[SYSTEM_IDS.typeField]).toEqual([value]);
  expect(ctx.nodes.find((n) => n.id === locked.id)?.props[SYSTEM_IDS.typeField]).toBeUndefined();
});
