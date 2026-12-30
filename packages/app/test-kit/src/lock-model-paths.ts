/**
 * Lock-model write-path rows: declared, extension-placed, and person-placed
 * locks, for each of the four parts, across the commit gate and the delivery
 * surfaces. Split from the PR 1 contract so both files stay readable.
 */
import { lockRecords } from "@kb/bundled";
import type { ActionReceipt, ActionRequest } from "@kb/contracts";
import { extensionNodeId, SYSTEM_IDS, present, trashRootOf } from "@kb/model";
import { expect } from "bun:test";
import { Effect } from "effect";
import { z } from "zod";
import {
  commitFixtureNodes,
  declareLockInStore,
  mkNode,
  dottedHolders,
  AMOUNT_FIELD,
  EXPENSE_TAG,
  EXT_ID_FIELD,
  EXTRA_FIELD,
  FREE_NOTE_FIELD,
  PEOPLE,
  expectUnchanged,
  openLockFixture,
  runInProcess,
  snapshotOf,
  unwrapInner,
} from "./lock-write-path-fixtures.ts";
import type { WritePathRow } from "./lock-write-path-contract.ts";

const innerSucceeded = (outer: ActionReceipt): ActionReceipt => {
  expect(outer.status).toBe("succeeded");
  const inner = unwrapInner(outer);
  expect(inner.status).toBe("succeeded");
  return inner;
};

