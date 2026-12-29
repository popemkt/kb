/**
 * The lock model end to end: manifest declarations written at open even
 * before the extension is trusted, extension actions placing locks on single
 * nodes, person locks released only through unlock, approval for agents, and
 * conversion of a #311 store on open.
 */
import { spyOn, afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { KbNode } from "@kb/model";
import { SYSTEM_IDS, declaredLocksOf, extensionNodeId, placedLocksOf, present } from "@kb/model";
import { readClosures } from "../src/extension-loader.ts";
import { rootFamilies } from "../src/families.ts";
import { writeExtension, writeTrustedExtension } from "@kb/test-kit";
import { invoke } from "../src/invoke.ts";
import { resetRegistryCache } from "../src/registry.ts";
import { sessionOver } from "../src/own-write.ts";
import { reconcileSessionSchema } from "../src/session-schema.ts";
import { openKb } from "../src/session.ts";
import { bunFileSystemLayer } from "../src/platform.ts";

const AT = "2026-01-01T00:00:00.000Z";
const KITTY = extensionNodeId("kitty");

const KITTY_EXT = `
import { ActionPoint, Effect, defineExtension, definePlugin, extensionNamespace, invokeAction, provideAction } from "kb-ext-sdk";
export const declaration = defineExtension({ name: "kitty", label: "Kitty" });
const any = { parse: (v) => v };
const act = (id, effect) => provideAction({ id, title: id, description: id, mode: { kind: "write" }, inputSchema: any, outputSchema: any, effect });
export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) => Effect.forEach([
    act("lockNode", ({ id, parts, fields }) => invokeAction("node.lock", { id, ...(parts ? { parts } : {}), ...(fields ? { fields } : {}) })),
    act("unlockNode", ({ id }) => invokeAction("node.unlock", { id })),
    act("edit", ({ id, text }) => invokeAction("node.update", { id, text })),
  ], (entry) => ctx.contribute(ActionPoint, entry), { discard: true }),
});
`;

const MANIFEST = {
  description: "Kitty with declared locks.",
  locks: {
    tags: {
      "sys.tag.kitty.expense": { parts: ["node", "fields", "values"], edit: "edit" },
    },
  },
};

const roots: string[] = [];
afterEach(async () => {
  resetRegistryCache();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "kb-lock-model-"));
  roots.push(root);
  return root;
}

const plain = (
  id: string,
  text: string,
  props: KbNode["props"] = {},
  children: string[] = [],
): KbNode => ({
  id,
  text,
  props,
  children,
  createdAt: AT,
  updatedAt: AT,
});

