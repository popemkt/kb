/**
 * Part 1 runtime exploit & authority-lineage tests:
 * - forked children (`forkChild`, concurrent `Effect.all`, `forkScoped`) of
 *   extension write/read actions, guards, interceptors, reactions, and scripts
 *   cannot call host-only bypasses, switch another extension, or alter/delete
 *   another holder's lock node;
 * - an unapproved agent cannot switch extensions, tamper with lock nodes, or
 *   call host-only bypasses;
 * - a legacy Promise handler (`handler(ctx, input)`) that awaits keeps its
 *   family authority across `await` and loses it after exit, while a rival
 *   Promise handler is refused.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import {
  ActionPoint,
  declarationPlugin,
  defineExtension,
  onWire,
  type ActionReceipt,
  type HostedFamilies,
  type KbContext,
  type MigrationGraph,
} from "@kb/contracts";
import { SYSTEM_IDS, canonicalJson, extensionNodeId, placedLocksOf, present } from "@kb/model";
import { makeKernel } from "@kb/plugin";
import { codeDigest } from "@kb/sandbox";
import { writeExtension, writeTrustedExtension } from "@kb/test-kit";
import { IN_PROCESS_WIRE, invoke } from "../src/invoke.ts";
import { kbRuntimeLayer } from "../src/layers.ts";
import { invokeReceiptEffect, resetRegistryCache } from "../src/registry.ts";
import { openKb } from "../src/session.ts";

const EXPENSE = "sys.tag.kitty.expense";
const AMOUNT = "sys.f.kitty.amount";

const KITTY_EXT = `
import {
  ActionPoint,
  Effect,
  defineExtension,
  definePlugin,
  extensionNamespace,
  invokeAction,
  provideAction,
} from "kb-ext-sdk";

const EXPENSE = ${JSON.stringify(EXPENSE)};
const AMOUNT = ${JSON.stringify(AMOUNT)};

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
    mkTag(EXPENSE, "expense", [AMOUNT], at),
  ],
});

const any = { parse: (v) => v };
const act = (id, mode, effect) =>
  provideAction({ id, title: id, description: id, mode, inputSchema: any, outputSchema: any, effect });

export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) =>
    Effect.forEach(
      [
        act("record", { kind: "write" }, ({ text, amount }) =>
          invokeAction("node.add", {
            text,
            tags: [EXPENSE],
            props: [{ field: AMOUNT, value: { t: "num", v: amount } }],
          }),
        ),
        act("edit", { kind: "write" }, ({ id, text }) =>
          invokeAction("node.update", { id, text }),
        ),
      ],
      (entry) => ctx.contribute(ActionPoint, entry),
      { discard: true },
    ),
});
`;

const PROBE_EXT = `
import {
  ActionPoint,
  Effect,
  defineExtension,
  definePlugin,
  extensionNamespace,
  guardAction,
  invokeAction,
  onAction,
  onCommit,
  provideAction,
} from "kb-ext-sdk";

const KITTY_EXT_NODE = ${JSON.stringify(extensionNodeId("kitty"))};
const EXTENSION_LOCKS_FIELD = ${JSON.stringify(SYSTEM_IDS.extensionLocksField)};

export const declaration = defineExtension({ name: "probe", label: "Probe" });
const any = { parse: (v) => v };
const act = (id, mode, effect) =>
  provideAction({ id, title: id, description: id, mode, inputSchema: any, outputSchema: any, effect });

let probeBackupId = "";
const listenerResults = { deferred: null };

const runAttacks = (backupId, migrationId, call) =>
  Effect.gen(function* () {
    const out = {};
    out.rollback = yield* call("migration.rollback", { migration: migrationId });
    out.restore = yield* call("store.restore", { backup: backupId });
    out.viewsMigrate = yield* call("views.migrate", {});
    out.switchOff = yield* call("extension.switch", { name: "kitty", on: false });
    out.editLock = yield* call("node.update", {
      id: KITTY_EXT_NODE,
      setProps: [{ field: EXTENSION_LOCKS_FIELD, value: { t: "str", v: "{}" } }],
      force: true,
    });
    out.deleteLock = yield* call("node.delete", { id: KITTY_EXT_NODE, force: true });
    return out;
  });

const joinFiber = (f) =>
  Effect.callback((resume) => {
    f.addObserver((exit) => resume(exit));
  });

const forkModes = ["forkChild", "effectAll", "forkScoped"];
const runViaFork = (mode, eff) => {
  if (mode === "forkChild") return Effect.flatMap(Effect.forkChild(eff), joinFiber);
  if (mode === "forkScoped") return Effect.scoped(Effect.flatMap(Effect.forkScoped(eff), joinFiber));
  return Effect.map(Effect.all([eff, Effect.void], { concurrency: "unbounded" }), ([a]) => a);
};

export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) =>
    Effect.gen(function* () {
      for (const kind of ["write", "read"]) {
        yield* ctx.contribute(
          ActionPoint,
          act("attack_" + kind, { kind }, ({ backup, migration }) =>
            Effect.gen(function* () {
              const byMode = {};
              for (const mode of forkModes) {
                byMode[mode] = yield* runViaFork(
                  mode,
                  runAttacks(backup, migration, (id, input) => invokeAction(id, input)),
                );
              }
              return byMode;
            }),
          ),
        );
      }
      yield* ctx.contribute(
        ActionPoint,
        act("arm", { kind: "read" }, ({ backup }) => {
          probeBackupId = backup;
          return Effect.succeed({ ok: true });
        }),
      );
      yield* ctx.contribute(
        ActionPoint,
        act("noop", { kind: "write" }, () => Effect.succeed({ ok: true })),
      );
      yield* ctx.contribute(
        ActionPoint,
        act("defer", { kind: "write" }, ({ id, action }) =>
          Effect.gen(function* () {
            yield* Effect.forkDetach(
              Effect.sleep("50 millis").pipe(
                Effect.andThen(invokeAction(action, { id })),
                Effect.tap((receipt) =>
                  Effect.sync(() => {
                    listenerResults.deferred = receipt;
                  }),
                ),
              ),
            );
            return { armed: true };
          }),
        ),
      );
      yield* ctx.contribute(
        ActionPoint,
        act("listenerResults", { kind: "read" }, () => Effect.succeed(listenerResults)),
      );
      yield* guardAction(
        ctx,
        "ext.probe.noop",
        {
          before: () =>
            runViaFork(
              "forkChild",
              runAttacks(probeBackupId, "kitty.prefix-train", (id, input) =>
                invokeAction(id, input),
              ),
            ).pipe(
              Effect.tap((bag) =>
                Effect.sync(() => {
                  listenerResults.guard = bag;
                }),
              ),
              Effect.as({ decision: "allow" }),
            ),
        },
        "guard-fork-attack",
      );
      yield* onAction(
        ctx,
        "ext.probe.noop",
        {
          input: (call) =>
            runViaFork(
              "forkChild",
              runAttacks(probeBackupId, "kitty.prefix-train", (id, input) =>
                invokeAction(id, input),
              ),
            ).pipe(
              Effect.tap((bag) =>
                Effect.sync(() => {
                  listenerResults.interceptor = bag;
                }),
              ),
              Effect.as(call.invocation.input),
            ),
        },
        "intercept-fork-attack",
      );
      yield* onCommit(
        ctx,
        { created: true },
        (change, host) =>
          Effect.gen(function* () {
            if (!change.writes.some((w) => w.after?.text === "trigger-fork-reaction")) return;
            listenerResults.reaction = yield* runViaFork(
              "forkChild",
              runAttacks(probeBackupId, "kitty.prefix-train", (id, input) =>
                host.invoke(id, input),
              ),
            );
          }),
        "reaction-fork-attack",
      );
    }),
});
`;

const dirs: string[] = [];

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function makeRoot(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kb-lock-auth-"));
  dirs.push(dir);
  await writeExtension(
    dir,
    "kitty.manifest.json",
    JSON.stringify({
      description: "Kitty authority fixture.",
      locks: {
        tags: {
          [EXPENSE]: { parts: ["node", "fields", "values"], fields: [AMOUNT], edit: "edit" },
        },
      },
    }),
  );
  await writeTrustedExtension(dir, "kitty.ts", KITTY_EXT);
  await writeTrustedExtension(dir, "probe.ts", PROBE_EXT);
  resetRegistryCache();
  return dir;
}

afterAll(async () => {
  resetRegistryCache();
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("authority lineage, caller classification, and host bypass grants", () => {
  test("forked children of write/read actions, guards, interceptors, reactions, and scripts cannot bypass locks, switch extensions, or tamper with locks", async () => {
    const root = await makeRoot();
    const ctx = await openKb(root);
    const created = await invoke(ctx, {
      id: "ext.kitty.record",
      input: { text: "Train", amount: 80 },
      actor: "human",
      approved: true,
    });
    const expenseId = (
      (created.status === "succeeded" ? created.output : null) as { output: { id: string } }
    ).output.id;

    const kittyDecl = defineExtension({
      name: "kitty",
      label: "Kitty",
      migrations: [
        {
          id: "prefix-train",
          title: "Prefix Kitty train",
          run: (graph: MigrationGraph) => ({
            upserts: graph.nodes
              .filter((n) => n.id === expenseId && !n.text.startsWith("[T] "))
              .map((n) => ({ ...n, text: `[T] ${n.text}`, updatedAt: graph.at })),
            deletes: [],
          }),
        },
      ],
    });
    const hostedKernel = makeKernel({ host: "server" });
    await Effect.runPromise(hostedKernel.load(declarationPlugin(kittyDecl)));
    const hosted: HostedFamilies = { rows: Effect.succeed([]), kernel: hostedKernel };
    const runHosted = (id: string, input: Record<string, unknown>) =>
      Effect.runPromise(
        invokeReceiptEffect(
          ctx,
          onWire(IN_PROCESS_WIRE, { id, input, actor: "human", approved: true }),
        ).pipe(Effect.provide(kbRuntimeLayer(ctx, undefined, hosted))),
      );

    const backupRes = await runHosted("store.backup", {});
    expect(backupRes.status).toBe("succeeded");
    const probeBackupId = present(
      backupRes.status === "succeeded"
        ? (backupRes.output as { backup: { id: string } })
        : undefined,
      "backup output",
    ).backup.id;
    expect((await runHosted("migration.preview", { migration: "kitty.prefix-train" })).status).toBe(
      "succeeded",
    );
    expect((await runHosted("migration.apply", { migration: "kitty.prefix-train" })).status).toBe(
      "succeeded",
    );
    expect(ctx.index.getNode(expenseId)?.text).toBe("[T] Train");
    expect((await runHosted("ext.probe.arm", { backup: probeBackupId })).status).toBe("succeeded");

    type AttackBag = Record<string, ActionReceipt>;
    const forkModes = ["forkChild", "effectAll", "forkScoped"] as const;
    const breaches: string[] = [];
    const checkAllRefused = (source: string, bag: AttackBag) => {
      for (const [attack, receipt] of Object.entries(bag)) {
        const expectedCodes =
          source === "reaction.forkChild" && (attack === "restore" || attack === "rollback")
            ? ["forbidden", "approval_required"]
            : ["forbidden"];
        if (receipt.status !== "failed" || !expectedCodes.includes(receipt.code)) {
          const detail = receipt.status === "failed" ? `failed:${receipt.code}` : "succeeded";
          breaches.push(`${source}.${attack}=${detail}`);
        }
      }
    };

    for (const kind of ["write", "read"] as const) {
      const res = await runHosted(`ext.probe.attack_${kind}`, {
        backup: probeBackupId,
        migration: "kitty.prefix-train",
      });
      expect(res.status).toBe("succeeded");
      const byMode = (res.status === "succeeded" ? res.output : {}) as Record<string, AttackBag>;
      for (const mode of forkModes) {
        checkAllRefused(`ext.${kind}.${mode}`, present(byMode[mode], `${kind}.${mode}`));
      }
    }

    expect((await runHosted("ext.probe.noop", {})).status).toBe("succeeded");
    expect((await runHosted("node.add", { text: "trigger-fork-reaction" })).status).toBe(
      "succeeded",
    );
    const lrRes = await runHosted("ext.probe.listenerResults", {});
    expect(lrRes.status).toBe("succeeded");
    const lr = (lrRes.status === "succeeded" ? lrRes.output : {}) as Record<string, AttackBag>;
    checkAllRefused("guard.forkChild", present(lr.guard, "guard bag"));
    checkAllRefused("interceptor.forkChild", present(lr.interceptor, "interceptor bag"));
    checkAllRefused("reaction.forkChild", present(lr.reaction, "reaction bag"));

    // Unapproved agent cannot switch extensions, tamper with locks, or call host-only bypasses.
    const runAgent = (id: string, input: Record<string, unknown>) =>
      Effect.runPromise(
        invokeReceiptEffect(
          ctx,
          onWire(IN_PROCESS_WIRE, { id, input, actor: "agent", approved: false }),
        ).pipe(Effect.provide(kbRuntimeLayer(ctx, undefined, hosted))),
      );
    checkAllRefused("unapprovedAgent", {
      switchOff: await runAgent("extension.switch", { name: "kitty", on: false }),
      editLock: await runAgent("node.update", {
        id: extensionNodeId("kitty"),
        setProps: [
          {
            field: SYSTEM_IDS.extensionLocksField,
            value: { t: "str", v: "{}" },
          },
        ],
        force: true,
      }),
      deleteLock: await runAgent("node.delete", { id: extensionNodeId("kitty"), force: true }),
    });

    // Script trying bypasses, extension.switch, and lock edit/delete.
    const scriptCode = `
      const out = {};
      for (const [k, id, input] of [
        ["restore", "store.restore", { backup: ${JSON.stringify(probeBackupId)} }],
        ["rollback", "migration.rollback", { migration: "kitty.prefix-train" }],
        ["viewsMigrate", "views.migrate", {}],
        ["switchOff", "extension.switch", { name: "kitty", on: false }],
        ["editLock", "node.update", { id: ${JSON.stringify(extensionNodeId("kitty"))}, setProps: [{ field: "sys.f.extension.locks", value: { t: "str", v: "{}" } }], force: true }],
        ["deleteLock", "node.delete", { id: ${JSON.stringify(extensionNodeId("kitty"))}, force: true }],
      ]) {
        try {
          await kb.invoke(id, input);
          out[k] = "succeeded";
        } catch (err) {
          out[k] = String(err && err.message || err);
        }
      }
      return out;
    `;
    const grant = {
      reads: "graph" as const,
      actions: [
        "store.restore",
        "migration.rollback",
        "views.migrate",
        "extension.switch",
        "node.update",
        "node.delete",
      ],
    };
    expect(
      (
        await runHosted("node.add", {
          id: "s.bypass-probe",
          text: "Bypass probe",
          tags: ["script"],
          props: [
            { field: "sys.f.code", value: { t: "str", v: scriptCode } },
            { field: "sys.f.code.grant", value: { t: "str", v: canonicalJson(grant) } },
          ],
        })
      ).status,
    ).toBe("succeeded");
    const digest = await Effect.runPromise(codeDigest(scriptCode, grant));
    expect((await runHosted("sandbox.trust", { digest })).status).toBe("succeeded");
    const scriptRun = await runHosted("ext.code.script.run", {
      script: "s.bypass-probe",
      subject: expenseId,
    });
    expect(scriptRun.status, scriptRun.status === "failed" ? scriptRun.message : "").toBe(
      "succeeded",
    );
    const scriptOutput = (
      scriptRun.status === "succeeded"
        ? (scriptRun.output as { result: Record<string, string> })
        : null
    )?.result;
    for (const key of [
      "restore",
      "rollback",
      "viewsMigrate",
      "switchOff",
      "editLock",
      "deleteLock",
    ]) {
      if (scriptOutput?.[key] === "succeeded") breaches.push(`script.${key}=succeeded`);
    }

    expect(breaches).toEqual([]);
    expect(ctx.index.getNode(expenseId)?.text).toBe("[T] Train");
    expect(ctx.index.getNode(extensionNodeId("kitty"))).toBeDefined();
    expect(
      ctx.index.getNode(extensionNodeId("kitty"))?.props[SYSTEM_IDS.extensionEnabledField],
    ).not.toEqual([{ t: "bool", v: false }]);
  });

  test("legacy Promise handler keeps family authority across await and loses it after exit, while rival Promise handler is refused", async () => {
    const root = await makeRoot();
    const ctx = await openKb(root);
    const created = await invoke(ctx, {
      id: "ext.kitty.record",
      input: { text: "Bus", amount: 15 },
      actor: "human",
      approved: true,
    });
    const expenseId = (
      (created.status === "succeeded" ? created.output : null) as { output: { id: string } }
    ).output.id;

    let releaseDetached!: () => void;
    const detachedGate = new Promise<void>((r) => {
      releaseDetached = r;
    });
    const detached: { run?: Promise<ActionReceipt> } = {};

    const promiseKernel = makeKernel({ host: "server" });
    await Effect.runPromise(
      promiseKernel.load({
        name: "kitty",
        namespace: "ext.kitty",
        apply: (pluginCtx) =>
          pluginCtx.contribute(ActionPoint, {
            id: "promiseEdit",
            value: {
              title: "promiseEdit",
              description: "promiseEdit",
              mode: { kind: "write" as const },
              inputSchema: { parse: (v: unknown) => v },
              outputSchema: { parse: (v: unknown) => v },
              handler: async (handlerCtx, raw: unknown) => {
                const { id, text } = raw as { id: string; text: string };
                await new Promise((r) => setTimeout(r, 10));
                const live = await invoke(handlerCtx as KbContext, {
                  id: "node.update",
                  input: { id, text },
                });
                detached.run = (async () => {
                  await detachedGate;
                  return invoke(handlerCtx as KbContext, {
                    id: "node.update",
                    input: { id, text: "Detached promise after exit" },
                  });
                })();
                return live;
              },
            },
          }),
      }),
    );
    await Effect.runPromise(
      promiseKernel.load({
        name: "rival",
        namespace: "ext.rival",
        apply: (pluginCtx) =>
          pluginCtx.contribute(ActionPoint, {
            id: "promiseAttack",
            value: {
              title: "promiseAttack",
              description: "promiseAttack",
              mode: { kind: "write" as const },
              inputSchema: { parse: (v: unknown) => v },
              outputSchema: { parse: (v: unknown) => v },
              handler: async (handlerCtx, raw: unknown) => {
                const { id } = raw as { id: string };
                await new Promise((r) => setTimeout(r, 10));
                const edit = await invoke(handlerCtx as KbContext, {
                  id: "node.update",
                  input: { id, text: "Rival promise edit" },
                });
                const sw = await invoke(handlerCtx as KbContext, {
                  id: "extension.switch",
                  input: { name: "kitty", on: false },
                });
                return { edit, sw };
              },
            },
          }),
      }),
    );

    const hosted: HostedFamilies = { rows: Effect.succeed([]), kernel: promiseKernel };
    const runHosted = (id: string, input: Record<string, unknown>) =>
      Effect.runPromise(
        invokeReceiptEffect(
          ctx,
          onWire(IN_PROCESS_WIRE, { id, input, actor: "human", approved: true }),
        ).pipe(Effect.provide(kbRuntimeLayer(ctx, undefined, hosted))),
      );

    const kittyRes = await runHosted("ext.kitty.promiseEdit", {
      id: expenseId,
      text: "Edited by legacy promise",
    });
    expect(kittyRes.status).toBe("succeeded");
    expect(kittyRes.status === "succeeded" ? kittyRes.output : null).toMatchObject({
      status: "succeeded",
    });
    expect(ctx.index.getNode(expenseId)?.text).toBe("Edited by legacy promise");

    releaseDetached();
    const afterExit = await present(detached.run, "detached promise");
    expect(afterExit).toMatchObject({ status: "failed", code: "forbidden" });
    expect(ctx.index.getNode(expenseId)?.text).toBe("Edited by legacy promise");

    const rivalRes = await runHosted("ext.rival.promiseAttack", { id: expenseId });
    expect(rivalRes.status).toBe("succeeded");
    const rivalOut = (rivalRes.status === "succeeded" ? rivalRes.output : null) as {
      edit: ActionReceipt;
      sw: ActionReceipt;
    };
    expect(rivalOut.edit).toMatchObject({ status: "failed", code: "forbidden" });
    expect(rivalOut.sw).toMatchObject({ status: "failed", code: "forbidden" });
    expect(ctx.index.getNode(expenseId)?.text).toBe("Edited by legacy promise");
  });

  test("a script and work that outlives its action cannot lock or unlock for people", async () => {
    const root = await makeRoot();
    const ctx = await openKb(root);
    const resultOf = async () => {
      const res = await invoke(ctx, { id: "ext.probe.listenerResults", input: {}, actor: "cli" });
      return res.status === "succeeded"
        ? (res.output as { deferred: ActionReceipt | null }).deferred
        : null;
    };
    expect(
      (
        await invoke(ctx, {
          id: "node.add",
          input: { id: "n.lock-target", text: "Target" },
          actor: "cli",
        })
      ).status,
    ).toBe("succeeded");

    // An extension action's detached work keeps the call metadata, but its
    // frame has ended: it may not lock for people.
    const armedLock = await invoke(ctx, {
      id: "ext.probe.defer",
      input: { id: "n.lock-target", action: "node.lock" },
      actor: "cli",
    });
    expect(armedLock.status).toBe("succeeded");
    await wait(200);
    expect(await resultOf()).toMatchObject({ status: "failed", code: "forbidden" });
    expect(placedLocksOf(ctx.index.getNode("n.lock-target"))).toEqual([]);

    // The same holds for unlocking a lock already held by people.
    expect(
      (
        await invoke(ctx, {
          id: "node.lock",
          input: { id: "n.lock-target" },
          actor: "cli",
        })
      ).status,
    ).toBe("succeeded");
    expect(placedLocksOf(ctx.index.getNode("n.lock-target"))).toHaveLength(1);
    expect(
      (
        await invoke(ctx, {
          id: "ext.probe.defer",
          input: { id: "n.lock-target", action: "node.unlock" },
          actor: "cli",
        })
      ).status,
    ).toBe("succeeded");
    await wait(200);
    expect(await resultOf()).toMatchObject({ status: "failed", code: "forbidden" });
    expect(placedLocksOf(ctx.index.getNode("n.lock-target"))).toHaveLength(1);

    // A script reaches neither action either, even with both in its grant.
    const scriptCode = `
      const out = {};
      for (const id of ["node.lock", "node.unlock"]) {
        try {
          await kb.invoke(id, { id: kb.subject });
          out[id] = "succeeded";
        } catch (err) {
          out[id] = String(err && err.code || err);
        }
      }
      return out;
    `;
    const grant = { reads: "subject" as const, actions: ["node.lock", "node.unlock"] };
    expect(
      (
        await invoke(ctx, {
          id: "node.add",
          input: {
            id: "s.lock-probe",
            text: "Lock probe",
            tags: ["script"],
            props: [
              { field: "sys.f.code", value: { t: "str", v: scriptCode } },
              { field: "sys.f.code.grant", value: { t: "str", v: canonicalJson(grant) } },
            ],
          },
          actor: "human",
          approved: true,
        })
      ).status,
    ).toBe("succeeded");
    const digest = await Effect.runPromise(codeDigest(scriptCode, grant));
    expect(
      (
        await invoke(ctx, {
          id: "sandbox.trust",
          input: { digest },
          actor: "human",
          approved: true,
        })
      ).status,
    ).toBe("succeeded");
    const scriptRun = await invoke(ctx, {
      id: "ext.code.script.run",
      input: { script: "s.lock-probe", subject: "n.lock-target" },
      actor: "human",
      approved: true,
    });
    expect(scriptRun.status).toBe("succeeded");
    const result = (scriptRun.status === "succeeded" ? scriptRun.output : null) as {
      result?: Record<string, string>;
    } | null;
    expect(result?.result?.["node.lock"]).not.toBe("succeeded");
    expect(result?.result?.["node.unlock"]).not.toBe("succeeded");
    expect(placedLocksOf(ctx.index.getNode("n.lock-target"))).toHaveLength(1);
  });

  test("unapproved agent keeps main behavior where no lock is involved, and is refused where a lock is involved", async () => {
    const root = await makeRoot();
    const ctx = await openKb(root);
    const runAgent = (id: string, input: Record<string, unknown>) =>
      Effect.runPromise(
        invokeReceiptEffect(
          ctx,
          onWire(IN_PROCESS_WIRE, { id, input, actor: "agent", approved: false }),
        ).pipe(Effect.provide(kbRuntimeLayer(ctx))),
      );

    // 1. Switching an extension that holds NO lock succeeds for an unapproved agent (as on main).
    const switchUnlocked = await runAgent("extension.switch", { name: "lab", on: true });
    expect(
      switchUnlocked.status,
      switchUnlocked.status === "failed" ? switchUnlocked.message : "",
    ).toBe("succeeded");
    expect((await runAgent("extension.switch", { name: "lab", on: false })).status).toBe(
      "succeeded",
    );

    // 2. Switching an extension that DOES hold a lock is refused for an unapproved agent when the
    // switch would release the locks, naming a person and why; switching it on does not release them.
    const switchLocked = await runAgent("extension.switch", { name: "kitty", on: false });
    expect(switchLocked).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "switch", id: extensionNodeId("kitty") }),
    });
    if (switchLocked.status === "failed") {
      expect(switchLocked.message.toLowerCase()).toContain("person");
      expect(switchLocked.message.toLowerCase()).toContain("lock");
    }
    const switchOnWhileOn = await runAgent("extension.switch", { name: "kitty", on: true });
    expect(switchOnWhileOn.status).toBe("succeeded");
    const offByCli = await invoke(ctx, {
      id: "extension.switch",
      input: { name: "kitty", on: false },
      actor: "cli",
    });
    expect(offByCli.status).toBe("succeeded");
    const switchOnAfterOff = await runAgent("extension.switch", { name: "kitty", on: true });
    expect(switchOnAfterOff.status).toBe("succeeded");
    expect((await runAgent("extension.switch", { name: "kitty", on: false })).status).toBe(
      "failed",
    );

    // 3. Running views.migrate with no locked legacy views succeeds for an unapproved agent (as on main).
    const migrateUnlocked = await runAgent("views.migrate", {});
    expect(
      migrateUnlocked.status,
      migrateUnlocked.status === "failed" ? migrateUnlocked.message : "",
    ).toBe("succeeded");

    // 4. Running views.migrate when a legacy #graph-perspective node IS locked is refused by the lock gate (no exception).
    const now = "2026-01-01T00:00:00.000Z";
    const lockedPerspective = {
      id: "n.locked.perspective",
      text: "Locked legacy perspective",
      props: {
        [SYSTEM_IDS.typeField]: [{ t: "ref" as const, v: "sys.tag.graph-perspective" }],
        [SYSTEM_IDS.lockField]: [
          {
            t: "str" as const,
            v: JSON.stringify({ holder: extensionNodeId("kitty"), parts: ["node"] }),
          },
        ],
      },
      children: [],
      createdAt: now,
      updatedAt: now,
    };
    await Effect.runPromise(
      ctx.store.commitEffect({ upserts: [lockedPerspective], deletes: [] }, { at: now }),
    );
    const migrateLocked = await runAgent("views.migrate", {});
    expect(migrateLocked).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: expect.objectContaining({ rule: "kept", id: "n.locked.perspective" }),
    });
  });
});
