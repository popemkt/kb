/**
 * Lock-model write-path rows: declared, extension-placed, and person-placed
 * locks, for each of the four parts, across the commit gate and the delivery
 * surfaces. Split from the PR 1 contract so both files stay readable.
 */
import { expect } from "bun:test";
import { Effect } from "effect";
import { z } from "zod";
import type { ActionReceipt, ActionRequest } from "@kb/contracts";
import {
  declaredLocksOf,
  extensionNodeId,
  SYSTEM_IDS,
  TRASH_FIELDS,
  present,
  trashProvenanceOf,
  trashRootOf,
} from "@kb/model";
import {
  commitFixtureNodes,
  declareLockInStore,
  mkNode,
  dottedHolders,
  AMOUNT_FIELD,
  EXT_ID_FIELD,
  EXTRA_FIELD,
  FREE_NOTE_FIELD,
  PEOPLE,
  aspectFixture,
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
    id: "dotted-holder",
    expect: { kind: "refused" },
    run: (_surfaces, backend) =>
      Effect.gen(function* () {
        const ctx = yield* dottedHolders(backend);
        const id = extensionNodeId("review.family");
        expect(declaredLocksOf(ctx.index.getNode(id))).not.toBeNull();
        expect(declaredLocksOf(ctx.index.getNode(extensionNodeId("review")))).toBeNull();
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
        expect(deleted).toMatchObject({ status: "succeeded" });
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