describe("the lock model at the store and runtime", () => {
  test("a manifest's declared locks hold before the extension is trusted, and opening twice changes nothing", async () => {
    const root = await scratch();
    await writeExtension(root, "kitty.manifest.json", JSON.stringify(MANIFEST));
    // Written but never trusted: its code never runs, its declaration is still read.
    await writeExtension(root, "kitty.ts", KITTY_EXT);
    const raw = await openKb(root);
    // Plant a tagged node through the store (the extension is untrusted, so its
    // tag node is not seeded), then close and reopen.
    await Effect.runPromise(
      raw.store.commitEffect(
        {
          upserts: [
            plain("n.exp", "Expense", {
              [SYSTEM_IDS.typeField]: [{ t: "ref", v: "sys.tag.kitty.expense" }],
            }),
          ],
          deletes: [],
        },
        { at: AT },
      ),
    );
    // The first open already wrote the declaration record from the manifest,
    // before any code of the extension was trusted.
    expect(declaredLocksOf(raw.index.getNode(KITTY))?.tags?.["sys.tag.kitty.expense"]).toEqual({
      parts: ["node", "fields", "values"],
      fields: [],
      edit: "edit",
    });
    const before = raw.store.txTail.entries().length;
    await Effect.runPromise(raw.store.closeEffect);
    resetRegistryCache();
    const ctx = await openKb(root);
    const ext = present(ctx.index.getNode(KITTY), "kitty extension node");
    expect(declaredLocksOf(ext)?.tags?.["sys.tag.kitty.expense"]).toEqual({
      parts: ["node", "fields", "values"],
      fields: [],
      edit: "edit",
    });
    expect(ctx.store.txTail.entries().length).toBe(before);
    // The record is in the store itself, so the gate and every reader see it.
    expect(
      await invoke(ctx, {
        id: "node.update",
        input: { id: "n.exp", text: "Tampered", force: true },
        actor: "cli",
      }),
    ).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: { rule: "kept", part: "text" },
    });
    const openedOnce = ctx.store.txTail.entries().length;
    await Effect.runPromise(ctx.store.closeEffect);
    resetRegistryCache();
    const reopened = await openKb(root);
    expect(reopened.store.txTail.entries().length).toBe(openedOnce);
    expect(reopened.index.getNode("n.exp")?.text).toBe("Expense");
    await Effect.runPromise(reopened.store.closeEffect);
  });

  test("an extension's own action locks one node, and only under the extension rules", async () => {
    const root = await scratch();
    await writeExtension(root, "kitty.manifest.json", JSON.stringify(MANIFEST));
    await writeTrustedExtension(root, "kitty.ts", KITTY_EXT);
    const ctx = await openKb(root);
    const added = await invoke(ctx, {
      id: "node.add",
      input: { id: "n.1", text: "One" },
      actor: "cli",
    });
    expect(added.status).toBe("succeeded");

    const locked = await invoke(ctx, {
      id: "ext.kitty.lockNode",
      input: { id: "n.1", parts: ["node", "children", "fields", "values"] },
      actor: "human",
      approved: true,
    });
    expect(locked.status).toBe("succeeded");
    expect(placedLocksOf(ctx.index.getNode("n.1"))).toEqual([
      { holder: KITTY, parts: ["node", "children", "fields", "values"], fields: [] },
    ]);
    expect(
      await invoke(ctx, { id: "node.update", input: { id: "n.1", text: "No" }, actor: "cli" }),
    ).toMatchObject({ status: "failed", code: "forbidden" });

    // System nodes cannot be locked by an extension.
    const systemLock = await invoke(ctx, {
      id: "ext.kitty.lockNode",
      input: { id: SYSTEM_IDS.extensionsRoot },
      actor: "human",
      approved: true,
    });
    expect(systemLock.status).toBe("succeeded");
    expect(systemLock.status === "succeeded" ? systemLock.output : null).toMatchObject({
      status: "failed",
      code: "forbidden",
    });

    // A node already held by people cannot be locked by an extension.
    await invoke(ctx, { id: "node.add", input: { id: "n.2", text: "Two" }, actor: "cli" });
    expect(
      await invoke(ctx, { id: "node.lock", input: { id: "n.2" }, actor: "cli" }),
    ).toMatchObject({ status: "succeeded" });
    const conflict = await invoke(ctx, {
      id: "ext.kitty.lockNode",
      input: { id: "n.2" },
      actor: "human",
      approved: true,
    });
    expect(conflict.status).toBe("succeeded");
    expect(conflict.status === "succeeded" ? conflict.output : null).toMatchObject({
      status: "failed",
      code: "forbidden",
    });

    // A person may add their own lock beside an extension's; each release
    // touches only the caller's holder entry.
    expect(
      await invoke(ctx, {
        id: "node.lock",
        input: { id: "n.1", parts: ["children"] },
        actor: "cli",
      }),
    ).toMatchObject({ status: "succeeded" });
    expect(
      placedLocksOf(ctx.index.getNode("n.1"))
        .map((entry) => entry.holder)
        .toSorted(),
    ).toEqual(["people", KITTY].toSorted());
    // The extension releases only its own entry; the person's stays.
    const extUnlocksOwn = await invoke(ctx, {
      id: "ext.kitty.unlockNode",
      input: { id: "n.1" },
      actor: "human",
      approved: true,
    });
    expect(extUnlocksOwn.status).toBe("succeeded");
    expect(placedLocksOf(ctx.index.getNode("n.1")).map((entry) => entry.holder)).toEqual([
      "people",
    ]);
    // The extension cannot release a person's lock on another node.
    const extTriesPeople = await invoke(ctx, {
      id: "ext.kitty.unlockNode",
      input: { id: "n.2" },
      actor: "human",
      approved: true,
    });
    expect(extTriesPeople.status).toBe("succeeded");
    expect(extTriesPeople.status === "succeeded" ? extTriesPeople.output : null).toMatchObject({
      status: "failed",
      code: "forbidden",
    });
    expect(placedLocksOf(ctx.index.getNode("n.2")).map((entry) => entry.holder)).toEqual([
      "people",
    ]);
    expect(
      await invoke(ctx, { id: "node.unlock", input: { id: "n.1" }, actor: "cli" }),
    ).toMatchObject({ status: "succeeded" });
    expect(placedLocksOf(ctx.index.getNode("n.1"))).toEqual([]);
    expect(
      await invoke(ctx, { id: "node.unlock", input: { id: "n.2" }, actor: "cli" }),
    ).toMatchObject({ status: "succeeded" });
    expect(placedLocksOf(ctx.index.getNode("n.2"))).toEqual([]);
    await Effect.runPromise(ctx.store.closeEffect);
  });

  test("an agent needs a person's approval to lock or unlock, and a person's lock stops the person too", async () => {
    const root = await scratch();
    const ctx = await openKb(root);
    await invoke(ctx, { id: "node.add", input: { id: "n.1", text: "One" }, actor: "cli" });

    const unapprovedLock = await invoke(ctx, {
      id: "node.lock",
      input: { id: "n.1", parts: ["node"] },
      actor: "agent",
    });
    expect(unapprovedLock).toMatchObject({ status: "failed", code: "approval_required" });
    const approvedLock = await invoke(ctx, {
      id: "node.lock",
      input: { id: "n.1", parts: ["node"] },
      actor: "agent",
      approved: true,
    });
    expect(approvedLock.status).toBe("succeeded");
    expect(placedLocksOf(ctx.index.getNode("n.1"))[0]?.holder).toBe("people");
    // The person's lock stops the person's own edit, even with force.
    expect(
      await invoke(ctx, {
        id: "node.update",
        input: { id: "n.1", text: "Owner edit", force: true },
        actor: "human",
      }),
    ).toMatchObject({ status: "failed", code: "forbidden", details: { holder: "people" } });
    const unapprovedUnlock = await invoke(ctx, {
      id: "node.unlock",
      input: { id: "n.1" },
      actor: "agent",
    });
    expect(unapprovedUnlock).toMatchObject({ status: "failed", code: "approval_required" });
    const approvedUnlock = await invoke(ctx, {
      id: "node.unlock",
      input: { id: "n.1" },
      actor: "agent",
      approved: true,
    });
    expect(approvedUnlock).toMatchObject({ status: "succeeded", output: { released: true } });
    expect(
      await invoke(ctx, { id: "node.update", input: { id: "n.1", text: "Free" }, actor: "human" }),
    ).toMatchObject({ status: "succeeded" });
    await Effect.runPromise(ctx.store.closeEffect);
  });

  test("a #311 store converts on open, protects as before, and opening twice writes nothing", async () => {
    const root = await scratch();
    const oldLock = "sys.lock.kitty.expense";
    const legacy: KbNode[] = [
      plain(KITTY, "Kitty", {}, [oldLock]),
      plain(oldLock, "Kitty: expense", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.lockTag }],
        [SYSTEM_IDS.lockHolderField]: [{ t: "ref", v: KITTY }],
        [SYSTEM_IDS.lockKeepsField]: [
          { t: "ref", v: "sys.lock.keeps.node" },
          { t: "ref", v: "sys.lock.keeps.fields" },
        ],
        [SYSTEM_IDS.lockEditField]: [{ t: "str", v: "ext.kitty.edit" }],
      }),
      plain("sys.tag.kitty.expense", "expense", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
        [SYSTEM_IDS.locksTaggedField]: [{ t: "ref", v: oldLock }],
      }),
      plain("sys.tag.kitty.board", "board", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }],
      }),
      plain("n.exp", "Lunch", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: "sys.tag.kitty.expense" }],
        [SYSTEM_IDS.locksField]: [{ t: "ref", v: oldLock }],
      }),
      plain("n.board", "Board", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: "sys.tag.kitty.board" }],
      }),
    ];
    const raw = await openKb(root);
    await Effect.runPromise(raw.store.commitEffect({ upserts: legacy, deletes: [] }, { at: AT }));
    const initial = await Effect.runPromise(raw.store.loadEffect);
    const fingerprint = await Effect.runPromise(raw.store.fingerprint);
    const pending = await Effect.runPromise(
      sessionOver(root, raw.store, { nodes: initial, fingerprint }, []),
    );
    const interrupted = spyOn(raw.store, "commitEffect").mockImplementationOnce(
      () => Effect.interrupt,
    );
    try {
      const outcome = await Effect.runPromiseExit(
        reconcileSessionSchema(pending).pipe(Effect.provide(bunFileSystemLayer)),
      );
      expect(outcome._tag).toBe("Failure");
      expect(interrupted).toHaveBeenCalledTimes(1);
      expect(await Effect.runPromise(raw.store.loadEffect)).toEqual(initial);
    } finally {
      interrupted.mockRestore();
    }
    await Effect.runPromise(raw.store.closeEffect);

    resetRegistryCache();
    const ctx = await openKb(root);
    expect(ctx.index.getNode(oldLock)).toBeUndefined();
    expect(ctx.index.getNode("sys.f.locks")).toBeUndefined();
    expect(ctx.index.getNode("sys.tag.lock")).toBeUndefined();
    expect(declaredLocksOf(ctx.index.getNode(KITTY))?.tags?.["sys.tag.kitty.expense"]).toEqual({
      parts: ["node", "fields"],
      fields: [],
      edit: "edit",
    });
    expect(placedLocksOf(ctx.index.getNode("n.exp"))).toEqual([
      { holder: KITTY, parts: ["node", "fields"], fields: [], edit: "edit" },
    ]);
    expect(
      await invoke(ctx, { id: "node.update", input: { id: "n.exp", text: "No" }, actor: "cli" }),
    ).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: { rule: "kept", part: "text", by: "Kitty" },
    });
    const entries = ctx.store.txTail.entries().length;
    await Effect.runPromise(ctx.store.closeEffect);
    resetRegistryCache();
    const second = await openKb(root);
    expect(second.store.txTail.entries().length).toBe(entries);
    expect(second.index.getNode("n.exp")?.text).toBe("Lunch");
    await Effect.runPromise(second.store.closeEffect);
  });

  test("a manifest id outside the extension's namespace is refused when the manifest is read", async () => {
    const root = await scratch();
    await writeExtension(
      root,
      "bad.manifest.json",
      JSON.stringify({
        locks: { tags: { "sys.tag.kitty.expense": { parts: ["node"] } } },
      }),
    );
    await writeExtension(root, "bad.ts", KITTY_EXT.replaceAll("kitty", "bad"));
    const read = await Effect.runPromise(
      readClosures([
        { dir: join(root, ".kb", "extensions"), origin: "own", contained: false },
      ]).pipe(Effect.provide(bunFileSystemLayer)),
    );
    expect(read.failures.map(({ error }) => error).join(" ")).toContain("not in bad's namespace");
    expect(read.closures).toEqual([]);
    const families = await Effect.runPromise(
      rootFamilies(root).pipe(Effect.provide(bunFileSystemLayer)),
    );
    expect(families.inventory.find(({ name }) => name === "bad")?.manifest?.locks).toBeUndefined();
  });
});
