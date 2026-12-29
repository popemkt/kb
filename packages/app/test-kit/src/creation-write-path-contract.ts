/**
 * The creation-record write-path rows: every surface that creates a node
 * records the acting extension or none, the import/undo/Trash paths keep the
 * record, a hand write to the record fields is ignored (not refused) by every
 * surface, and `kb merge-jsonl` keeps the more careful answer.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { z } from "zod";
import type { ActionReceipt } from "@kb/contracts";
import {
  SYSTEM_IDS,
  canonicalJsonl,
  creationOf,
  decodeStoredNode,
  extensionNodeId,
  present,
} from "@kb/model";
import { reloadEffect } from "@kb/operations";
import { kbRuntimeLayer, type StoreBackend } from "@kb/runtime";
import type { LockWritePathSurfaces } from "./lock-write-path-contract.ts";
import {
  cleanupFixtureDirs,
  openLockFixture,
  runInProcess,
  runOnPage,
  scratchDir,
  unwrapInner,
} from "./lock-write-path-fixtures.ts";

const { createdByField: CREATED_BY, changedByOthersField: CHANGED_BY_OTHERS } = SYSTEM_IDS;
const KITTY = extensionNodeId("kitty");
const RIVAL = extensionNodeId("rival");

const IdsSchema = z.object({ ids: z.array(z.string()) });

const innerSucceeded = (outer: ActionReceipt): ActionReceipt => {
  const inner = unwrapInner(outer);
  expect(inner).toMatchObject({ status: "succeeded" });
  return inner;
};

type RowExpectation =
  | { readonly kind: "allowed"; readonly holder: string }
  | { readonly kind: "exception"; readonly exception: string };

interface CreationRow {
  readonly id: string;
  readonly expect: RowExpectation;
  readonly run: (surfaces: LockWritePathSurfaces, backend: StoreBackend) => Effect.Effect<void>;
}

const ROWS: readonly CreationRow[] = [
  {
    id: "creation-record-callers",
    expect: { kind: "allowed", holder: "kitty" },
    run: (surfaces, backend) =>
      Effect.gen(function* () {
        const { root, ctx, expenseId, boardId } = yield* openLockFixture(backend);
        expect(creationOf(ctx.index.getNode(expenseId))).toEqual({ by: KITTY, changed: false });
        expect(creationOf(ctx.index.getNode(boardId))).toEqual({ by: KITTY, changed: false });
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.edit",
            input: { id: expenseId, text: "Kitty edit" },
            approved: true,
          }),
        );
        expect(creationOf(ctx.index.getNode(expenseId))).toEqual({ by: KITTY, changed: false });
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.makeNote",
            input: { id: "n.mark", text: "Mark" },
            approved: true,
          }),
        );
        expect(
          yield* runInProcess(ctx, {
            id: "node.update",
            input: { id: "n.mark", text: "Person edit" },
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(creationOf(ctx.index.getNode("n.mark"))).toEqual({ by: KITTY, changed: true });
        expect(creationOf(ctx.index.getNode(boardId))).toEqual({ by: KITTY, changed: false });
        expect(
          yield* runOnPage(ctx, {
            id: "node.add",
            input: { id: "n.page-new", text: "Page", parent: null },
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(creationOf(ctx.index.getNode("n.page-new"))).toBeNull();

        const calls = [
          [
            "n.cli-new",
            () =>
              surfaces.invokeCli(root, {
                id: "node.add",
                input: { id: "n.cli-new", text: "CLI", parent: null },
              }),
          ],
          [
            "n.http-new",
            () =>
              surfaces.invokeHttp(root, {
                id: "node.add",
                input: { id: "n.http-new", text: "HTTP", parent: null },
              }),
          ],
          [
            "n.mcp-new",
            () =>
              surfaces.invokeMcp(root, "node_add", {
                id: "n.mcp-new",
                text: "MCP",
                parent: null,
              }),
          ],
        ] as const;
        for (const [, call] of calls) {
          expect(yield* Effect.promise(call)).toMatchObject({ status: "succeeded" });
        }
        yield* reloadEffect(ctx).pipe(Effect.provide(kbRuntimeLayer(ctx)), Effect.orDie);
        for (const [id] of calls) expect(creationOf(ctx.index.getNode(id)), id).toBeNull();
      }),
  },
  {
    id: "creation-record-import-undo-and-trash",
    expect: { kind: "allowed", holder: "kitty" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx } = yield* openLockFixture(backend);
        const imported = innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.importOutline",
            input: { outline: "- Imported by kitty", parent: null },
            approved: true,
          }),
        );
        for (const id of IdsSchema.parse(imported.status === "succeeded" ? imported.output : null)
          .ids)
          expect(creationOf(ctx.index.getNode(id)), id).toEqual({ by: KITTY, changed: false });

        const personTree = yield* runOnPage(ctx, {
          id: "node.addTree",
          input: { outline: "- Pasted by person", parent: null },
        });
        for (const id of IdsSchema.parse(
          personTree.status === "succeeded" ? personTree.output : null,
        ).ids)
          expect(creationOf(ctx.index.getNode(id)), id).toBeNull();

        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.makeNote",
            input: { id: "n.note", text: "Note" },
            approved: true,
          }),
        );
        yield* runInProcess(ctx, {
          id: "node.update",
          input: { id: "n.note", parent: SYSTEM_IDS.trash },
        });
        expect(creationOf(ctx.index.getNode("n.note"))).toEqual({ by: KITTY, changed: false });
        yield* runInProcess(ctx, {
          id: "node.restore",
          input: { id: "n.note" },
        });
        expect(creationOf(ctx.index.getNode("n.note"))).toEqual({ by: KITTY, changed: false });

        const stored = present(ctx.index.getNode("n.note"), "kitty note");
        yield* runInProcess(ctx, { id: "node.delete", input: { id: "n.note" } });
        yield* runInProcess(ctx, {
          id: "node.putBack",
          input: { nodes: [stored], parent: null },
        });
        expect(creationOf(ctx.index.getNode("n.note"))).toEqual({ by: KITTY, changed: true });
      }),
  },
  {
    id: "creation-record-hand-writes-ignored",
    expect: { kind: "allowed", holder: "kitty" },
    run: (surfaces, backend) =>
      Effect.gen(function* () {
        const { root, ctx, unlockedId } = yield* openLockFixture(backend);
        const setProps = [
          { field: CREATED_BY, value: { t: "ref" as const, v: RIVAL } },
          { field: CHANGED_BY_OTHERS, value: { t: "bool" as const, v: true } },
        ];
        const input = { id: unlockedId, setProps, force: true };
        expect(yield* runOnPage(ctx, { id: "node.update", input })).toMatchObject({
          status: "succeeded",
        });
        expect(
          yield* Effect.promise(() => surfaces.invokeCli(root, { id: "node.update", input })),
        ).toMatchObject({ status: "succeeded" });
        expect(
          yield* Effect.promise(() => surfaces.invokeHttp(root, { id: "node.update", input })),
        ).toMatchObject({ status: "succeeded" });
        expect(
          yield* Effect.promise(() =>
            surfaces.invokeMcp(root, "node_update", {
              id: unlockedId,
              setProps,
              force: true,
            }),
          ),
        ).toMatchObject({ status: "succeeded" });
        const byExtension = unwrapInner(
          yield* runInProcess(ctx, {
            id: "ext.kitty.forge",
            input: { id: unlockedId, field: CREATED_BY, value: { t: "ref", v: RIVAL } },
            approved: true,
          }),
        );
        expect(byExtension).toMatchObject({ status: "succeeded" });
        const direct = yield* Effect.promise(() =>
          surfaces.commitDirectClient(root, (nodes) => {
            const target = present(
              nodes.find((n) => n.id === unlockedId),
              "unlocked node",
            );
            return {
              upserts: [
                {
                  ...target,
                  props: {
                    ...target.props,
                    [CREATED_BY]: [{ t: "ref", v: RIVAL }],
                    [CHANGED_BY_OTHERS]: [{ t: "bool", v: true }],
                  },
                },
              ],
              deletes: [],
            };
          }),
        );
        expect(direct).toMatchObject({ ok: true });
        yield* reloadEffect(ctx).pipe(Effect.provide(kbRuntimeLayer(ctx)), Effect.orDie);
        expect(creationOf(ctx.index.getNode(unlockedId))).toBeNull();
        expect(ctx.index.getNode(unlockedId)?.props[CREATED_BY]).toBeUndefined();
        expect(ctx.index.getNode(unlockedId)?.props[CHANGED_BY_OTHERS]).toBeUndefined();
      }),
  },
  {
    id: "creation-record-merge-jsonl",
    expect: { kind: "exception", exception: "merge-jsonl" },
    run: (surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* openLockFixture(backend);
        const dir = yield* scratchDir("kb-creation-merge-");
        const baseNodes = ctx.nodes;
        const target = present(
          baseNodes.find((n) => n.id === expenseId),
          "expense node",
        );
        const theirsNodes = baseNodes.map((n) =>
          n.id === expenseId
            ? {
                ...target,
                props: {
                  ...target.props,
                  [CREATED_BY]: [{ t: "ref" as const, v: KITTY }],
                  [CHANGED_BY_OTHERS]: [{ t: "bool" as const, v: true }],
                },
              }
            : n,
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
        const merged = res.merged
          .split("\n")
          .filter((line) => line.trim().length > 0)
          .map((line) => decodeStoredNode(JSON.parse(line)));
        expect(creationOf(merged.find((n) => n.id === expenseId))).toEqual({
          by: KITTY,
          changed: true,
        });
      }),
  },
];

/** Run the creation-record rows over every write path the surfaces expose. */
export function creationWritePathContract(
  surfaces: LockWritePathSurfaces,
  backends: readonly StoreBackend[] = ["jsonl"],
): void {
  describe("creation record write-path contract", () => {
    afterAll(() => Effect.runPromise(cleanupFixtureDirs));
    for (const backend of backends) {
      describe(`on ${backend}`, () => {
        for (const row of ROWS) {
          const label =
            row.expect.kind === "allowed"
              ? `allowed (${row.expect.holder})`
              : `exception (${row.expect.exception})`;
          test(`${row.id}: ${label}`, () => Effect.runPromise(row.run(surfaces, backend)));
        }
      });
    }
  });
}
