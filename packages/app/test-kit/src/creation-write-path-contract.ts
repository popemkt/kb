/**
 * The creation-record write-path rows: every surface that creates a node
 * records the acting extension or none, the import/undo/Trash paths keep the
 * record, a hand write to the field is refused by every surface, and
 * `kb merge-jsonl` keeps the more careful answer.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { z } from "zod";
import type { ActionReceipt } from "@kb/contracts";
import {
  SYSTEM_IDS,
  canonicalJson,
  canonicalJsonl,
  creationOf,
  decodeStoredNode,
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

const IdsSchema = z.object({ ids: z.array(z.string()) });

const innerSucceeded = (outer: ActionReceipt): ActionReceipt => {
  const inner = unwrapInner(outer);
  expect(inner).toMatchObject({ status: "succeeded" });
  return inner;
};

type RowExpectation =
  | { readonly kind: "refused" }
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
        expect(creationOf(ctx.index.getNode(expenseId))).toEqual({ by: "kitty", changed: false });
        expect(creationOf(ctx.index.getNode(boardId))).toEqual({ by: "kitty", changed: false });
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.edit",
            input: { id: expenseId, text: "Kitty edit" },
            approved: true,
          }),
        );
        expect(creationOf(ctx.index.getNode(expenseId))).toEqual({ by: "kitty", changed: false });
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
        expect(creationOf(ctx.index.getNode("n.mark"))).toEqual({ by: "kitty", changed: true });
        expect(creationOf(ctx.index.getNode(boardId))).toEqual({ by: "kitty", changed: false });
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
          expect(creationOf(ctx.index.getNode(id)), id).toEqual({ by: "kitty", changed: false });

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
        expect(creationOf(ctx.index.getNode("n.note"))).toEqual({ by: "kitty", changed: false });
        yield* runInProcess(ctx, {
          id: "node.restore",
          input: { id: "n.note" },
        });
        expect(creationOf(ctx.index.getNode("n.note"))).toEqual({ by: "kitty", changed: false });

        const stored = present(ctx.index.getNode("n.note"), "kitty note");
        yield* runInProcess(ctx, { id: "node.delete", input: { id: "n.note" } });
        yield* runInProcess(ctx, {
          id: "node.putBack",
          input: { nodes: [stored], parent: null },
        });
        expect(creationOf(ctx.index.getNode("n.note"))).toEqual({ by: "kitty", changed: false });
      }),
  },
  {
    id: "creation-record-hand-writes-refused",
    expect: { kind: "refused" },
    run: (surfaces, backend) =>
      Effect.gen(function* () {
        const { root, ctx, unlockedId } = yield* openLockFixture(backend);
        const forged = canonicalJson({ by: "rival", changed: true });
        const input = {
          id: unlockedId,
          setProps: [
            {
              field: SYSTEM_IDS.creationField,
              value: { t: "str", v: forged },
            },
          ],
          force: true,
        };
        const hostOnly = {
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({
            rule: "host_only",
            id: unlockedId,
            field: SYSTEM_IDS.creationField,
          }),
        };
        expect(yield* runOnPage(ctx, { id: "node.update", input })).toMatchObject(hostOnly);
        expect(
          yield* Effect.promise(() => surfaces.invokeCli(root, { id: "node.update", input })),
        ).toMatchObject(hostOnly);
        expect(
          yield* Effect.promise(() => surfaces.invokeHttp(root, { id: "node.update", input })),
        ).toMatchObject(hostOnly);
        expect(
          yield* Effect.promise(() =>
            surfaces.invokeMcp(root, "node_update", {
              id: unlockedId,
              setProps: input.setProps,
              force: true,
            }),
          ),
        ).toMatchObject(hostOnly);
        const byExtension = unwrapInner(
          yield* runInProcess(ctx, {
            id: "ext.kitty.forge",
            input: { id: unlockedId, field: SYSTEM_IDS.creationField, value: forged },
            approved: true,
          }),
        );
        expect(byExtension).toMatchObject(hostOnly);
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
                    [SYSTEM_IDS.creationField]: [{ t: "str", v: forged }],
                  },
                },
              ],
              deletes: [],
            };
          }),
        );
        expect(direct).toMatchObject({ ok: false, code: "forbidden" });
        expect(creationOf(ctx.index.getNode(unlockedId))).toBeNull();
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
                  [SYSTEM_IDS.creationField]: [
                    { t: "str" as const, v: canonicalJson({ by: "kitty", changed: true }) },
                  ],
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
          by: "kitty",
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
              : row.expect.kind === "exception"
                ? `exception (${row.expect.exception})`
                : "refused";
          test(`${row.id}: ${label}`, () => Effect.runPromise(row.run(surfaces, backend)));
        }
      });
    }
  });
}
