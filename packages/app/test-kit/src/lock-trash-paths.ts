/** The Trash rows of the shared lock write-path contract, over every store backend. */
import { expect } from "bun:test";
import { Effect } from "effect";
import { z } from "zod";
import type { ActionReceipt, ActionRequest } from "@kb/contracts";
import {
  SYSTEM_IDS,
  TRASH_FIELDS,
  extensionNodeId,
  present,
  trashProvenanceOf,
  trashRootOf,
} from "@kb/model";
import { reloadEffect, trashListDef } from "@kb/operations";
import { kbRuntimeLayer, openKb, type StoreBackend } from "@kb/runtime";
import type { WritePathRow } from "./lock-write-path-contract.ts";
import {
  PEOPLE,
  aspectFixture,
  exercisedActions,
  expectRefused,
  expectUnchanged,
  lockEntry,
  openLockFixture,
  placeLockInStore,
  runInProcess,
  runOnPage,
  snapshotOf,
  unwrapInner,
  type LockFixture,
} from "./lock-write-path-fixtures.ts";
import { PERSON, succeeded, trashSetting } from "./trash-world.ts";

const IdSchema = z.object({ id: z.string() });

/** An unlocked parent and mid with a Kitty-protected expense under the mid. */
const deepProtected = (ctx: LockFixture["ctx"], prefix = "n") =>
  Effect.gen(function* () {
    const parentId = `${prefix}.parent`;
    const midId = `${prefix}.mid`;
    expect(
      yield* runInProcess(ctx, {
        id: "node.add",
        input: { id: parentId, text: "Parent", parent: null },
      }),
    ).toMatchObject({ status: "succeeded" });
    expect(
      yield* runInProcess(ctx, {
        id: "node.add",
        input: { id: midId, text: "Mid", parent: parentId },
      }),
    ).toMatchObject({ status: "succeeded" });
    const inner = unwrapInner(
      yield* runInProcess(ctx, {
        id: "ext.kitty.record",
        input: { text: "Deep expense", amount: 10, parent: midId },
        approved: true,
      }),
    );
    expect(inner).toMatchObject({ status: "succeeded" });
    const expenseId = IdSchema.parse(inner.status === "succeeded" ? inner.output : null).id;
    return { parentId, midId, expenseId };
  });

/** Inner receipt of an extension action that must itself have succeeded. */
const innerSucceeded = (outer: ActionReceipt): ActionReceipt => {
  const inner = unwrapInner(outer);
  expect(inner).toMatchObject({ status: "succeeded" });
  return inner;
};

/** Exercise the store setting and the holder's ordinary delete, as opposed to an explicit move. */
const withTrash = Effect.fn("lockContract.withTrash")(function* (backend: StoreBackend) {
  const fixture = yield* openLockFixture(backend);
  const { ctx } = fixture;
  succeeded(yield* runInProcess(ctx, trashSetting(true)));
  return fixture;
});

const purge = Effect.fn("lockContract.purge")(function* (ctx: LockFixture["ctx"], ids: string[]) {
  const shown = yield* runInProcess(ctx, { id: trashListDef.id, input: { ids } });
  const { seen } = trashListDef.outputSchema.parse(succeeded(shown));
  return yield* runInProcess(ctx, {
    id: "node.purge",
    input: { ids, force: true },
    seen: present(seen, "what the person saw"),
    ...PERSON,
  });
});