export const LOCK_MODEL_WRITE_PATHS: readonly WritePathRow[] = [
  {
    id: "replace-tag-extending-locked",
    expect: { kind: "refused" },
    run: (surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, root } = yield* openLockFixture(backend);
        const tag = mkNode("n.derived", "Derived", {
          [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
        });
        yield* commitFixtureNodes(ctx, [
          tag,
          mkNode("n.instance", "Instance", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag.id }] }),
        ]);
        const before = yield* snapshotOf(ctx);
        for (const deletes of [[], [tag.id]]) {
          const result = yield* Effect.promise(() =>
            surfaces.commitDirectClient(root, (nodes) => {
              const current = present(
                nodes.find((node) => node.id === tag.id),
                "tag",
              );
              return {
                deletes,
                upserts: [
                  {
                    ...current,
                    props: {
                      ...current.props,
                      [SYSTEM_IDS.extendsField]: [{ t: "ref", v: EXPENSE_TAG }],
                    },
                  },
                ],
              };
            }),
          );
          expect(result).toMatchObject({ ok: false, code: "forbidden" });
          yield* expectUnchanged(ctx, before);
        }
      }),
  },
  {
    id: "recreate-tag-extending-locked",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx } = yield* openLockFixture(backend);
        const reusedTag = "n.reused-tag";
        const victim = "n.reused-victim";
        const trash = ctx.index.getNode(SYSTEM_IDS.trash);
        yield* commitFixtureNodes(ctx, [
          ...(trash === undefined
            ? []
            : [
                {
                  ...trash,
                  props: {
                    ...trash.props,
                    [SYSTEM_IDS.trashEnabledField]: [{ t: "bool" as const, v: false }],
                  },
                },
              ]),
          mkNode(reusedTag, "Reused tag", {
            [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
          }),
          mkNode(victim, "Victim note", {
            [SYSTEM_IDS.typeField]: [{ t: "ref", v: reusedTag }],
          }),
        ]);
        expect(
          yield* runInProcess(ctx, {
            id: "node.delete",
            actor: "agent",
            input: { id: reusedTag },
          }),
        ).toMatchObject({ status: "succeeded" });
        const afterDelete = yield* snapshotOf(ctx);
        expect(
          yield* runInProcess(ctx, {
            id: "node.add",
            actor: "agent",
            input: {
              id: reusedTag,
              text: "Reused tag",
              props: [
                { field: SYSTEM_IDS.typeField, value: { t: "ref", v: SYSTEM_IDS.tag } },
                { field: SYSTEM_IDS.extendsField, value: { t: "ref", v: EXPENSE_TAG } },
              ],
            },
          }),
        ).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", id: victim, part: "lock" }),
        });
        yield* expectUnchanged(ctx, afterDelete);
      }),
  },
  {
    id: "strip-schema-kind-then-delete",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx } = yield* openLockFixture(backend);
        const subTag = "n.sub-expense";
        const taggedNote = "n.sub-expense-note";
        const fieldId = "f.strip-val";
        const valueNote = "n.strip-val-note";
        yield* commitFixtureNodes(ctx, [
          mkNode(subTag, "Sub expense", {
            [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
            [SYSTEM_IDS.extendsField]: [{ t: "ref", v: EXPENSE_TAG }],
          }),
          mkNode(taggedNote, "Sub expense note", {
            [SYSTEM_IDS.typeField]: [{ t: "ref", v: subTag }],
          }),
          mkNode(fieldId, "Strip val", {
            [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
          }),
          mkNode(valueNote, "Strip val note"),
        ]);
        expect(
          yield* runInProcess(ctx, {
            id: "node.lock",
            input: { id: valueNote, parts: ["values"], fields: [fieldId] },
          }),
        ).toMatchObject({ status: "succeeded" });
        const protectedBefore = {
          tagged: ctx.index.getNode(taggedNote),
          valued: ctx.index.getNode(valueNote),
        };
        for (const actor of ["human", "agent"] as const) {
          // Turn Trash off so delete removes the node directly instead of moving it to Trash.
          const trash = ctx.index.getNode(SYSTEM_IDS.trash);
          if (trash !== undefined) {
            yield* commitFixtureNodes(ctx, [
              {
                ...trash,
                props: {
                  ...trash.props,
                  [SYSTEM_IDS.trashEnabledField]: [{ t: "bool", v: false }],
                },
              },
            ]);
          }
          // Even if stripping #tag succeeds on an unlocked tag, deleting it must stay refused.
          yield* runInProcess(ctx, {
            id: "node.update",
            actor,
            input: {
              id: subTag,
              unsetProps: [{ field: SYSTEM_IDS.typeField, value: { t: "ref", v: SYSTEM_IDS.tag } }],
            },
          });
          expect(
            yield* runInProcess(ctx, { id: "node.delete", actor, input: { id: subTag } }),
          ).toMatchObject({
            status: "failed",
            code: "forbidden",
            details: expect.objectContaining({ rule: "kept", id: taggedNote }),
          });
          expect(
            yield* runInProcess(ctx, {
              id: "node.update",
              actor,
              input: { id: taggedNote, text: "Bypassed" },
            }),
          ).toMatchObject({ status: "failed", code: "forbidden" });
          // Stripping #field from a locked field is refused immediately, as is deleting it.
          expect(
            yield* runInProcess(ctx, {
              id: "node.update",
              actor,
              input: {
                id: fieldId,
                unsetProps: [
                  { field: SYSTEM_IDS.typeField, value: { t: "ref", v: SYSTEM_IDS.field } },
                ],
              },
            }),
          ).toMatchObject({
            status: "failed",
            code: "forbidden",
            details: expect.objectContaining({ rule: "kept", id: valueNote, field: fieldId }),
          });
          expect(
            yield* runInProcess(ctx, { id: "node.delete", actor, input: { id: fieldId } }),
          ).toMatchObject({
            status: "failed",
            code: "forbidden",
            details: expect.objectContaining({ rule: "kept", id: valueNote, field: fieldId }),
          });
        }
        expect(ctx.index.getNode(taggedNote)).toEqual(protectedBefore.tagged);
        expect(ctx.index.getNode(valueNote)).toEqual(protectedBefore.valued);
      }),
  },
  {
    id: "move-protected-root-under-parent",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, unlockedId } = yield* openLockFixture(backend);
        const topExpense = "n.top-expense";
        const topPerson = "n.top-person";
        yield* commitFixtureNodes(ctx, [
          mkNode(topExpense, "Top expense", {
            [SYSTEM_IDS.typeField]: [{ t: "ref", v: EXPENSE_TAG }],
          }),
        ]);
        expect(
          yield* runInProcess(ctx, {
            id: "node.add",
            input: { id: topPerson, text: "Top person", parent: null },
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(
          yield* runInProcess(ctx, {
            id: "node.lock",
            input: { id: topPerson, parts: ["node"] },
          }),
        ).toMatchObject({ status: "succeeded" });
        const before = yield* snapshotOf(ctx);
        for (const id of [topExpense, topPerson]) {
          expect(ctx.index.stored.parentOf(id)).toBeUndefined();
          const receipt = yield* runInProcess(ctx, {
            id: "node.update",
            input: { id, parent: unlockedId },
          });
          expect(receipt).toMatchObject({
            status: "failed",
            code: "forbidden",
            details: expect.objectContaining({ rule: "kept", id, part: "place" }),
          });
        }
        yield* expectUnchanged(ctx, before);
      }),
  },
  {
    id: "dotted-holder",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const ctx = yield* dottedHolders(backend);
        const id = extensionNodeId("review.family");
        expect(lockRecords.declared(ctx.index.getNode(id))).not.toBeNull();
        expect(lockRecords.declared(ctx.index.getNode(extensionNodeId("review")))).toBeNull();
        const moved = yield* runInProcess(ctx, {
          id: "node.update",
          actor: "agent",
          input: { id, parent: null, force: true },
        });
        expect(moved).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: { rule: "kept", id },
        });
        const created = innerSucceeded(
          yield* runInProcess(ctx, {
            id: "ext.review.family.record",
            input: { text: "Entry", amount: 5 },
            approved: true,
          }),
        );
        const noteId = z
          .object({ id: z.string() })
          .parse(created.status === "succeeded" ? created.output : null).id;
        expect(
          innerSucceeded(
            yield* runInProcess(ctx, {
              id: "ext.review.family.edit",
              input: { id: noteId, text: "Owner edit" },
              approved: true,
            }),
          ).status,
        ).toBe("succeeded");
        expect(
          unwrapInner(
            yield* runInProcess(ctx, {
              id: "ext.review.edit",
              input: { id: noteId, text: "Prefix rival" },
              approved: true,
            }),
          ),
        ).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: { rule: "kept", holder: id },
        });
      }),
  },
  {
    id: "declared-tag-transitions",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx } = yield* openLockFixture(backend);
        for (const part of ["values", "children", "fields"]) {
          const tag = "sys.tag.kitty." + part;
          const id = "n." + part;
          const type = { t: "ref" as const, v: tag };
          yield* declareLockInStore(ctx, extensionNodeId("kitty"), {
            tags: { [tag]: { parts: [part] } },
          });
          yield* commitFixtureNodes(ctx, [
            mkNode(tag, part, { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] }),
            mkNode(
              id,
              part,
              { [SYSTEM_IDS.typeField]: [type], [AMOUNT_FIELD]: [{ t: "num", v: 1 }] },
              [id + ".child"],
            ),
            mkNode(id + ".child", "Child"),
          ]);
          const input = { id, unsetProps: [{ field: SYSTEM_IDS.typeField, value: type }] };
          for (const actor of ["human", "agent"] as const) {
            expect(yield* runInProcess(ctx, { id: "node.update", actor, input })).toMatchObject({
              status: "failed",
              code: "forbidden",
              details: { rule: "kept", id },
            });
          }
          expect(
            unwrapInner(
              yield* runInProcess(ctx, { id: "ext.rival.changeTags", approved: true, input }),
            ),
          ).toMatchObject({ status: "failed", code: "forbidden", details: { rule: "kept", id } });
        }
      }),
  },
  {
    id: "declared-lock-parts-and-field-scope",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, expenseId, boardId } = yield* openLockFixture(backend);
        expect(
          yield* runInProcess(ctx, {
            id: "node.add",
            input: { id: "n.plain-field", text: "Plain" },
          }),
        ).toMatchObject({ status: "succeeded" });
        const before = yield* snapshotOf(ctx);
        const refused = (request: ActionRequest, id: string, part: string, field?: string) =>
          Effect.gen(function* () {
            const receipt = yield* runInProcess(ctx, request);
            expect(receipt).toMatchObject({
              status: "failed",
              code: "forbidden",
              details: expect.objectContaining({
                rule: "kept",
                id,
                part,
                ...(field === undefined ? {} : { field }),
              }),
            });
          });
        yield* refused(
          { id: "node.update", input: { id: expenseId, text: "Tampered" } },
          expenseId,
          "text",
        );
        yield* refused(
          { id: "node.update", input: { id: boardId, text: "Tampered" } },
          boardId,
          "text",
        );
        yield* refused(
          {
            id: "node.update",
            input: {
              id: expenseId,
              setProps: [{ field: AMOUNT_FIELD, value: { t: "num", v: 999 } }],
            },
          },
          expenseId,
          "value",
          AMOUNT_FIELD,
        );
        yield* refused(
          {
            id: "node.update",
            input: {
              id: expenseId,
              setProps: [{ field: EXTRA_FIELD, value: { t: "str", v: "x" } }],
            },
          },
          expenseId,
          "fields",
          EXTRA_FIELD,
        );
        yield* refused(
          {
            id: "node.add",
            input: { id: "n.declared.child", text: "Child", parent: boardId },
          },
          boardId,
          "children",
        );
        // A declared field's value is kept on every node, including a plain one.
        yield* refused(
          {
            id: "node.update",
            input: {
              id: "n.plain-field",
              setProps: [{ field: EXT_ID_FIELD, value: { t: "str", v: "gcal-1" } }],
            },
          },
          "n.plain-field",
          "value",
          EXT_ID_FIELD,
        );
        yield* expectUnchanged(ctx, before);
        // A templated slot fill and an extra child under an expense are allowed.
        expect(
          yield* runInProcess(ctx, {
            id: "node.update",
            input: {
              id: expenseId,
              setProps: [{ field: FREE_NOTE_FIELD, value: { t: "str", v: "note" } }],
            },
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(
          yield* runInProcess(ctx, {
            id: "node.add",
            input: { id: "n.expense.child", text: "Note under expense", parent: expenseId },
          }),
        ).toMatchObject({ status: "succeeded" });
        // The holder writes its declared field's value through its own action.
        expect(
          yield* runInProcess(ctx, {
            id: "ext.kitty.setExternal",
            input: { id: expenseId, extId: "x-1" },
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded" });
      }),
  },
  {
    id: "extension-placed-lock-parts",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, extPlacedId } = yield* openLockFixture(backend);
        const before = yield* snapshotOf(ctx);
        const cases: ReadonlyArray<readonly [ActionRequest, string, string?]> = [
          [{ id: "node.update", input: { id: extPlacedId, text: "Rival", force: true } }, "text"],
          [
            { id: "node.add", input: { id: "n.ext.child", text: "Child", parent: extPlacedId } },
            "children",
          ],
          [
            {
              id: "node.update",
              input: {
                id: extPlacedId,
                setProps: [{ field: EXTRA_FIELD, value: { t: "str", v: "x" } }],
              },
            },
            "fields",
            EXTRA_FIELD,
          ],
          [
            {
              id: "node.update",
              input: {
                id: extPlacedId,
                setProps: [{ field: AMOUNT_FIELD, value: { t: "num", v: 99 } }],
              },
            },
            "value",
            AMOUNT_FIELD,
          ],
        ];
        for (const [request, part, field] of cases) {
          expect(yield* runInProcess(ctx, request)).toMatchObject({
            status: "failed",
            code: "forbidden",
            details: expect.objectContaining({
              rule: "kept",
              id: extPlacedId,
              part,
              ...(field === undefined ? {} : { field }),
            }),
          });
        }
        yield* expectUnchanged(ctx, before);
        // The holder's own action edits it; a value outside the lock's scope is open.
        expect(
          yield* runInProcess(ctx, {
            id: "ext.kitty.edit",
            input: { id: extPlacedId, text: "Holder edit" },
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(
          yield* runInProcess(ctx, {
            id: "ext.kitty.unlockNode",
            input: { id: extPlacedId, parts: ["node", "children", "fields", "values"] },
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(
          yield* runInProcess(ctx, {
            id: "node.update",
            input: { id: extPlacedId, text: "Free again" },
          }),
        ).toMatchObject({ status: "succeeded" });
      }),
  },
  {
    id: "person-placed-lock-parts",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, personPlacedId } = yield* openLockFixture(backend);
        const before = yield* snapshotOf(ctx);
        const cases: ReadonlyArray<readonly [ActionRequest, string, string?]> = [
          [
            {
              id: "node.update",
              input: { id: personPlacedId, text: "Owner edit", force: true },
            },
            "text",
          ],
          [
            {
              id: "node.add",
              input: { id: "n.person.child", text: "Child", parent: personPlacedId },
            },
            "children",
          ],
          [
            {
              id: "node.update",
              input: {
                id: personPlacedId,
                setProps: [{ field: EXTRA_FIELD, value: { t: "str", v: "x" } }],
              },
            },
            "fields",
            EXTRA_FIELD,
          ],
          [
            {
              id: "node.update",
              input: {
                id: personPlacedId,
                setProps: [{ field: AMOUNT_FIELD, value: { t: "num", v: 99 } }],
              },
            },
            "value",
            AMOUNT_FIELD,
          ],
        ];
        for (const [request, part, field] of cases) {
          expect(yield* runInProcess(ctx, request)).toMatchObject({
            status: "failed",
            code: "forbidden",
            details: expect.objectContaining({
              rule: "kept",
              id: personPlacedId,
              part,
              holder: PEOPLE,
              ...(field === undefined ? {} : { field }),
            }),
          });
        }
        yield* expectUnchanged(ctx, before);
        // Another extension cannot release the person's lock.
        expect(
          yield* runInProcess(ctx, {
            id: "ext.rival.unlockNode",
            input: { id: personPlacedId },
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded", output: { status: "failed", code: "forbidden" } });
        // The person releases it and edits freely again.
        expect(
          yield* runInProcess(ctx, { id: "node.unlock", input: { id: personPlacedId } }),
        ).toMatchObject({ status: "succeeded" });
        expect(
          yield* runInProcess(ctx, {
            id: "node.update",
            input: { id: personPlacedId, text: "Free again" },
          }),
        ).toMatchObject({ status: "succeeded" });
      }),
  },
  {
    id: "placed-locks-on-delivery-surfaces",
    expect: { kind: "refused" },
    run: (surfaces, backend) =>
      Effect.gen(function* () {
        const { root, ctx, extPlacedId, personPlacedId } = yield* openLockFixture(backend);
        const before = yield* snapshotOf(ctx);
        const cli = yield* Effect.promise(() =>
          surfaces.invokeCli(root, {
            id: "node.update",
            input: { id: personPlacedId, text: "CLI edit" },
          }),
        );
        expect(cli).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", id: personPlacedId, part: "text" }),
        });
        const http = yield* Effect.promise(() =>
          surfaces.invokeHttp(root, {
            id: "node.update",
            input: { id: extPlacedId, text: "HTTP edit" },
          }),
        );
        expect(http).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", id: extPlacedId, part: "text" }),
        });
        const mcp = yield* Effect.promise(() =>
          surfaces.invokeMcp(root, "node_update", { id: personPlacedId, text: "MCP edit" }),
        );
        expect(mcp).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", id: personPlacedId, part: "text" }),
        });
        const direct = yield* Effect.promise(() =>
          surfaces.commitDirectClient(root, (nodes) => {
            const target = present(
              nodes.find((node) => node.id === extPlacedId),
              "extension locked node",
            );
            return { upserts: [{ ...target, text: "Direct edit" }], deletes: [] };
          }),
        );
        expect(direct).toMatchObject({ ok: false, code: "forbidden" });
        yield* expectUnchanged(ctx, before);
      }),
  },
  {
    id: "person-unlock-in-trash",
    expect: { kind: "allowed", holder: "people" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, unlockedId } = yield* openLockFixture(backend);
        expect(
          yield* runInProcess(ctx, {
            id: "node.update",
            input: { id: unlockedId, parent: SYSTEM_IDS.trash },
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(trashRootOf(ctx.index.stored, unlockedId)).toBe(unlockedId);
        expect(
          yield* runInProcess(ctx, {
            id: "node.lock",
            input: {
              id: unlockedId,
              parts: ["node", "children", "fields", "values"],
              fields: [AMOUNT_FIELD],
            },
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(
          yield* runInProcess(ctx, {
            id: "node.update",
            input: { id: unlockedId, text: "Locked in Trash" },
          }),
        ).toMatchObject({ status: "failed", code: "forbidden" });
        expect(
          yield* runInProcess(ctx, {
            id: "node.restore",
            input: { id: unlockedId },
          }),
        ).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", id: unlockedId, part: "place" }),
        });
        expect(
          yield* runInProcess(ctx, { id: "node.unlock", input: { id: unlockedId } }),
        ).toMatchObject({ status: "succeeded" });
        expect(
          yield* runInProcess(ctx, { id: "node.restore", input: { id: unlockedId } }),
        ).toMatchObject({ status: "succeeded" });
        expect(trashRootOf(ctx.index.stored, unlockedId)).toBeUndefined();
      }),
  },
  {
    id: "placed-locks-refuse-trash",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, extPlacedId, personPlacedId } = yield* openLockFixture(backend);
        const before = yield* snapshotOf(ctx);
        for (const id of [extPlacedId, personPlacedId]) {
          expect(
            yield* runInProcess(ctx, {
              id: "node.update",
              input: { id, parent: SYSTEM_IDS.trash },
            }),
          ).toMatchObject({
            status: "failed",
            code: "forbidden",
            details: expect.objectContaining({ rule: "kept", id, part: "delete" }),
          });
        }
        yield* expectUnchanged(ctx, before);
      }),
  },
  {
    id: "extension-uninstall",
    expect: { kind: "allowed", holder: "people" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, expenseId, extPlacedId } = yield* openLockFixture(backend);
        const input = { name: "kitty" };
        const pre = yield* runInProcess(ctx, { id: "extension.remove.preview", input });
        const { confirm } = z
          .object({ confirm: z.string() })
          .parse(pre.status === "succeeded" ? pre.output : null);
        const request = { id: "extension.remove.delete", input: { ...input, confirm } };
        expect(
          yield* runInProcess(ctx, { ...request, actor: "agent", approved: false }),
        ).toMatchObject({ code: "approval_required" });
        expect(yield* runInProcess(ctx, { ...request, approved: true })).toMatchObject({
          status: "succeeded",
        });
        expect(!ctx.index.getNode(expenseId) || ctx.index.trashed.has(expenseId)).toBe(true);
        expect(
          yield* runInProcess(ctx, { id: "node.delete", input: { id: extPlacedId, force: true } }),
        ).toMatchObject({ code: "forbidden" });
      }),
  },
  {
    id: "extension-lock-release-and-adopt",
    expect: { kind: "allowed", holder: "people" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const { ctx, expenseId } = yield* openLockFixture(backend);
        // Raw write to sys.f.extension.lockRelease is refused even with --force.
        expect(
          yield* runInProcess(ctx, {
            id: "node.update",
            input: {
              id: extensionNodeId("kitty"),
              force: true,
              setProps: [
                {
                  field: lockRecords.ids.extensionLockReleaseField,
                  value: {
                    t: "str",
                    v: JSON.stringify({ at: "2026-01-01T00:00:00.000Z", count: 1 }),
                  },
                },
              ],
            },
          }),
        ).toMatchObject({ status: "failed", code: "forbidden" });
        // Unapproved agent needs approval; rival extension is refused.
        expect(
          yield* runInProcess(ctx, {
            id: "lock.release",
            actor: "agent",
            approved: false,
            input: { holder: "kitty" },
          }),
        ).toMatchObject({ status: "failed", code: "approval_required" });
        expect(
          unwrapInner(
            yield* runInProcess(ctx, {
              id: "ext.rival.releaseBypass",
              input: { holder: "kitty" },
              approved: true,
            }),
          ),
        ).toMatchObject({ status: "failed", code: "forbidden" });
        // Person releases Kitty, edits expense freely, then adopts back.
        expect(
          yield* runInProcess(ctx, {
            id: "lock.release",
            approved: true,
            input: { holder: "kitty" },
          }),
        ).toMatchObject({ status: "succeeded", output: { released: true } });
        expect(
          yield* runInProcess(ctx, {
            id: "node.update",
            input: { id: expenseId, text: "Edited after release" },
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(
          unwrapInner(
            yield* runInProcess(ctx, {
              id: "ext.rival.adoptBypass",
              input: { holder: "kitty" },
              approved: true,
            }),
          ),
        ).toMatchObject({ status: "failed", code: "forbidden" });
        expect(
          yield* runInProcess(ctx, {
            id: "lock.adopt",
            approved: true,
            input: { holder: "kitty" },
          }),
        ).toMatchObject({ status: "succeeded", output: { adopted: true } });
        expect(
          yield* runInProcess(ctx, {
            id: "node.update",
            input: { id: expenseId, text: "Blocked after adopt" },
          }),
        ).toMatchObject({ status: "failed", code: "forbidden" });
      }),
  },
];
