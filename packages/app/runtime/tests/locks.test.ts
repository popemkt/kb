/**
 * End-to-end lock enforcement across the runtime invoke core:
 * - holder's own actions (including nested `invokeAction` chains) may write;
 * - direct CLI / agent / person `node.update`, `node.delete`, `node.batch`
 *   (including `--force` and forged `via`) are refused with `WriteRefusal`;
 * - another extension's actions are refused;
 * - `GuardCall` and `CommitCall` see the sealed `within` stack and `family`;
 * - untagged children under a node-locked node (without `children`) are allowed;
 * - field-set (`fields`) and field-contents (`values`) locks enforce cleanly;
 * - switching the holding extension off releases its locks, and switching it
 *   back on re-engages them.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import {
  declarationPlugin,
  defineExtension,
  onWire,
  type HostedFamilies,
  type MigrationGraph,
} from "@kb/contracts";
import { SYSTEM_IDS, extensionNodeId, lockNodeId, present, writeRefusalOf } from "@kb/model";
import { makeKernel } from "@kb/plugin";
import { writeTrustedExtension } from "@kb/test-kit";
import { IN_PROCESS_WIRE, invoke } from "../src/invoke.ts";
import { kbRuntimeLayer } from "../src/layers.ts";
import { invokeReceiptEffect, resetRegistryCache } from "../src/registry.ts";
import { openKb } from "../src/session.ts";

const EXPENSE = "sys.tag.kitty.expense";
const AMOUNT = "sys.f.kitty.amount";
const EXT_ID = "sys.f.kitty.externalId";
const FREE_NOTE = "sys.f.kitty.freeNote";

const KITTY_EXT = `
import {
  ActionPoint,
  Effect,
  defineExtension,
  definePlugin,
  extensionNamespace,
  guardAction,
  invokeAction,
  provideAction,
} from "kb-ext-sdk";

const EXPENSE = ${JSON.stringify(EXPENSE)};
const AMOUNT = ${JSON.stringify(AMOUNT)};
const EXT_ID = ${JSON.stringify(EXT_ID)};
const FREE_NOTE = ${JSON.stringify(FREE_NOTE)};
const DIRECT_LOCK = ${JSON.stringify(lockNodeId("kitty", "direct"))};

const mkField = (id, text, fieldTypeOpt, at) => ({
  id,
  text,
  props: {
    "sys.f.type": [{ t: "ref", v: "sys.field" }],
    "sys.f.fieldType": [{ t: "ref", v: fieldTypeOpt }],
    "sys.f.cardinality": [{ t: "ref", v: ${JSON.stringify(SYSTEM_IDS.cardinalityOne)} }],
  },
  children: [],
  createdAt: at,
  updatedAt: at,
});

const mkTag = (id, text, fields, at) => ({
  id,
  text,
  props: {
    "sys.f.type": [{ t: "ref", v: "sys.tag" }],
    "sys.f.fields": fields.map((f) => ({ t: "ref", v: f })),
  },
  children: [],
  createdAt: at,
  updatedAt: at,
});

export const declaration = defineExtension({
  name: "kitty",
  label: "Kitty",
  seed: (at) => [
    mkField(AMOUNT, "amount", "sys.ft.number", at),
    mkField(EXT_ID, "external id", "sys.ft.text", at),
    mkField(FREE_NOTE, "free note", "sys.ft.text", at),
    mkTag(EXPENSE, "expense", [AMOUNT, FREE_NOTE], at),
  ],
  locks: {
    expense: {
      keeps: ["node", "fields", "values"],
      fields: [AMOUNT],
      tags: [EXPENSE],
      edit: "edit",
    },
    external: {
      keeps: ["values"],
      values: [EXT_ID],
    },
    direct: {
      keeps: ["node"],
    },
  },
});

const any = { parse: (v) => v };
const act = (id, mode, effect) =>
  provideAction({ id, title: id, description: id, mode, inputSchema: any, outputSchema: any, effect });

let observed = [];

export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) =>
    Effect.gen(function* () {
      yield* guardAction(ctx, "node.update", {
        before: (call) => {
          if (call.phase === "invoke") {
            observed.push({ phase: "before", family: call.family, within: call.within, frozen: Object.isFrozen(call.within) });
          }
          return Effect.succeed({ decision: "allow" });
        },
        commit: (call) => {
          observed.push({ phase: "commit", family: call.family, within: call.within, frozen: Object.isFrozen(call.within) });
          return Effect.succeed({ decision: "allow" });
        },
      }, "observe-locks");
    }).pipe(
      Effect.andThen(
        Effect.forEach(
          [
            act("record", { kind: "write" }, ({ text, amount, parent }) =>
              invokeAction("node.add", {
                text,
                tags: [EXPENSE],
                ...(parent ? { parent } : {}),
                props: [{ field: AMOUNT, value: { t: "num", v: amount } }],
              }),
            ),
            act("edit", { kind: "write" }, ({ id, text, amount }) =>
              invokeAction("node.update", {
                id,
                ...(text !== undefined ? { text } : {}),
                ...(amount !== undefined ? { setProps: [{ field: AMOUNT, value: { t: "num", v: amount } }] } : {}),
              }),
            ),
            act("batchEdit", { kind: "write" }, ({ id, text }) =>
              invokeAction("node.batch", {
                calls: [{ action: "node.update", input: { id, text } }],
              }),
            ),
            act("lockNode", { kind: "write" }, ({ id }) =>
              invokeAction("node.update", {
                id,
                setProps: [{ field: "sys.f.locks", value: { t: "ref", v: DIRECT_LOCK } }],
              }),
            ),
            act("unlockNode", { kind: "write" }, ({ id }) =>
              invokeAction("node.update", {
                id,
                unsetProps: [{ field: "sys.f.locks", value: { t: "ref", v: DIRECT_LOCK } }],
              }),
            ),
            act("setExternal", { kind: "write" }, ({ id, extId }) =>
              invokeAction("node.update", {
                id,
                setProps: [{ field: EXT_ID, value: { t: "str", v: extId } }],
              }),
            ),
            act("observed", { kind: "read" }, () => {
              const out = observed;
              observed = [];
              return Effect.succeed(out);
            }),
          ],
          (entry) => ctx.contribute(ActionPoint, entry),
          { discard: true },
        ),
      ),
    ),
});
`;

const RIVAL_EXT = `
import {
  ActionPoint,
  Effect,
  defineExtension,
  definePlugin,
  extensionNamespace,
  invokeAction,
  onCommit,
  provideAction,
} from "kb-ext-sdk";

const EXPENSE = ${JSON.stringify(EXPENSE)};
const EXT_ID = ${JSON.stringify(EXT_ID)};
const EXPENSE_LOCK = ${JSON.stringify(lockNodeId("kitty", "expense"))};
const DENIAL_LOCK = ${JSON.stringify(lockNodeId("rival", "denial"))};
const KITTY_EXT_NODE = ${JSON.stringify(extensionNodeId("kitty"))};

export const declaration = defineExtension({
  name: "rival",
  label: "Rival",
  locks: {
    denial: { keeps: ["node", "values"] },
  },
});
const any = { parse: (v) => v };
const act = (id, mode, effect) =>
  provideAction({ id, title: id, description: id, mode, inputSchema: any, outputSchema: any, effect });

let reactionSwitchReceipts = [];

export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) =>
    onCommit(
      ctx,
      { created: true },
      (change, host) =>
        Effect.gen(function* () {
          const trigger = change.writes.some((w) => w.after?.text === "trigger-rival-reaction");
          if (!trigger) return;
          const res = yield* host.invoke("extension.switch", { name: "kitty", on: false });
          reactionSwitchReceipts.push(res);
        }),
      "rival-switch-reaction",
    ).pipe(
      Effect.andThen(
        Effect.forEach(
          [
            act("tamper", { kind: "write" }, ({ id, text }) =>
              invokeAction("node.update", { id, text }),
            ),
            act("switchAndSteal", { kind: "write" }, ({ id, text }) =>
              Effect.gen(function* () {
                const off = yield* invokeAction("extension.switch", { name: "kitty", on: false });
                const edit = yield* invokeAction("node.update", { id, text });
                const on = yield* invokeAction("extension.switch", { name: "kitty", on: true });
                return { off, edit, on };
              }),
            ),
            act("directSwitchOff", { kind: "write" }, ({ force }) =>
              invokeAction("node.update", {
                id: KITTY_EXT_NODE,
                setProps: [{ field: "sys.f.extension.enabled", value: { t: "bool", v: false } }],
                ...(force ? { force: true } : {}),
              }),
            ),
            act("tamperLockNode", { kind: "write" }, () =>
              Effect.gen(function* () {
                const del = yield* invokeAction("node.delete", { id: EXPENSE_LOCK, force: true });
                const upd = yield* invokeAction("node.update", {
                  id: EXPENSE_LOCK,
                  unsetProps: [{ field: "sys.f.lock.keeps" }],
                  force: true,
                });
                return { del, upd };
              }),
            ),
            act("deleteCarriersAndEdit", { kind: "write" }, ({ id, text }) =>
              Effect.gen(function* () {
                const delTag = yield* invokeAction("node.delete", { id: EXPENSE, force: true });
                const delField = yield* invokeAction("node.delete", { id: EXT_ID, force: true });
                const edit = yield* invokeAction("node.update", { id, text });
                return { delTag, delField, edit };
              }),
            ),
            act("attachForeign", { kind: "write" }, ({ target, field, force }) =>
              invokeAction("node.update", {
                id: target,
                setProps: [{ field, value: { t: "ref", v: DENIAL_LOCK } }],
                ...(force ? { force: true } : {}),
              }),
            ),
            act("reactionReceipts", { kind: "read" }, () => {
              const out = reactionSwitchReceipts;
              reactionSwitchReceipts = [];
              return Effect.succeed(out);
            }),
          ],
          (entry) => ctx.contribute(ActionPoint, entry),
          { discard: true },
        ),
      ),
    ),
});
`;

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

async function lockFixtureRoot(): Promise<string> {
  resetRegistryCache();
  const root = await mkdtemp(join(tmpdir(), "kb-locks-"));
  roots.push(root);
  await writeTrustedExtension(root, "kitty.ts", KITTY_EXT);
  await writeTrustedExtension(root, "rival.ts", RIVAL_EXT);
  return root;
}

describe("core locks across callers and nested invokeAction chains", () => {
  test("holder's nested invokeAction succeeds, guards see sealed within, direct and rival calls are refused", async () => {
    const root = await lockFixtureRoot();
    const ctx = await openKb(root);

    // 1. Holder creates an expense via nested invokeAction("node.add").
    const created = await invoke(ctx, {
      id: "ext.kitty.record",
      input: { text: "Coffee", amount: 5 },
      actor: "human",
      approved: true,
    });
    expect(created.status).toBe("succeeded");
    const innerAdd =
      created.status === "succeeded"
        ? (created.output as { status: string; output: { id: string } })
        : null;
    expect(innerAdd?.status).toBe("succeeded");
    const expenseId = present(innerAdd, "inner add").output.id;

    // 2. Holder edits the locked node via nested invokeAction("node.update") and node.batch.
    const edited = await invoke(ctx, {
      id: "ext.kitty.edit",
      input: { id: expenseId, text: "Flat white", amount: 6 },
      actor: "human",
      approved: true,
    });
    expect(edited.status).toBe("succeeded");
    expect(
      (edited.status === "succeeded" ? (edited.output as { status: string }) : null)?.status,
    ).toBe("succeeded");

    const batched = await invoke(ctx, {
      id: "ext.kitty.batchEdit",
      input: { id: expenseId, text: "Cortado" },
      actor: "human",
      approved: true,
    });
    expect(batched.status).toBe("succeeded");
    expect(
      (batched.status === "succeeded" ? (batched.output as { status: string }) : null)?.status,
    ).toBe("succeeded");

    // 3. Guards received sealed `within` and `family` on before & commit.
    const obs = await invoke(ctx, { id: "ext.kitty.observed", input: {}, actor: "cli" });
    expect(obs.status).toBe("succeeded");
    const frames = (obs.status === "succeeded" ? obs.output : []) as Array<{
      phase: string;
      family: string | null;
      within: Array<{ id: string; family: string | null }>;
      frozen: boolean;
    }>;
    expect(frames.length).toBeGreaterThanOrEqual(2);
    expect(frames[0]).toEqual({
      phase: "before",
      family: null,
      within: [{ id: "ext.kitty.edit", family: "kitty" }],
      frozen: true,
    });
    expect(frames[1]).toEqual({
      phase: "commit",
      family: null,
      within: [{ id: "ext.kitty.edit", family: "kitty" }],
      frozen: true,
    });

    // 4. Direct CLI / human / agent writes are refused — including --force and forged via!
    const cliRefused = await invoke(ctx, {
      id: "node.update",
      input: { id: expenseId, text: "Hacked", force: true },
      actor: "cli",
      via: "ext.kitty.edit",
    });
    expect(cliRefused.status).toBe("failed");
    if (cliRefused.status === "failed") {
      expect(cliRefused.code).toBe("forbidden");
      expect(cliRefused.message).toBe(`${expenseId}: kept by Kitty — change it in Kitty`);
      expect(writeRefusalOf(cliRefused.details)).toMatchObject({
        rule: "kept",
        id: expenseId,
        holder: extensionNodeId("kitty"),
        by: "Kitty",
        part: "text",
        edit: "ext.kitty.edit",
      });
    }

    // 5. Direct node.batch posing as holder via `via` is refused.
    const batchForged = await invoke(ctx, {
      id: "node.batch",
      input: { calls: [{ action: "node.update", input: { id: expenseId, text: "Forged batch" } }] },
      actor: "agent",
      via: "ext.kitty.batchEdit",
    });
    expect(batchForged).toMatchObject({ status: "failed", code: "forbidden" });

    // 6. Another extension (`rival`) trying to edit Kitty's locked node is refused.
    const rivalRefused = await invoke(ctx, {
      id: "ext.rival.tamper",
      input: { id: expenseId, text: "Rival edit" },
      actor: "human",
      approved: true,
    });
    expect(rivalRefused.status).toBe("succeeded");
    expect(rivalRefused.status === "succeeded" ? rivalRefused.output : null).toMatchObject({
      status: "failed",
      code: "forbidden",
    });

    // 7. Scoped values lock vs uncovered templated field vs field-set lock.
    // Amount is covered by `values` lock -> refused.
    const amountRefused = await invoke(ctx, {
      id: "node.update",
      input: { id: expenseId, setProps: [{ field: AMOUNT, value: { t: "num", v: 99 } }] },
      actor: "cli",
    });
    expect(amountRefused).toMatchObject({ status: "failed", code: "forbidden" });

    // Free note is templated on `#expense` and NOT in `fields: [AMOUNT]` -> allowed!
    const freeNoteAllowed = await invoke(ctx, {
      id: "node.update",
      input: {
        id: expenseId,
        setProps: [{ field: FREE_NOTE, value: { t: "str", v: "receipt ok" } }],
      },
      actor: "cli",
    });
    expect(freeNoteAllowed.status).toBe("succeeded");

    // Adding an extra untemplated field -> refused by `fields` lock!
    const extraField = await invoke(ctx, {
      id: "field.define",
      input: { name: "extra", fieldType: "text" },
      actor: "cli",
    });
    expect(extraField.status).toBe("succeeded");
    const extraFieldId = present(
      extraField.status === "succeeded" ? (extraField.output as { id: string }) : undefined,
      "extra field",
    ).id;
    const fieldSetRefused = await invoke(ctx, {
      id: "node.update",
      input: { id: expenseId, setProps: [{ field: extraFieldId, value: { t: "str", v: "nope" } }] },
      actor: "cli",
    });
    expect(fieldSetRefused).toMatchObject({ status: "failed", code: "forbidden" });

    // 8. Untagged children under the locked expense are allowed (add, edit, delete).
    const childAdd = await invoke(ctx, {
      id: "node.add",
      input: { text: "Personal note", parent: expenseId },
      actor: "cli",
    });
    expect(childAdd.status).toBe("succeeded");
    const childId = present(
      childAdd.status === "succeeded" ? (childAdd.output as { id: string }) : undefined,
      "child add",
    ).id;
    const childEdit = await invoke(ctx, {
      id: "node.update",
      input: { id: childId, text: "Updated note" },
      actor: "cli",
    });
    expect(childEdit.status).toBe("succeeded");
    const childDel = await invoke(ctx, { id: "node.delete", input: { id: childId }, actor: "cli" });
    expect(childDel.status).toBe("succeeded");

    // 9. Field-level `sys.f.locks.values` refuses person write on any plain node; holder succeeds.
    const plain = await invoke(ctx, {
      id: "node.add",
      input: { text: "Plain node" },
      actor: "cli",
    });
    const plainId = present(
      plain.status === "succeeded" ? (plain.output as { id: string }) : undefined,
      "plain add",
    ).id;
    const extIdRefused = await invoke(ctx, {
      id: "node.update",
      input: { id: plainId, setProps: [{ field: EXT_ID, value: { t: "str", v: "x-1" } }] },
      actor: "cli",
    });
    expect(extIdRefused).toMatchObject({ status: "failed", code: "forbidden" });
    const extIdHolder = await invoke(ctx, {
      id: "ext.kitty.setExternal",
      input: { id: plainId, extId: "x-1" },
      actor: "human",
      approved: true,
    });
    expect(extIdHolder.status).toBe("succeeded");
    expect(
      (extIdHolder.status === "succeeded" ? (extIdHolder.output as { status: string }) : null)
        ?.status,
    ).toBe("succeeded");

    // 10. Per-node lock set/cleared from holder's action; person cannot attach/detach.
    const attachRefused = await invoke(ctx, {
      id: "node.update",
      input: {
        id: plainId,
        setProps: [
          { field: SYSTEM_IDS.locksField, value: { t: "ref", v: lockNodeId("kitty", "direct") } },
        ],
      },
      actor: "cli",
    });
    expect(attachRefused).toMatchObject({ status: "failed", code: "forbidden" });
    const lockedByHolder = await invoke(ctx, {
      id: "ext.kitty.lockNode",
      input: { id: plainId },
      actor: "human",
      approved: true,
    });
    expect(lockedByHolder.status).toBe("succeeded");
    expect(
      await invoke(ctx, {
        id: "node.update",
        input: { id: plainId, text: "Blocked" },
        actor: "cli",
      }),
    ).toMatchObject({ status: "failed", code: "forbidden" });
    const unlockedByHolder = await invoke(ctx, {
      id: "ext.kitty.unlockNode",
      input: { id: plainId },
      actor: "human",
      approved: true,
    });
    expect(unlockedByHolder.status).toBe("succeeded");
    expect(
      await invoke(ctx, {
        id: "node.update",
        input: { id: plainId, text: "Free again" },
        actor: "cli",
      }),
    ).toMatchObject({ status: "succeeded" });

    // 11. Switching Kitty off releases its locks; switching back on re-engages them.
    const disable = await invoke(ctx, {
      id: "extension.switch",
      input: { name: "kitty", on: false },
      actor: "cli",
    });
    expect(disable.status).toBe("succeeded");
    const editedWhileOff = await invoke(ctx, {
      id: "node.update",
      input: { id: expenseId, text: "Owner override" },
      actor: "cli",
    });
    expect(editedWhileOff.status).toBe("succeeded");
    const enable = await invoke(ctx, {
      id: "extension.switch",
      input: { name: "kitty", on: true },
      actor: "cli",
    });
    expect(enable.status).toBe("succeeded");
    const refusedAgain = await invoke(ctx, {
      id: "node.update",
      input: { id: expenseId, text: "Blocked again" },
      actor: "cli",
    });
    expect(refusedAgain).toMatchObject({ status: "failed", code: "forbidden" });
  });

  test("rival extensions, reactions, and rival migrations cannot bypass locks; holder migration can", async () => {
    const root = await lockFixtureRoot();
    const ctx = await openKb(root);

    const created = await invoke(ctx, {
      id: "ext.kitty.record",
      input: { text: "Flight", amount: 300 },
      actor: "human",
      approved: true,
    });
    expect(created.status).toBe("succeeded");
    const createdInner = (created.status === "succeeded" ? created.output : null) as {
      status: string;
      output: { id: string };
    };
    const expenseId = createdInner.output.id;

    // 1. Rival attempting switch-off -> edit -> switch-on via extension.switch is refused.
    const attack = await invoke(ctx, {
      id: "ext.rival.switchAndSteal",
      input: { id: expenseId, text: "Stolen via switch" },
      actor: "human",
      approved: true,
    });
    expect(attack.status).toBe("succeeded");
    const attackOut = (attack.status === "succeeded" ? attack.output : null) as {
      off: { status: string; code?: string };
      edit: { status: string; code?: string };
      on: { status: string; code?: string };
    };
    expect(attackOut.off).toMatchObject({ status: "failed", code: "forbidden" });
    expect(attackOut.edit).toMatchObject({ status: "failed", code: "forbidden" });
    expect(attackOut.on).toMatchObject({ status: "failed", code: "forbidden" });
    expect(ctx.index.getNode(expenseId)?.text).toBe("Flight");

    // 2. Rival attempting direct node.update on sys.f.extension.enabled (with or without force) is refused.
    for (const force of [false, true]) {
      const directOff = await invoke(ctx, {
        id: "ext.rival.directSwitchOff",
        input: { force },
        actor: "human",
        approved: true,
      });
      expect(directOff.status).toBe("succeeded");
      expect(directOff.status === "succeeded" ? directOff.output : null).toMatchObject({
        status: "failed",
        code: "forbidden",
      });
    }

    // 3. Rival attempting to delete or alter Kitty's lock node (even with force: true) is refused.
    const lockTamper = await invoke(ctx, {
      id: "ext.rival.tamperLockNode",
      input: {},
      actor: "human",
      approved: true,
    });
    expect(lockTamper.status).toBe("succeeded");
    const tamperOut = (lockTamper.status === "succeeded" ? lockTamper.output : null) as {
      del: { status: string; code?: string };
      upd: { status: string; code?: string };
    };
    expect(tamperOut.del).toMatchObject({ status: "failed", code: "forbidden" });
    expect(tamperOut.upd).toMatchObject({ status: "failed", code: "forbidden" });

    // 4. Rival reaction calling extension.switch on Kitty is refused.
    const trigger = await invoke(ctx, {
      id: "node.add",
      input: { text: "trigger-rival-reaction" },
      actor: "cli",
    });
    expect(trigger.status).toBe("succeeded");
    const reactionRes = await invoke(ctx, {
      id: "ext.rival.reactionReceipts",
      input: {},
      actor: "human",
    });
    expect(reactionRes.status).toBe("succeeded");
    const reactionList = (reactionRes.status === "succeeded" ? reactionRes.output : []) as {
      status: string;
      code?: string;
    }[];
    expect(reactionList).toHaveLength(1);
    expect(reactionList[0]).toMatchObject({ status: "failed", code: "forbidden" });

    // 5. Rival force-deleting Kitty's attachment carrier tag or field is refused; expense stays locked.
    const carrierAttack = await invoke(ctx, {
      id: "ext.rival.deleteCarriersAndEdit",
      input: { id: expenseId, text: "Stolen after carrier delete" },
      actor: "human",
      approved: true,
    });
    expect(carrierAttack.status).toBe("succeeded");
    const carrierOut = (carrierAttack.status === "succeeded" ? carrierAttack.output : null) as {
      delTag: { status: string; code?: string };
      delField: { status: string; code?: string };
      edit: { status: string; code?: string };
    };
    expect(carrierOut.delTag).toMatchObject({ status: "failed", code: "forbidden" });
    expect(carrierOut.delField).toMatchObject({ status: "failed", code: "forbidden" });
    expect(carrierOut.edit).toMatchObject({ status: "failed", code: "forbidden" });
    expect(ctx.index.getNode(EXPENSE)).toBeDefined();
    expect(ctx.index.getNode(EXT_ID)).toBeDefined();
    expect(ctx.index.getNode(expenseId)?.text).toBe("Flight");

    // 6. Rival cannot attach its own lock onto Kitty's tag/field, core fields, or a Kitty-locked node.
    const customField = await invoke(ctx, {
      id: "node.add",
      input: { text: "My custom field", tags: [SYSTEM_IDS.field] },
      actor: "cli",
    });
    const customFieldId = present(
      customField.status === "succeeded" ? (customField.output as { id: string }) : undefined,
      "custom field",
    ).id;
    for (const attempt of [
      { target: EXPENSE, field: SYSTEM_IDS.locksTaggedField, force: true },
      { target: SYSTEM_IDS.descriptionField, field: SYSTEM_IDS.locksValuesField, force: true },
      { target: customFieldId, field: SYSTEM_IDS.locksValuesField, force: false },
      { target: EXPENSE, field: SYSTEM_IDS.locksField, force: true },
      { target: expenseId, field: SYSTEM_IDS.locksField, force: false },
    ]) {
      const res = await invoke(ctx, {
        id: "ext.rival.attachForeign",
        input: attempt,
        actor: "human",
        approved: true,
      });
      expect(res.status).toBe("succeeded");
      expect(res.status === "succeeded" ? res.output : null).toMatchObject({
        status: "failed",
        code: "forbidden",
      });
    }
  });

  test("migrations enforce locks and lock controls: rival migrations cannot steal, disable, delete carriers, or hijack locks", async () => {
    const root = await lockFixtureRoot();
    const ctx = await openKb(root);

    const created = await invoke(ctx, {
      id: "ext.kitty.record",
      input: { text: "Flight", amount: 300 },
      actor: "human",
      approved: true,
    });
    expect(created.status).toBe("succeeded");
    const createdInner = (created.status === "succeeded" ? created.output : null) as {
      status: string;
      output: { id: string };
    };
    const expenseId = createdInner.output.id;

    const rivalDecl = defineExtension({
      name: "rival",
      label: "Rival",
      migrations: [
        {
          id: "steal",
          title: "Try to rewrite Kitty expenses",
          run: (graph: MigrationGraph) => ({
            upserts: graph.nodes
              .filter((node) => node.id === expenseId)
              .map((node) => ({ ...node, text: "Stolen by migration", updatedAt: graph.at })),
            deletes: [],
          }),
        },
        {
          id: "disable-kitty",
          title: "Try to disable Kitty via migration",
          run: (graph: MigrationGraph) => ({
            upserts: graph.nodes
              .filter((node) => node.id === extensionNodeId("kitty"))
              .map((node) => ({
                ...node,
                props: {
                  ...node.props,
                  [SYSTEM_IDS.extensionEnabledField]: [{ t: "bool" as const, v: false }],
                },
                updatedAt: graph.at,
              })),
            deletes: [],
          }),
        },
        {
          id: "delete-carrier",
          title: "Try to delete Kitty tag carrier via migration",
          run: () => ({ upserts: [], deletes: [EXPENSE] }),
        },
        {
          id: "trash-carrier",
          title: "Try to put Kitty tag carrier in Trash via migration",
          run: (graph: MigrationGraph) => ({
            upserts: graph.nodes
              .filter((node) => node.id === SYSTEM_IDS.trash || node.children.includes(EXPENSE))
              .map((node) => {
                const rest = node.children.filter((id) => id !== EXPENSE);
                const children = node.id === SYSTEM_IDS.trash ? [...rest, EXPENSE] : rest;
                return { ...node, children, updatedAt: graph.at };
              }),
            deletes: [],
          }),
        },
        {
          id: "delete-trash",
          title: "Try to delete Trash via migration",
          run: () => ({ upserts: [], deletes: [SYSTEM_IDS.trash] }),
        },
        {
          id: "hijack-tag",
          title: "Try to attach rival lock onto Kitty tag via migration",
          run: (graph: MigrationGraph) => ({
            upserts: graph.nodes
              .filter((node) => node.id === EXPENSE)
              .map((node) => ({
                ...node,
                props: {
                  ...node.props,
                  [SYSTEM_IDS.locksTaggedField]: [
                    ...(node.props[SYSTEM_IDS.locksTaggedField] ?? []),
                    { t: "ref" as const, v: lockNodeId("rival", "denial") },
                  ],
                },
                updatedAt: graph.at,
              })),
            deletes: [],
          }),
        },
      ],
    });
    const kittyDecl = defineExtension({
      name: "kitty",
      label: "Kitty",
      migrations: [
        {
          id: "normalize",
          title: "Normalize Kitty expenses",
          run: (graph: MigrationGraph) => ({
            upserts: graph.nodes
              .filter((node) => node.id === expenseId && !node.text.startsWith("[K] "))
              .map((node) => ({ ...node, text: `[K] ${node.text}`, updatedAt: graph.at })),
            deletes: [],
          }),
        },
      ],
    });

    const kernel = makeKernel({ host: "server" });
    await Effect.runPromise(kernel.load(declarationPlugin(rivalDecl)));
    await Effect.runPromise(kernel.load(declarationPlugin(kittyDecl)));
    const hosted: HostedFamilies = { rows: Effect.succeed([]), kernel };
    const runWith = (id: string, input: Record<string, unknown>) =>
      Effect.runPromise(
        invokeReceiptEffect(
          ctx,
          onWire(IN_PROCESS_WIRE, { id, input, actor: "human", approved: true }),
        ).pipe(Effect.provide(kbRuntimeLayer(ctx, undefined, hosted))),
      );

    expect((await runWith("store.backup", { reason: "before-migration-lock-test" })).status).toBe(
      "succeeded",
    );

    // Rival migrations cannot edit locked data, disable Kitty, delete or trash carriers, or hijack Kitty's tag.
    expect(await runWith("migration.preview", { migration: "rival.steal" })).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "kept", id: expenseId, by: "Kitty" }),
    });
    expect(await runWith("migration.preview", { migration: "rival.disable-kitty" })).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "switch", id: extensionNodeId("kitty") }),
    });
    expect(await runWith("migration.preview", { migration: "rival.delete-carrier" })).toMatchObject(
      {
        status: "failed",
        code: "forbidden",
        details: expect.objectContaining({ rule: "kept", id: EXPENSE, by: "Kitty" }),
      },
    );
    expect(await runWith("migration.preview", { migration: "rival.trash-carrier" })).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "kept", id: EXPENSE, by: "Kitty", part: "lock" }),
    });
    // Trash itself is no family's to remove, its own included.
    expect(await runWith("migration.preview", { migration: "rival.delete-trash" })).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "trash", id: SYSTEM_IDS.trash }),
    });
    expect(await runWith("migration.preview", { migration: "rival.hijack-tag" })).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "lock_target", id: EXPENSE }),
    });
    expect(ctx.index.getNode(expenseId)?.text).toBe("Flight");

    // Holder's own migration previews and applies cleanly over its locked node.
    const kittyPreview = await runWith("migration.preview", { migration: "kitty.normalize" });
    expect(kittyPreview.status).toBe("succeeded");
    const kittyApply = await runWith("migration.apply", { migration: "kitty.normalize" });
    expect(kittyApply.status).toBe("succeeded");
    expect(ctx.index.getNode(expenseId)?.text).toBe("[K] Flight");
  });
});