export const TRASH_WRITE_PATHS: readonly WritePathRow[] = [
  {
    id: "trash-purge-removes-pins",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, unlockedId } = yield* withTrash(backend);
        const { pinnedRoot, refTargetField } = SYSTEM_IDS;
        const pin = "n.pin";
        succeeded(
          yield* runInProcess(ctx, {
            id: "node.add",
            input: {
              id: pin,
              text: "",
              parent: pinnedRoot,
              props: [{ field: refTargetField, value: { t: "ref", v: unlockedId } }],
            },
          }),
        );
        yield* placeLockInStore(ctx, pinnedRoot, lockEntry(extensionNodeId("kitty"), ["children"]));
        succeeded(yield* runInProcess(ctx, { id: "node.delete", input: { id: unlockedId } }));
        expect(ctx.index.getNode(pinnedRoot)?.children).toContain(pin);
        const before = yield* snapshotOf(ctx);
        const receipt = yield* purge(ctx, [unlockedId]);
        yield* expectRefused(ctx, before, receipt, "kept", pinnedRoot);
        expect(receipt).toMatchObject({ details: { part: "children" } });
      }),
  },
  {
    id: "trash-person-placed-locks",
    expect: { kind: "refused" },
    run: (surfaces, backend) =>
      Effect.gen(function* () {
        const { root, ctx, personPlacedId, unlockedId } = yield* withTrash(backend);
        // Delete, batch, and merge refuse a person-placed lock with Trash on.
        const before = yield* snapshotOf(ctx);
        for (const request of [
          { id: "node.delete", input: { id: personPlacedId } },
          {
            id: "node.batch",
            input: {
              calls: [unlockedId, personPlacedId].map((id) => ({
                action: "node.delete",
                input: { id },
              })),
            },
          },
          { id: "node.merge", input: { id: personPlacedId, into: unlockedId } },
        ] as const) {
          const receipt = yield* runInProcess(ctx, request);
          yield* expectRefused(ctx, before, receipt, "kept", personPlacedId);
          expect(receipt).toMatchObject({ details: { part: "delete", holder: PEOPLE } });
        }
        // A node trashed first and then locked by hand stays protected against
        // named-parent adds, purge, empty Trash, restore, and page undo.
        succeeded(yield* runInProcess(ctx, { id: "node.delete", input: { id: unlockedId } }));
        succeeded(
          yield* runInProcess(ctx, {
            id: "node.lock",
            input: { id: unlockedId, parts: ["node", "children"] },
          }),
        );
        const trashedBefore = yield* snapshotOf(ctx);
        for (const [id, input] of [
          ["node.add", { text: "Child", parent: unlockedId }],
          ["node.addTree", { outline: "- Child", parent: unlockedId }],
        ] as const) {
          const added = yield* runInProcess(ctx, { id, input });
          yield* expectRefused(ctx, trashedBefore, added, "kept", unlockedId);
          expect(added).toMatchObject({ details: { part: "children", holder: PEOPLE } });
        }
        const purged = yield* purge(ctx, [unlockedId]);
        yield* expectRefused(ctx, trashedBefore, purged, "kept", unlockedId);
        expect(purged).toMatchObject({ details: { part: "delete", holder: PEOPLE } });
        const restored = yield* runInProcess(ctx, {
          id: "node.restore",
          input: { id: unlockedId },
        });
        yield* expectRefused(ctx, trashedBefore, restored, "kept", unlockedId);
        expect(restored).toMatchObject({ details: { part: "place", holder: PEOPLE } });
        const undo = yield* runOnPage(ctx, {
          id: "node.batch",
          input: { calls: [{ action: "node.update", input: { id: unlockedId, parent: null } }] },
        });
        yield* expectRefused(ctx, trashedBefore, undo, "kept", unlockedId);
        expect(undo).toMatchObject({ details: { part: "place", holder: PEOPLE } });
        const disposable = "n.person-empty-disposable";
        succeeded(
          yield* runInProcess(ctx, { id: "node.add", input: { id: disposable, text: "Spare" } }),
        );
        succeeded(yield* runInProcess(ctx, { id: "node.delete", input: { id: disposable } }));
        const lines = yield* Effect.promise(() => surfaces.emptyTrashCli(root));
        expect(lines).toContain(
          `Unlocked note stays: ${unlockedId}: deletion is locked by people. Run kb unlock ${unlockedId}.`,
        );
        expect(lines).toContain("deleted for good: 1 (1 node)");
        yield* reloadEffect(ctx).pipe(Effect.provide(kbRuntimeLayer(ctx)), Effect.orDie);
        expect(ctx.index.getNode(disposable)).toBeUndefined();
        expect(ctx.index.getNode(SYSTEM_IDS.trash)?.children).toContain(unlockedId);
      }),
  },
  {
    id: "trash-named-parent",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, boardId, expenseId } = yield* withTrash(backend);
        for (const id of [boardId, expenseId]) {
          innerSucceeded(
            yield* runInProcess(ctx, { id: "ext.kitty.remove", input: { id }, approved: true }),
          );
        }
        for (const [id, input] of [
          ["node.add", { text: "Note" }],
          ["node.addTree", { outline: "- Note" }],
        ] as const) {
          const before = yield* snapshotOf(ctx);
          yield* expectRefused(
            ctx,
            before,
            yield* runInProcess(ctx, { id, input: { ...input, parent: boardId } }),
            "kept",
            boardId,
          );
          const receipt = yield* runInProcess(ctx, { id, input: { ...input, parent: expenseId } });
          expect(succeeded(receipt)).toMatchObject({ inTrash: { root: expenseId } });
          expect(trashRootOf(ctx.index.stored, expenseId)).toBe(expenseId);
        }
      }),
  },
  {
    id: "trash-on-delete-batch-merge",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, expenseId, unlockedId } = yield* withTrash(backend);
        const deep = yield* deepProtected(ctx);
        const before = yield* snapshotOf(ctx);
        for (const [request, protectedId] of [
          [{ id: "node.delete", input: { id: expenseId } }, expenseId],
          [{ id: "node.delete", input: { id: deep.parentId } }, deep.expenseId],
          [
            {
              id: "node.batch",
              input: {
                calls: [unlockedId, deep.parentId].map((id) => ({
                  action: "node.delete",
                  input: { id },
                })),
              },
            },
            deep.expenseId,
          ],
          [{ id: "node.merge", input: { id: expenseId, into: unlockedId } }, expenseId],
        ] as const) {
          const receipt = yield* runInProcess(ctx, request);
          yield* expectRefused(ctx, before, receipt, "kept", protectedId);
          expect(receipt).toMatchObject({ details: { part: "delete" } });
        }
      }),
  },
  {
    id: "trash-on-holder-delete-and-restore",
    expect: { kind: "allowed", holder: "kitty" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* withTrash(backend);
        const parent = ctx.index.stored.parentOf(expenseId);
        const removed = innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.remove",
            input: { id: expenseId },
            approved: true,
          }),
        );
        expect(removed).toMatchObject({ output: { id: expenseId, outcome: "trashed" } });
        expect(trashRootOf(ctx.index.stored, expenseId)).toBe(expenseId);
        const before = yield* snapshotOf(ctx);
        const undo = yield* runOnPage(ctx, {
          id: "node.batch",
          input: {
            calls: [{ action: "node.update", input: { id: expenseId, parent: parent ?? null } }],
          },
        });
        yield* expectRefused(ctx, before, undo, "kept", expenseId);
        expect(undo).toMatchObject({ details: { part: "place" } });
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.restore",
            input: { id: expenseId },
            approved: true,
          }),
        );
        expect(ctx.index.stored.parentOf(expenseId)).toBe(parent);
        expect(trashProvenanceOf(ctx.index.getNode(expenseId))).toBeUndefined();
      }),
  },
  {
    id: "trash-on-undo-keeps-later-edit",
    expect: { kind: "allowed", holder: "person" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { root, ctx, expenseId, unlockedId: id } = yield* withTrash(backend);
        const place = { id, parent: expenseId };
        succeeded(yield* runOnPage(ctx, { id: "node.update", input: place }));
        expect(succeeded(yield* runOnPage(ctx, { id: "node.delete", input: { id } }))).toEqual({
          id,
          outcome: "trashed",
        });
        const other = yield* Effect.promise(() => openKb(root));
        succeeded(
          yield* runInProcess(other, { id: "node.update", input: { id, text: "Their note" } }).pipe(
            Effect.ensuring(other.store.closeEffect),
          ),
        );
        succeeded(
          yield* runOnPage(ctx, {
            id: "node.batch",
            input: { calls: [{ action: "node.update", input: place }] },
          }),
        );
        expect(ctx.index.stored.parentOf(id)).toBe(expenseId);
        expect(ctx.index.getNode(id)?.text).toBe("Their note");
        expect(trashProvenanceOf(ctx.index.getNode(id))).toBeUndefined();
      }),
  },
  {
    id: "trash-purge-protected-root-and-descendant",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, expenseId, unlockedId } = yield* withTrash(backend);
        const deep = yield* deepProtected(ctx);
        for (const id of [expenseId, deep.parentId, unlockedId]) {
          innerSucceeded(
            yield* runInProcess(ctx, { id: "ext.kitty.remove", input: { id }, approved: true }),
          );
        }
        const before = yield* snapshotOf(ctx);
        for (const [root, protectedId] of [
          [expenseId, expenseId],
          [deep.parentId, deep.expenseId],
        ] as const) {
          for (const ids of [[root], [unlockedId, root]]) {
            yield* expectRefused(ctx, before, yield* purge(ctx, ids), "kept", protectedId);
          }
        }
      }),
  },
  {
    id: "trash-cli-empty-mixed",
    expect: { kind: "allowed", holder: "person" },
    run: (surfaces, backend) =>
      Effect.gen(function* () {
        const { root, ctx, expenseId, unlockedId, originalText } = yield* withTrash(backend);
        const child = "n.receipt";
        succeeded(
          yield* runInProcess(ctx, {
            id: "node.add",
            input: { id: child, text: "Receipt", parent: expenseId },
          }),
        );
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.remove",
            input: { id: expenseId },
            approved: true,
          }),
        );
        succeeded(yield* runInProcess(ctx, { id: "node.delete", input: { id: unlockedId } }));
        const kept = [ctx.index.getNode(expenseId), ctx.index.getNode(child)];
        const lines = yield* Effect.promise(() => surfaces.emptyTrashCli(root));
        expect(lines).toContain(
          `${originalText} stays: ${expenseId}: deletion is locked by Kitty. Use ext.kitty.edit.`,
        );
        expect(lines).toContain("deleted for good: 1 (1 node)");
        yield* reloadEffect(ctx).pipe(Effect.provide(kbRuntimeLayer(ctx)), Effect.orDie);
        expect(ctx.index.getNode(unlockedId)).toBeUndefined();
        expect(ctx.index.getNode(SYSTEM_IDS.trash)?.children).toEqual([expenseId]);
        expect([ctx.index.getNode(expenseId), ctx.index.getNode(child)]).toEqual(kept);
        expect(trashRootOf(ctx.index.stored, child)).toBe(expenseId);
      }),
  },
  {
    id: "trash-protected-moves",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* openLockFixture(backend);
        const before = yield* snapshotOf(ctx);
        const move = yield* runInProcess(ctx, {
          id: "node.update",
          input: { id: expenseId, parent: SYSTEM_IDS.trash },
        });
        expect(move).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", id: expenseId, part: "delete" }),
        });
        yield* expectUnchanged(ctx, before);

        const deep = yield* deepProtected(ctx);
        const deepBefore = yield* snapshotOf(ctx);
        const deepMove = yield* runInProcess(ctx, {
          id: "node.update",
          input: { id: deep.parentId, parent: SYSTEM_IDS.trash },
        });
        expect(deepMove).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", id: deep.expenseId, part: "delete" }),
        });
        yield* expectUnchanged(ctx, deepBefore);

        const batchBefore = yield* snapshotOf(ctx);
        const batch = yield* runInProcess(ctx, {
          id: "node.batch",
          input: {
            calls: [{ action: "node.update", input: { id: expenseId, parent: SYSTEM_IDS.trash } }],
          },
        });
        expect(batch).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", id: expenseId, part: "delete" }),
        });
        yield* expectUnchanged(ctx, batchBefore);

        // Ways out of Trash: node.update and node.batch refuse a protected root too.
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.trash",
            input: { id: expenseId },
            approved: true,
          }),
        );
        const trashedBefore = yield* snapshotOf(ctx);
        const outByUpdate = yield* runInProcess(ctx, {
          id: "node.update",
          input: { id: expenseId, parent: null },
        });
        expect(outByUpdate).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", id: expenseId, part: "place" }),
        });
        const outByBatch = yield* runInProcess(ctx, {
          id: "node.batch",
          input: {
            calls: [{ action: "node.restore", input: { id: expenseId } }],
          },
        });
        expect(outByBatch).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", id: expenseId, part: "place" }),
        });
        yield* expectUnchanged(ctx, trashedBefore);
      }),
  },
  {
    id: "trash-holder-allowed",
    expect: { kind: "allowed", holder: "kitty" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* openLockFixture(backend);
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.trash",
            input: { id: expenseId },
            approved: true,
          }),
        );
        expect(trashRootOf(ctx.index.stored, expenseId)).toBe(expenseId);
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.restore",
            input: { id: expenseId },
            approved: true,
          }),
        );
        expect(trashRootOf(ctx.index.stored, expenseId)).toBeUndefined();
        expect(present(ctx.index.getNode(expenseId), "protected expense").text).toBe("Flight");

        const deep = yield* deepProtected(ctx);
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.trash",
            input: { id: deep.parentId },
            approved: true,
          }),
        );
        expect(trashRootOf(ctx.index.stored, deep.parentId)).toBe(deep.parentId);
        expect(trashRootOf(ctx.index.stored, deep.expenseId)).toBe(deep.parentId);
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.restore",
            input: { id: deep.parentId },
            approved: true,
          }),
        );
        expect(trashRootOf(ctx.index.stored, deep.parentId)).toBeUndefined();
        expect(trashRootOf(ctx.index.stored, deep.expenseId)).toBeUndefined();
        expect(present(ctx.index.getNode(deep.expenseId), "deep expense").text).toBe(
          "Deep expense",
        );
      }),
  },
  {
    id: "trash-restore-inside-elsewhere",
    expect: { kind: "allowed", holder: "person" },
    run: (surfaces, backend) =>
      Effect.gen(function* () {
        const { root, ctx } = yield* openLockFixture(backend);
        const deep = yield* deepProtected(ctx);
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.trash",
            input: { id: deep.parentId },
            approved: true,
          }),
        );
        expect(trashRootOf(ctx.index.stored, deep.expenseId)).toBe(deep.parentId);

        // A person taking the unprotected root out moves the protected child with
        // its parent unchanged; it keeps its parent and is not stopped.
        const out = yield* runInProcess(ctx, {
          id: "node.update",
          input: { id: deep.parentId, parent: null },
        });
        expect(out).toMatchObject({ status: "succeeded" });
        expect(trashRootOf(ctx.index.stored, deep.parentId)).toBeUndefined();
        expect(trashRootOf(ctx.index.stored, deep.expenseId)).toBeUndefined();
        expect(ctx.index.stored.parentOf(deep.expenseId)).toBe(deep.midId);
        expect(present(ctx.index.getNode(deep.expenseId), "deep expense").text).toBe(
          "Deep expense",
        );

        // The same through node.restore on the CLI command.
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.trash",
            input: { id: deep.parentId },
            approved: true,
          }),
        );
        const restored = yield* Effect.promise(() => surfaces.restoreCli(root, deep.parentId));
        expect(restored).toMatchObject({ status: "succeeded" });
        yield* reloadEffect(ctx).pipe(Effect.provide(kbRuntimeLayer(ctx)), Effect.orDie);
        expect(trashRootOf(ctx.index.stored, deep.expenseId)).toBeUndefined();
        expect(ctx.index.stored.parentOf(deep.expenseId)).toBe(deep.midId);
      }),
  },
  {
    id: "trash-protected-neighbours",
    expect: { kind: "allowed", holder: "person" },
    run: (surfaces, backend) =>
      Effect.gen(function* () {
        const { root, ctx, expenseId, unlockedId } = yield* openLockFixture(backend);
        const topMove = yield* runInProcess(ctx, {
          id: "node.update",
          input: { id: unlockedId, parent: SYSTEM_IDS.trash },
        });
        expect(topMove).toMatchObject({ status: "succeeded" });
        expect(trashRootOf(ctx.index.stored, unlockedId)).toBe(unlockedId);
        expect(trashRootOf(ctx.index.stored, expenseId)).toBeUndefined();
        const topBack = yield* Effect.promise(() => surfaces.restoreCli(root, unlockedId));
        expect(topBack).toMatchObject({ status: "succeeded" });
        yield* reloadEffect(ctx).pipe(Effect.provide(kbRuntimeLayer(ctx)), Effect.orDie);
        expect(trashRootOf(ctx.index.stored, unlockedId)).toBeUndefined();

        const parentId = "n.shared";
        const neighbourId = "n.neighbour";
        expect(
          yield* runInProcess(ctx, {
            id: "node.add",
            input: { id: parentId, text: "Shared", parent: null },
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(
          yield* runInProcess(ctx, {
            id: "node.add",
            input: { id: neighbourId, text: "Neighbour", parent: parentId },
          }),
        ).toMatchObject({ status: "succeeded" });
        const inner = unwrapInner(
          yield* runInProcess(ctx, {
            id: "ext.kitty.record",
            input: { text: "Sibling expense", amount: 4, parent: parentId },
            approved: true,
          }),
        );
        expect(inner).toMatchObject({ status: "succeeded" });
        const protectedId = IdSchema.parse(inner.status === "succeeded" ? inner.output : null).id;

        const away = yield* runInProcess(ctx, {
          id: "node.update",
          input: { id: neighbourId, parent: SYSTEM_IDS.trash },
        });
        expect(away).toMatchObject({ status: "succeeded" });
        expect(trashRootOf(ctx.index.stored, neighbourId)).toBe(neighbourId);
        expect(ctx.index.stored.parentOf(protectedId)).toBe(parentId);
        expect(trashRootOf(ctx.index.stored, protectedId)).toBeUndefined();

        const back = yield* Effect.promise(() => surfaces.restoreCli(root, neighbourId));
        expect(back).toMatchObject({ status: "succeeded" });
        yield* reloadEffect(ctx).pipe(Effect.provide(kbRuntimeLayer(ctx)), Effect.orDie);
        expect(ctx.index.stored.parentOf(neighbourId)).toBe(parentId);
        expect(ctx.index.stored.parentOf(protectedId)).toBe(parentId);
        expect(trashRootOf(ctx.index.stored, protectedId)).toBeUndefined();
      }),
  },
  {
    id: "trash-cli-restore-protected",
    expect: { kind: "refused" },
    run: (surfaces, backend) =>
      Effect.gen(function* () {
        const { root, ctx, expenseId } = yield* openLockFixture(backend);
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.trash",
            input: { id: expenseId },
            approved: true,
          }),
        );
        const before = yield* snapshotOf(ctx);
        const receipt = yield* Effect.promise(() => surfaces.restoreCli(root, expenseId));
        exercisedActions.add("node.restore");
        expect(receipt).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", id: expenseId, part: "place" }),
        });
        yield* expectUnchanged(ctx, before);
      }),
  },
  {
    id: "trash-protected-aspects",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx } = yield* openLockFixture(backend);
        const fixture = yield* aspectFixture(ctx);
        const before = yield* snapshotOf(ctx);
        for (const [aspect, id] of Object.entries(fixture.targets)) {
          for (const req of [
            { id: "node.update", input: { id, parent: SYSTEM_IDS.trash } },
            { id: "node.delete", input: { id } },
          ] satisfies ActionRequest[]) {
            const receipt = yield* runInProcess(ctx, req);
            expect(receipt, `${aspect} ${req.id}`).toMatchObject({
              status: "failed",
              code: "forbidden",
              details: expect.objectContaining({ rule: "kept", id }),
            });
          }
        }
        for (const [aspect, { wrapper, deep }] of Object.entries(fixture.wrappers)) {
          for (const req of [
            { id: "node.update", input: { id: wrapper, parent: SYSTEM_IDS.trash } },
            { id: "node.delete", input: { id: wrapper } },
          ] satisfies ActionRequest[]) {
            const receipt = yield* runInProcess(ctx, req);
            expect(receipt, `${aspect} cascade ${req.id}`).toMatchObject({
              status: "failed",
              code: "forbidden",
              details: expect.objectContaining({ rule: "kept", id: deep }),
            });
          }
        }
        yield* expectUnchanged(ctx, before);
      }),
  },
  {
    id: "trash-aspects-holder-allowed",
    expect: { kind: "allowed", holder: "kitty" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx } = yield* openLockFixture(backend);
        const fixture = yield* aspectFixture(ctx);
        for (const [aspect, id] of Object.entries(fixture.targets)) {
          innerSucceeded(
            yield* runInProcess(ctx, {
              id: "ext.kitty.trash",
              input: { id },
              approved: true,
            }),
          );
          expect(trashRootOf(ctx.index.stored, id), `${aspect} trashed`).toBe(id);
          innerSucceeded(
            yield* runInProcess(ctx, {
              id: "ext.kitty.restore",
              input: { id },
              approved: true,
            }),
          );
          expect(trashRootOf(ctx.index.stored, id), `${aspect} restored`).toBeUndefined();
        }
        for (const [aspect, { wrapper, deep }] of Object.entries(fixture.wrappers)) {
          innerSucceeded(
            yield* runInProcess(ctx, {
              id: "ext.kitty.trash",
              input: { id: wrapper },
              approved: true,
            }),
          );
          expect(trashRootOf(ctx.index.stored, deep), `${aspect} deep trashed`).toBe(wrapper);
          innerSucceeded(
            yield* runInProcess(ctx, {
              id: "ext.kitty.restore",
              input: { id: wrapper },
              approved: true,
            }),
          );
          expect(trashRootOf(ctx.index.stored, deep), `${aspect} deep restored`).toBeUndefined();
        }
        for (const id of Object.values(fixture.targets)) {
          innerSucceeded(
            yield* runInProcess(ctx, { id: "ext.kitty.remove", input: { id }, approved: true }),
          );
          expect(ctx.index.getNode(id), `${id} removed`).toBeUndefined();
        }
      }),
  },
  {
    id: "trash-field-value-lock-absent",
    expect: { kind: "allowed", holder: "person" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx } = yield* openLockFixture(backend);
        const fixture = yield* aspectFixture(ctx);
        const moved = yield* runInProcess(ctx, {
          id: "node.update",
          input: { id: fixture.noField, parent: SYSTEM_IDS.trash },
        });
        expect(moved).toMatchObject({ status: "succeeded" });
        expect(trashRootOf(ctx.index.stored, fixture.noField)).toBe(fixture.noField);
        const deleted = yield* runInProcess(ctx, {
          id: "node.delete",
          input: { id: fixture.noField },
        });
        expect(deleted).toMatchObject({ status: "succeeded", output: { outcome: "trashed" } });
        expect(trashRootOf(ctx.index.stored, fixture.noField)).toBe(fixture.noField);
        expect(yield* purge(ctx, [fixture.noField])).toMatchObject({
          status: "succeeded",
          output: { deleted: 1 },
        });
        expect(ctx.index.getNode(fixture.noField)).toBeUndefined();
      }),
  },
  {
    id: "trash-provenance-edit-refused",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx } = yield* openLockFixture(backend);
        const fixture = yield* aspectFixture(ctx);
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.trash",
            input: { id: fixture.prov },
            approved: true,
          }),
        );
        expect(trashProvenanceOf(ctx.index.getNode(fixture.prov))).toBeDefined();
        const before = yield* snapshotOf(ctx);
        const edited = yield* runInProcess(ctx, {
          id: "node.update",
          input: {
            id: fixture.prov,
            setProps: [{ field: SYSTEM_IDS.trashAtField, value: { t: "str", v: "2001-02-03" } }],
          },
        });
        expect(edited).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({
            rule: "kept",
            id: fixture.prov,
            part: "value",
            field: SYSTEM_IDS.trashAtField,
          }),
        });
        yield* expectUnchanged(ctx, before);
      }),
  },
  {
    id: "trash-provenance-holder-cycle",
    expect: { kind: "allowed", holder: "kitty" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx } = yield* openLockFixture(backend);
        const fixture = yield* aspectFixture(ctx);
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.trash",
            input: { id: fixture.prov },
            approved: true,
          }),
        );
        const trashed = present(ctx.index.getNode(fixture.prov), "trashed provisional node");
        expect(trashProvenanceOf(trashed)).toBeDefined();
        expect(trashed.props[SYSTEM_IDS.trashAtField]).toBeDefined();
        innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.kitty.restore",
            input: { id: fixture.prov },
            approved: true,
          }),
        );
        const restored = present(ctx.index.getNode(fixture.prov), "restored provisional node");
        expect(trashProvenanceOf(restored)).toBeUndefined();
        for (const field of TRASH_FIELDS) expect(restored.props[field], field).toBeUndefined();
      }),
  },
];
