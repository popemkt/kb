import { KbCtx, KbStore } from "@kb/contracts";
import { extensionNodeId, seededTag, SYSTEM_IDS, type KbNode } from "@kb/model";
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
          onTagged: ({ node, gained, source }) => {
            calls.push([source, node.id, ...gained].join("/"));
            return { props: node.props, rows: [generated] };
          },
        },
      },
      {
        name: "second",
        graph: {
          onTagged: ({ nodes, node }) => {
            calls.push([node.id, ...node.children].join("/"));
            expect(nodes.get(generated.id)).toEqual(generated);
            return { props: node.props };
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
