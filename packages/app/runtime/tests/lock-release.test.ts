import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import {
  SYSTEM_IDS,
  canonicalJson,
  creationOf,
  declaredLocksOf,
  extensionNodeId,
  mergeNodeSets,
  parseDay,
  placedLocksOf,
  present,
  type KbNode,
} from "@kb/model";
import { codeDigest } from "@kb/sandbox";
import { writeExtension, writeTrustedExtension } from "@kb/test-kit";
import { invoke } from "../src/invoke.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { resetRegistryCache } from "../src/registry.ts";
import { openKb } from "../src/session.ts";
import { STORE_BACKENDS, createStore, type StoreBackend } from "../src/store-selection.ts";

const KITTY = extensionNodeId("kitty");
const EXPENSE = "sys.tag.kitty.expense";
const BUDGET = "sys.tag.kitty.budget";
const AMOUNT = "sys.f.kitty.amount";
const EXT_ID = "sys.f.kitty.externalId";
const TODAY = present(parseDay("2026-12-30"), "today");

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
const BUDGET = ${JSON.stringify(BUDGET)};
const AMOUNT = ${JSON.stringify(AMOUNT)};
const EXT_ID = ${JSON.stringify(EXT_ID)};

const mkField = (id, text, fieldTypeOpt, at) => ({
  id,
  text,
  props: {
    "sys.f.type": [{ t: "ref", v: "sys.field" }],
    "sys.f.fieldType": [{ t: "ref", v: fieldTypeOpt }],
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
    mkTag(EXPENSE, "expense", [AMOUNT], at),
    mkTag(BUDGET, "budget", [AMOUNT], at),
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
        act("record", { kind: "write" }, ({ id, text, amount }) =>
          invokeAction("node.add", {
            ...(id ? { id } : {}),
            text,
            tags: [EXPENSE],
            props: [{ field: AMOUNT, value: { t: "num", v: amount } }],
          }),
        ),
        act("edit", { kind: "write" }, ({ id, text }) =>
          invokeAction("node.update", { id, text }),
        ),
        act("lockNode", { kind: "write" }, ({ id }) => invokeAction("node.lock", { id })),
        act("tryRelease", { kind: "write" }, ({ holder }) =>
          invokeAction("lock.release", { holder }),
        ),
        act("tryAdopt", { kind: "write" }, ({ holder }) =>
          invokeAction("lock.adopt", { holder }),
        ),
        act("reviewAdopt", { kind: "read" }, ({ changed, added, gone }) =>
          Effect.gen(function* () {
            const problems = [];
            for (const id of [...changed, ...added]) {
              const res = yield* invokeAction("node.get", { id, depth: 0 });
              const n = res.status === "succeeded" ? res.output.node : null;
              const amt = n?.props[AMOUNT]?.[0]?.v;
              if (typeof amt !== "number" || amt < 0) {
                problems.push({ id, message: "negative or missing amount" });
              }
            }
            if (gone > 0) {
              problems.push({ id: ${JSON.stringify(KITTY)}, message: String(gone) + " note(s) gone" });
            }
            return { problems };
          }),
        ),
      ],
      (entry) => ctx.contribute(ActionPoint, entry),
      { discard: true },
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

export const declaration = defineExtension({ name: "rival", label: "Rival" });
const any = { parse: (v) => v };
const act = (id, mode, effect) =>
  provideAction({ id, title: id, description: id, mode, inputSchema: any, outputSchema: any, effect });

let reactionResults = [];

export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) =>
    onCommit(
      ctx,
      { created: true },
      (change, host) =>
        Effect.gen(function* () {
          if (!change.writes.some((w) => w.after?.text === "trigger-release-reaction")) return;
          reactionResults.push(yield* host.invoke("lock.release", { holder: "kitty" }));
        }),
      "rival-release-reaction",
    ).pipe(
      Effect.andThen(
        Effect.forEach(
          [
            act("tryRelease", { kind: "write" }, ({ holder }) =>
              invokeAction("lock.release", { holder }),
            ),
            act("reactionResults", { kind: "read" }, () => {
              const out = reactionResults;
              reactionResults = [];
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

const dirs: string[] = [];
afterEach(async () => {
  resetRegistryCache();
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const tick = () => new Promise<void>((r) => setTimeout(r, 5));

async function makeStore(
  backend: StoreBackend,
  manifest: Record<string, unknown> = {
    description: "Kitty",
    locks: {
      tags: { [EXPENSE]: { parts: ["node", "values"], fields: [AMOUNT], edit: "edit" } },
      fields: { [EXT_ID]: {} },
      adopt: "reviewAdopt",
    },
  },
) {
  resetRegistryCache();
  const root = await mkdtemp(join(tmpdir(), `kb-lock-release-${backend}-`));
  dirs.push(root);
  await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
  await writeExtension(root, "kitty.manifest.json", JSON.stringify(manifest));
  await writeTrustedExtension(root, "kitty.ts", KITTY_EXT);
  await writeTrustedExtension(root, "rival.ts", RIVAL_EXT);
  const ctx = await openKb(root);
  for (const [id, input] of [
    ["ext.kitty.record", { id: "n.exp1", text: "Coffee", amount: 5 }],
    ["ext.kitty.record", { id: "n.exp2", text: "Lunch", amount: 12 }],
    ["node.add", { id: "n.placed", text: "Placed" }],
    ["ext.kitty.lockNode", { id: "n.placed" }],
    ["node.add", { id: "n.mine", text: "Mine" }],
    ["node.lock", { id: "n.mine" }],
  ] as const) {
    expect(await invoke(ctx, { id, input, actor: "human", approved: true })).toMatchObject({
      status: "succeeded",
    });
  }
  return { root, ctx };
}

type Session = Awaited<ReturnType<typeof openKb>>;
const confirm = (ctx: Session, id: "lock.adopt" | "lock.release", holder = "kitty") =>
  invoke(ctx, { id, input: { holder }, actor: "human", approved: true });
const edit = (ctx: Session, id: string, text: string) =>
  invoke(ctx, { id: "node.update", input: { id, text }, actor: "cli" });
const review = (ctx: Session) =>
  invoke(ctx, { id: "lock.adopt.preview", input: { holder: "kitty" }, actor: "cli" });

for (const backend of STORE_BACKENDS) {
  describe(`lock release & adopt (${backend})`, () => {
    test("off keeps data protected with count + release step; agent can switch off/on; re-enable without release works", async () => {
      const { ctx } = await makeStore(backend);
      try {
        expect(
          await invoke(ctx, { id: "extension.impact", input: { name: "kitty", on: false } }),
        ).toMatchObject({
          status: "succeeded",
          output: {
            locks: { protected: { notes: 3, tags: [EXPENSE], fields: [EXT_ID], placed: 1 } },
          },
        });
        const off = await invoke(ctx, {
          id: "extension.switch",
          input: { name: "kitty", on: false },
          actor: "agent",
          approved: false,
        });
        expect(off).toMatchObject({
          status: "succeeded",
          output: {
            name: "kitty",
            on: false,
            locks: { protected: { notes: 3 } },
          },
        });
        // Data stays protected while off, and refusal says off + both ways out.
        const refused = await edit(ctx, "n.exp1", "Tampered");
        expect(refused).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ rule: "kept", holder: KITTY, holderState: "off" }),
        });
        if (refused.status === "failed") {
          expect(refused.message).toContain("off");
          expect(refused.message).toContain("kb ext release kitty");
        }

        expect(
          await invoke(ctx, {
            id: "extension.switch",
            input: { name: "kitty", on: true },
            actor: "agent",
            approved: false,
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(
          await invoke(ctx, {
            id: "ext.kitty.edit",
            input: { id: "n.exp1", text: "Espresso" },
            actor: "human",
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded", output: { status: "succeeded" } });
      } finally {
        await Effect.runPromise(ctx.store.closeEffect);
      }
    });

    test("adoption reviews edits since release independently of who made them", async () => {
      const { ctx } = await makeStore(backend);
      const record = (id: string) => creationOf(ctx.index.getNode(id));
      const own = { by: KITTY, changed: false };
      try {
        expect(record("n.exp1")).toEqual(own);
        expect(record("n.exp2")).toEqual(own);
        await tick();
        expect(await confirm(ctx, "lock.release")).toMatchObject({ output: { released: true } });
        expect(record(KITTY)).toBeNull();
        expect(record("n.exp1")).toEqual(own);
        expect(await review(ctx)).toMatchObject({ output: { changed: [], added: [], gone: 0 } });

        await tick();
        expect(
          await invoke(ctx, {
            id: "ext.kitty.edit",
            input: { id: "n.exp1", text: "Edited by Kitty" },
            actor: "human",
            approved: true,
          }),
        ).toMatchObject({ output: { status: "succeeded" } });
        expect(await edit(ctx, "n.exp2", "Edited by a person")).toMatchObject({
          status: "succeeded",
        });
        expect(await review(ctx)).toMatchObject({
          output: { changed: [{ id: "n.exp1" }, { id: "n.exp2" }], added: [], gone: 0 },
        });
        expect(await confirm(ctx, "lock.adopt")).toMatchObject({ output: { adopted: true } });
        expect(record(KITTY)).toBeNull();
        expect(record("n.exp1")).toEqual(own);
        expect(record("n.exp2")).toEqual({ by: KITTY, changed: true });
      } finally {
        await Effect.runPromise(ctx.store.closeEffect);
      }
    });

    test("release preview + release + turn on stays free + adopt with problems + person locks untouched", async () => {
      const { ctx } = await makeStore(backend);
      try {
        const preview = await invoke(ctx, {
          id: "lock.release.preview",
          input: { holder: "kitty" },
          actor: "cli",
        });
        expect(preview).toMatchObject({
          status: "succeeded",
          output: {
            holder: KITTY,
            scope: "all",
            counts: { notes: 3, tags: [EXPENSE], fields: [EXT_ID], placed: 1 },
          },
        });
        await tick();
        const released = await confirm(ctx, "lock.release");
        expect(released).toMatchObject({
          status: "succeeded",
          output: { holder: KITTY, released: true },
        });

        expect(await edit(ctx, "n.mine", "Still locked")).toMatchObject({
          status: "failed",
          code: "forbidden",
        });
        // Kitty's notes are free; data itself was not touched by release.
        expect(ctx.index.getNode("n.exp1")?.text).toBe("Coffee");
        await tick();
        expect(
          await invoke(ctx, {
            id: "node.update",
            input: {
              id: "n.exp1",
              text: "Coffee edited",
              unsetProps: [{ field: AMOUNT }],
              setProps: [{ field: AMOUNT, value: { t: "num", v: -5 } }],
            },
            actor: "cli",
          }),
        ).toMatchObject({ status: "succeeded" });
        // Delete one expense (turn Trash off to permanently delete) and add a new one.
        expect(
          await invoke(ctx, {
            id: "node.update",
            input: {
              id: extensionNodeId("core"),
              setProps: [{ field: SYSTEM_IDS.trashEnabledField, value: { t: "bool", v: false } }],
            },
            actor: "human",
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(
          await invoke(ctx, { id: "node.delete", input: { id: "n.exp2" }, actor: "cli" }),
        ).toMatchObject({ status: "succeeded" });
        expect(
          await invoke(ctx, {
            id: "node.add",
            input: { id: "n.exp3", text: "New expense", tags: [EXPENSE] },
            actor: "cli",
          }),
        ).toMatchObject({ status: "succeeded" });
        // Turning off and back on after release keeps data free.
        await invoke(ctx, {
          id: "extension.switch",
          input: { name: "kitty", on: false },
          actor: "cli",
        });
        const onAgain = await invoke(ctx, {
          id: "extension.switch",
          input: { name: "kitty", on: true },
          actor: "cli",
        });
        expect(onAgain).toMatchObject({
          status: "succeeded",
          output: { locks: { releasedAt: expect.any(String) } },
        });
        expect(await edit(ctx, "n.placed", "Free still")).toMatchObject({ status: "succeeded" });

        // Adopt preview lists changed, added, gone, and runs Kitty's read-only adopt action.
        const adoptPreview = await review(ctx);
        expect(adoptPreview).toMatchObject({
          status: "succeeded",
          output: {
            holder: KITTY,
            releasedAt: expect.any(String),
            gone: 1,
            changed: expect.arrayContaining([
              expect.objectContaining({ id: "n.exp1" }),
              expect.objectContaining({ id: "n.placed" }),
            ]),
            added: [expect.objectContaining({ id: "n.exp3" })],
            review: {
              status: "ok",
              action: "ext.kitty.reviewAdopt",
              problems: expect.arrayContaining([
                expect.objectContaining({ id: "n.exp1" }),
                expect.objectContaining({ id: "n.exp3" }),
                expect.objectContaining({ id: KITTY }),
              ]),
            },
          },
        });

        expect(await confirm(ctx, "lock.adopt")).toMatchObject({
          status: "succeeded",
          output: { adopted: true },
        });
        expect(await edit(ctx, "n.exp1", "Blocked")).toMatchObject({
          status: "failed",
          code: "forbidden",
        });
      } finally {
        await Effect.runPromise(ctx.store.closeEffect);
      }
    });

    test("every caller kind trying to release and adopt is checked; --force does not bypass", async () => {
      const { ctx } = await makeStore(backend);
      try {
        expect(await confirm(ctx, "lock.release", "people")).toMatchObject({
          status: "failed",
          code: "invalid_input",
        });
        expect(
          await invoke(ctx, {
            id: "lock.release",
            input: { holder: "kitty", force: true },
            actor: "agent",
            approved: false,
          }),
        ).toMatchObject({ status: "failed", code: "approval_required" });

        expect(
          await invoke(ctx, {
            id: "ext.kitty.tryRelease",
            input: { holder: "kitty" },
            actor: "human",
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded", output: { status: "failed", code: "forbidden" } });

        expect(
          await invoke(ctx, {
            id: "ext.rival.tryRelease",
            input: { holder: "kitty" },
            actor: "human",
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded", output: { status: "failed", code: "forbidden" } });

        await invoke(ctx, {
          id: "node.add",
          input: { text: "trigger-release-reaction" },
          actor: "cli",
        });
        const reactions = await invoke(ctx, {
          id: "ext.rival.reactionResults",
          input: {},
          actor: "cli",
        });
        expect(reactions).toMatchObject({
          status: "succeeded",
          output: [{ status: "failed", code: "forbidden" }],
        });

        const scriptCode = `
          try { await kb.invoke("lock.release", { holder: "kitty" }); return "ok"; }
          catch (e) { return String(e && e.code || e); }
        `;
        const grant = { reads: "graph" as const, actions: ["lock.release"] };
        await invoke(ctx, {
          id: "node.add",
          input: {
            id: "s.rel",
            text: "Rel",
            tags: ["script"],
            props: [
              { field: "sys.f.code", value: { t: "str", v: scriptCode } },
              { field: "sys.f.code.grant", value: { t: "str", v: canonicalJson(grant) } },
            ],
          },
          actor: "cli",
        });
        const digest = await Effect.runPromise(codeDigest(scriptCode, grant));
        await invoke(ctx, {
          id: "sandbox.trust",
          input: { digest },
          actor: "human",
          approved: true,
        });
        const run = await invoke(ctx, {
          id: "ext.code.script.run",
          input: { script: "s.rel", subject: "n.exp1" },
          actor: "human",
          approved: true,
        });
        expect(run).toMatchObject({ status: "succeeded" });
        if (run.status === "succeeded")
          expect((run.output as { result: string }).result).not.toBe("ok");

        expect(
          await invoke(ctx, {
            id: "lock.release",
            input: { holder: "kitty" },
            actor: "agent",
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded", output: { released: true } });
        // Unapproved agent cannot adopt either; holding extension cannot adopt either.
        expect(
          await invoke(ctx, {
            id: "lock.adopt",
            input: { holder: "kitty", force: true },
            actor: "agent",
            approved: false,
          }),
        ).toMatchObject({ status: "failed", code: "approval_required" });
        expect(
          await invoke(ctx, {
            id: "ext.kitty.tryAdopt",
            input: { holder: "kitty" },
            actor: "human",
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded", output: { status: "failed", code: "forbidden" } });

        expect(
          await invoke(ctx, {
            id: "lock.adopt",
            input: { holder: "kitty" },
            actor: "agent",
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded", output: { adopted: true } });
      } finally {
        await Effect.runPromise(ctx.store.closeEffect);
      }
    });

    test("files gone and node gone both stay protected and can be released from holder id", async () => {
      const { root, ctx } = await makeStore(backend);
      await Effect.runPromise(ctx.store.closeEffect);
      // Remove extension files from disk.
      await unlink(join(root, ".kb", "extensions", "kitty.ts"));
      await unlink(join(root, ".kb", "extensions", "kitty.manifest.json"));
      resetRegistryCache();
      const reopened = await openKb(root);
      try {
        // Still protected, refusal says not installed + names release.
        const refused = await edit(reopened, "n.exp1", "Tampered");
        expect(refused).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ holder: KITTY, holderState: "gone" }),
        });
        // Deleting the extension node while locks name it is refused even with --force.
        expect(
          await invoke(reopened, {
            id: "node.delete",
            input: { id: KITTY, force: true },
            actor: "cli",
          }),
        ).toMatchObject({ status: "failed", code: "forbidden" });
        expect(
          await invoke(reopened, {
            id: "lock.release",
            input: { holder: KITTY, scope: "dropped" },
            actor: "human",
            approved: true,
          }),
        ).toMatchObject({ status: "failed", code: "invalid_input" });
        expect(await confirm(reopened, "lock.release")).toMatchObject({
          status: "succeeded",
          output: { released: true },
        });
        expect(await edit(reopened, "n.exp1", "Now free")).toMatchObject({ status: "succeeded" });
      } finally {
        await Effect.runPromise(reopened.store.closeEffect);
      }

      // Now simulate a store where the extension node itself is gone (e.g. from a merge) with a placed lock.
      const ghostRoot = await mkdtemp(join(tmpdir(), `kb-lock-ghost-${backend}-`));
      dirs.push(ghostRoot);
      await Effect.runPromise(
        createStore(ghostRoot, backend).pipe(Effect.provide(bunFileSystemLayer)),
      );
      const ghostCtx = await openKb(ghostRoot);
      try {
        const at = "2026-12-01T00:00:00.000Z";
        const orphan: KbNode = {
          id: "n.ghost",
          text: "Ghost locked",
          props: {
            [SYSTEM_IDS.lockField]: [
              {
                t: "str",
                v: JSON.stringify({ holder: extensionNodeId("ghost"), parts: ["node"] }),
              },
            ],
          },
          children: [],
          createdAt: at,
          updatedAt: at,
        };
        await Effect.runPromise(
          ghostCtx.store.commitEffect({ upserts: [orphan], deletes: [] }, { at }),
        );
        ghostCtx.index.applyTx({ upserts: [orphan], deletes: [] });
        expect(ghostCtx.index.getNode(extensionNodeId("ghost"))).toBeUndefined();
        expect(await edit(ghostCtx, "n.ghost", "No")).toMatchObject({
          status: "failed",
          code: "forbidden",
          details: expect.objectContaining({ holderState: "gone" }),
        });
        expect(
          await invoke(ghostCtx, {
            id: "lock.release",
            input: { holder: extensionNodeId("ghost") },
            actor: "human",
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded", output: { released: true } });
        const recreated = present(ghostCtx.index.getNode(extensionNodeId("ghost")), "holder");
        expect(creationOf(recreated)).toBeNull();
        expect(creationOf(ghostCtx.index.getNode("n.ghost"))).toBeNull();
        expect(await edit(ghostCtx, "n.ghost", "Yes")).toMatchObject({ status: "succeeded" });
      } finally {
        await Effect.runPromise(ghostCtx.store.closeEffect);
      }
    });

    test("narrower manifest keeps stored protection and scope=dropped releases only dropped rules", async () => {
      const { root, ctx } = await makeStore(backend);
      await Effect.runPromise(ctx.store.closeEffect);
      // Update manifest: drop EXT_ID and narrow EXPENSE to ["node"] only (drop "values").
      await writeExtension(
        root,
        "kitty.manifest.json",
        JSON.stringify({
          description: "Kitty v2 narrower",
          locks: { tags: { [EXPENSE]: { parts: ["node"], edit: "edit" } } },
        }),
      );
      resetRegistryCache();
      const v2 = await openKb(root);
      try {
        expect(
          await invoke(v2, {
            id: "node.update",
            input: { id: "n.exp1", setProps: [{ field: AMOUNT, value: { t: "num", v: 99 } }] },
            actor: "cli",
          }),
        ).toMatchObject({ status: "failed", code: "forbidden" });
        // Preview scope=dropped shows what was dropped.
        const preview = await invoke(v2, {
          id: "lock.release.preview",
          input: { holder: "kitty", scope: "dropped" },
          actor: "cli",
        });
        expect(preview).toMatchObject({
          status: "succeeded",
          output: {
            scope: "dropped",
            counts: { notes: 2, tags: [EXPENSE], fields: [EXT_ID], placed: 0 },
          },
        });
        // Release scope=dropped trims declaration to v2 manifest.
        expect(
          await invoke(v2, {
            id: "lock.release",
            input: { holder: "kitty", scope: "dropped" },
            actor: "human",
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded", output: { released: true } });

        expect(
          await invoke(v2, {
            id: "node.update",
            input: { id: "n.exp1", setProps: [{ field: AMOUNT, value: { t: "num", v: 99 } }] },
            actor: "cli",
          }),
        ).toMatchObject({ status: "succeeded" });

        expect(await edit(v2, "n.exp1", "Still kept")).toMatchObject({
          status: "failed",
          code: "forbidden",
        });
        expect(placedLocksOf(v2.index.getNode("n.placed"))).toHaveLength(1);
      } finally {
        await Effect.runPromise(v2.store.closeEffect);
      }
    });

    test("a lock added by a new version while released stays free until adopted, then engages", async () => {
      const { root, ctx } = await makeStore(backend);
      await invoke(ctx, {
        id: "node.add",
        input: { id: "n.bud", text: "Budget", tags: [BUDGET] },
        actor: "cli",
      });
      await confirm(ctx, "lock.release");
      await Effect.runPromise(ctx.store.closeEffect);

      // New version adds BUDGET lock while Kitty is released.
      await writeExtension(
        root,
        "kitty.manifest.json",
        JSON.stringify({
          description: "Kitty v2 wider",
          locks: {
            tags: {
              [EXPENSE]: { parts: ["node", "values"], fields: [AMOUNT], edit: "edit" },
              [BUDGET]: { parts: ["node"] },
            },
            fields: { [EXT_ID]: {} },
          },
        }),
      );
      resetRegistryCache();
      const v2 = await openKb(root);
      try {
        expect(declaredLocksOf(v2.index.getNode(KITTY))?.tags?.[BUDGET]).toBeDefined();
        expect(await edit(v2, "n.bud", "Edited while released")).toMatchObject({
          status: "succeeded",
        });
        expect(await edit(v2, "n.exp1", "Also free")).toMatchObject({ status: "succeeded" });

        expect(await confirm(v2, "lock.adopt")).toMatchObject({
          status: "succeeded",
          output: { adopted: true },
        });
        expect(await edit(v2, "n.bud", "Now blocked")).toMatchObject({
          status: "failed",
          code: "forbidden",
        });
      } finally {
        await Effect.runPromise(v2.store.closeEffect);
      }
    });

    test("adopt change list holds after a merge and after a restore", async () => {
      const { ctx } = await makeStore(backend);
      try {
        const base = [...ctx.index.stored.values()];
        await tick();
        expect(await confirm(ctx, "lock.release")).toMatchObject({ status: "succeeded" });
        await tick();
        expect(await edit(ctx, "n.exp1", "Edited after release")).toMatchObject({
          status: "succeeded",
        });
        const backup = await invoke(ctx, { id: "store.backup", input: {}, actor: "cli" });
        expect(backup.status).toBe("succeeded");
        const backupId =
          backup.status === "succeeded"
            ? (backup.output as { backup: { id: string } }).backup.id
            : "";

        const ours = [...ctx.index.stored.values()];
        const merged = mergeNodeSets(base, ours, base, TODAY);
        expect(merged.conflicts).toEqual([]);
        const mergedExt = merged.nodes.find((n) => n.id === KITTY);
        expect(mergedExt?.props["sys.f.extension.lockRelease"]).toBeDefined();

        expect(await confirm(ctx, "lock.adopt")).toMatchObject({
          status: "succeeded",
          output: { adopted: true },
        });
        expect(
          await invoke(ctx, {
            id: "store.restore",
            input: { backup: backupId },
            actor: "human",
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded" });
        const afterRestore = await review(ctx);
        expect(afterRestore).toMatchObject({
          status: "succeeded",
          output: {
            releasedAt: expect.any(String),
            changed: [expect.objectContaining({ id: "n.exp1" })],
          },
        });
      } finally {
        await Effect.runPromise(ctx.store.closeEffect);
      }
    });

    test("release and adopt each undo and redo cleanly, and extension.remove reports protected count", async () => {
      const { ctx } = await makeStore(backend);
      try {
        // Removing a selection leaves its data protected.
        const removed = await invoke(ctx, {
          id: "extension.remove",
          input: { name: "kitty" },
          actor: "cli",
        });
        expect(removed).toMatchObject({
          status: "succeeded",
          output: {
            name: "kitty",
            locks: { protected: { notes: 3 } },
          },
        });
        for (const id of ["lock.release", "lock.adopt", "lock.release", "lock.adopt"] as const) {
          expect(await confirm(ctx, id)).toMatchObject({ status: "succeeded" });
          expect(await edit(ctx, "n.exp1", id)).toMatchObject(
            id === "lock.release"
              ? { status: "succeeded" }
              : { status: "failed", code: "forbidden" },
          );
        }
      } finally {
        await Effect.runPromise(ctx.store.closeEffect);
      }
    });

    test("an adopt action declared as write is refused in read scope, and without an adopt action preview still lists changes", async () => {
      const { ctx } = await makeStore(backend, {
        description: "Kitty with write adopt",
        locks: {
          tags: { [EXPENSE]: { parts: ["node"] } },
          adopt: "edit",
        },
      });
      try {
        await tick();
        await confirm(ctx, "lock.release");
        await tick();
        await edit(ctx, "n.exp1", "Changed");
        const preview = await review(ctx);
        expect(preview).toMatchObject({
          status: "succeeded",
          output: {
            releasedAt: expect.any(String),
            changed: [expect.objectContaining({ id: "n.exp1" })],
            review: { status: "failed", action: "ext.kitty.edit" },
          },
        });
        // Person can still adopt despite review failure.
        expect(await confirm(ctx, "lock.adopt")).toMatchObject({
          status: "succeeded",
          output: { adopted: true },
        });
      } finally {
        await Effect.runPromise(ctx.store.closeEffect);
      }

      const plain = await makeStore(backend, {
        description: "Kitty without adopt",
        locks: { tags: { [EXPENSE]: { parts: ["node"] } } },
      });
      try {
        await tick();
        await confirm(plain.ctx, "lock.release");
        await tick();
        await edit(plain.ctx, "n.exp1", "Edited");
        const preview = await review(plain.ctx);
        expect(preview).toMatchObject({
          status: "succeeded",
          output: {
            releasedAt: expect.any(String),
            changed: [expect.objectContaining({ id: "n.exp1" })],
          },
        });
        if (preview.status === "succeeded") {
          expect((preview.output as { review?: unknown }).review).toBeUndefined();
        }
      } finally {
        await Effect.runPromise(plain.ctx.store.closeEffect);
      }
    });
  });
}
