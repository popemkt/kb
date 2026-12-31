import {
  ExtensionStorage,
  KbRoots,
  type HostedFamilies,
  type MigrationGraph,
  declarationPlugin,
  defineExtension,
  type LockDeclaration,
} from "@kb/contracts";
import { domainError, SYSTEM_IDS, creationOf, extensionNodeId, canonicalJson } from "@kb/model";
import { declaredLocksOf, LOCK_IDS } from "@kb/locks";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import fc from "fast-check";
import { makeKernel } from "@kb/plugin";
import { kbRuntimeLayer } from "../src/layers.ts";
import { z } from "zod";
import { writeExtension, writeTrustedExtension } from "@kb/test-kit";
import { invoke } from "../src/invoke.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { invokeReceiptEffect, resetRegistryCache } from "../src/registry.ts";
import { openKb } from "../src/session.ts";
import { STORE_BACKENDS, createStore, type StoreBackend } from "../src/store-selection.ts";

const tag = "sys.tag.alpha.entry";
const field = "sys.f.alpha.price";
const kindField = "sys.f.alpha.kind";
const optFood = "sys.opt.alpha.food";
const optRent = "sys.opt.alpha.rent";
const seed = `seed: at => [
  {id:"${tag}", text:"Entry", props:{"sys.f.type":[{t:"ref",v:"sys.tag"}]}, children:[], createdAt:at,updatedAt:at},
  {id:"${field}", text:"Price", props:{"sys.f.type":[{t:"ref",v:"sys.field"}],"sys.f.fieldType":[{t:"ref",v:"sys.ft.number"}]}, children:[], createdAt:at,updatedAt:at},
  {id:"${kindField}", text:"Kind", props:{"sys.f.type":[{t:"ref",v:"sys.field"}],"sys.f.fieldType":[{t:"ref",v:"sys.ft.ref"}]}, children:["${optFood}","${optRent}"], createdAt:at,updatedAt:at},
  {id:"${optFood}", text:"Food", props:{}, children:[], createdAt:at,updatedAt:at},
  {id:"${optRent}", text:"Rent", props:{}, children:[], createdAt:at,updatedAt:at},
]`;

const source = (name: string) => `
import { ActionPoint, Effect, definePlugin, defineExtension, extensionNamespace, invokeAction, provideAction } from "kb-ext-sdk";
export const declaration = defineExtension({name:"${name}",label:"${name}",${name === "alpha" ? seed : ""}});
const any={parse:v=>v};
export default definePlugin({
  name:declaration.name, namespace:extensionNamespace(declaration.name),
  apply: ctx=>ctx.contribute(ActionPoint,provideAction({
    id:"run",title:"run",description:"run",mode:{kind:"write"},inputSchema:any,outputSchema:any,
    effect: ({id,input}) => invokeAction(id,input)
  })),
});`;

const roots: string[] = [];
const opened: Awaited<ReturnType<typeof openKb>>[] = [];
afterEach(async () => {
  for (const ctx of opened.splice(0)) await Effect.runPromise(ctx.store.closeEffect);
  resetRegistryCache();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const row = z.object({
  id: z.string(),
  code: z.string(),
  reason: z.string(),
  selectable: z.boolean(),
});
const factsSchema = z.object({
  backupExcludes: z.array(z.string()),
  backupsKept: z.number(),
  unseenEdits: z.array(z.string()),
  retainedLocks: z.boolean(),
  installed: z.boolean(),
  origin: z.object({ kind: z.string() }).optional(),
  source: z.string().optional(),
});
const previewSchema = z.object({
  confirm: z.string(),
  trash: z.boolean(),
  remove: z.array(row),
  keep: z.array(row),
  lift: z.array(z.string()),
  permanent: z.array(z.string()),
  facts: factsSchema,
});
const backupSchema = z.object({
  backup: z.object({ id: z.string(), path: z.string() }),
  restore: z.string(),
  uninstalled: z.boolean(),
  locks: z
    .object({
      protected: z
        .object({
          notes: z.number(),
          tags: z.array(z.string()),
          fields: z.array(z.string()),
          placed: z.number(),
        })
        .optional(),
    })
    .optional(),
});
async function fixture(
  backend: StoreBackend,
  trash: boolean,
  locks: LockDeclaration = { tags: { [tag]: { parts: ["values"], fields: [field] } } },
) {
  const root = await mkdtemp(join(tmpdir(), "kb-uninstall-"));
  roots.push(root);
  await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
  await writeExtension(
    root,
    "alpha.manifest.json",
    JSON.stringify({ description: "alpha", locks }),
  );
  for (const name of ["alpha", "beta"])
    await writeTrustedExtension(root, name + ".ts", source(name));
  const ctx = await openKb(root);
  opened.push(ctx);
  async function call(id: string, input: unknown, as?: string) {
    const receipt = await invoke(ctx, {
      id: as !== undefined ? "ext." + as + ".run" : id,
      input: as !== undefined ? { id, input } : input,
      actor: "human",
      approved: true,
    });
    expect(receipt).toMatchObject({ status: "succeeded" });
    if (receipt.status !== "succeeded") throw new Error(receipt.message);
    if (as !== undefined) expect(receipt.output).toMatchObject({ status: "succeeded" });
    return receipt.output;
  }
  await call("node.update", {
    id: extensionNodeId("core"),
    setProps: [{ field: SYSTEM_IDS.trashEnabledField, value: { t: "bool", v: trash } }],
  });
  const add = (id: string, as?: string, more: Record<string, unknown> = {}) =>
    call("node.add", { id, text: id, parent: null, ...more }, as);
  const preview = async (also: string[] = []) =>
    previewSchema.parse(await call("extension.remove.preview", { name: "alpha", also }));
  const remove = async (confirm: string, also: string[] = []) =>
    call("extension.remove.delete", { name: "alpha", also, confirm });
  const alive = (id: string) => ctx.index.getNode(id) !== undefined && !ctx.index.trashed.has(id);
  return { ctx, root, call, add, preview, remove, alive };
}

for (const backend of STORE_BACKENDS)
  for (const trash of [false, true])
    describe(`extension uninstall ${backend} trash=${trash}`, () => {
      test("creation, seed and origin unknown, deep descendants, references and locks", async () => {
        const { ctx, call, add, preview, remove, alive } = await fixture(backend, trash);
        await add("a", "alpha", { text: "[[b]]" });
        await add("b", "alpha", { text: "[[a]]" });
        await add("outer", "alpha");
        await add("middle", "alpha", { parent: "outer" });
        await add("inner", "alpha", { parent: "middle" });
        await add("mine", undefined, { parent: "inner", tags: [tag] });
        await add("edited", "alpha");
        await call("node.update", { id: "edited", text: "Person words" });
        await add("locked", "alpha");
        await call("node.lock", { id: "locked" });
        await add("other", "alpha");
        await call("node.lock", { id: "other" }, "beta");
        await add("mentioned", "alpha", { text: "[[next]]" });
        await add("next", "alpha");
        await add("outside", undefined, { text: "[[mentioned]]" });
        await add("mirrored", "alpha");
        await add("mirror", undefined, {
          props: [{ field: SYSTEM_IDS.refTargetField, value: { t: "ref", v: "mirrored" } }],
        });
        await add("owner", "alpha");
        await add("rival", "beta", { parent: "owner" });
        const before = canonicalJson(ctx.nodes);
        const plan = await preview();
        expect(canonicalJson(ctx.nodes)).toBe(before);
        expect(plan.trash).toBe(trash);
        expect(plan.remove.map((r) => r.id).toSorted()).toEqual([
          "a",
          "b",
          kindField,
          field,
          optFood,
          optRent,
        ]);
        expect(plan.remove.find((r) => r.id === "a")).toMatchObject({
          code: "untouched",
          reason: "not changed by others",
        });
        expect(plan.facts.origin?.kind).toBe("own");
        expect(plan.facts.source).toContain("alpha.ts");
        expect(plan.facts.installed).toBe(false);
        expect(plan.facts.retainedLocks).toBe(true);
        for (const id of [
          "edited",
          "outer",
          "middle",
          "inner",
          "owner",
          "mentioned",
          "next",
          "mirrored",
        ])
          expect(plan.keep).toContainEqual(expect.objectContaining({ id, selectable: true }));
        for (const id of [tag, "mine", "locked", "other"])
          expect(plan.keep).toContainEqual(expect.objectContaining({ id, selectable: false }));
        expect(plan.keep.find((r) => r.id === "mine")).toMatchObject({
          code: "origin_unknown",
          reason: "origin unknown",
        });
        await remove(plan.confirm);
        for (const id of ["a", "b", field, kindField, optFood, optRent])
          expect(alive(id)).toBe(false);
        for (const { id } of plan.keep) expect(alive(id)).toBe(true);
        expect(alive("rival")).toBe(true);
      });
      test("confirmed choices lift survivors, backup restores content, locks and creation records", async () => {
        const { ctx, call, add, preview, remove, alive } = await fixture(backend, trash);
        await add("gone", "alpha", { tags: [tag], props: [{ field, value: { t: "num", v: 3 } }] });
        await add("keep", "alpha");
        await call("node.lock", { id: "keep" });
        await add("folder", "alpha");
        await add("child", undefined, { parent: "folder" });
        await add("own", "alpha");
        await call("node.lock", { id: "own" }, "alpha");
        const before = canonicalJson([...ctx.nodes].toSorted((a, b) => a.id.localeCompare(b.id)));
        // Unknown or unselectable --also ids are refused with the reason.
        expect(
          await invoke(ctx, {
            id: "extension.remove.preview",
            input: { name: "alpha", also: ["missing"] },
            actor: "human",
          }),
        ).toMatchObject({ status: "failed", code: "invalid_input" });
        expect(
          await invoke(ctx, {
            id: "extension.remove.preview",
            input: { name: "alpha", also: ["keep"] },
            actor: "human",
          }),
        ).toMatchObject({
          status: "failed",
          code: "invalid_input",
          message: expect.stringContaining("another holder's lock"),
        });
        expect(
          await invoke(ctx, {
            id: "extension.remove.preview",
            input: { name: "alpha", also: ["child"] },
            actor: "human",
          }),
        ).toMatchObject({ status: "failed", code: "invalid_input" });
        const plan = await preview(["folder"]);
        expect(plan.lift).toEqual(["child"]);
        const out = backupSchema.parse(await remove(plan.confirm, ["folder"]));
        expect(out.uninstalled).toBe(false);
        expect(out.restore).toBe("kb store restore " + out.backup.id);
        expect(ctx.index.stored.parentOf("child")).toBeUndefined();
        expect(alive("child")).toBe(true);
        expect(alive("keep")).toBe(true);
        for (const id of ["gone", "own", "folder", field, tag]) {
          expect(alive(id)).toBe(false);
          expect(ctx.index.trashed.has(id)).toBe(trash);
        }
        await call("store.restore", { backup: out.backup.id });
        expect(canonicalJson([...ctx.nodes].toSorted((a, b) => a.id.localeCompare(b.id)))).toBe(
          before,
        );
      });
      test("every kb-shipped extension under sys.extensions is refused even with a note in Trash", async () => {
        const { ctx, add, call } = await fixture(backend, trash);
        await add("trashed-note", undefined);
        await call("node.update", { id: "trashed-note", parent: SYSTEM_IDS.trash });
        const shipped = (ctx.index.getNode(SYSTEM_IDS.extensionsRoot)?.children ?? [])
          .map((id) => id.replace(/^sys\.extension\./, ""))
          .filter((name) => name !== "alpha" && name !== "beta");
        expect(shipped).toEqual(expect.arrayContaining(["core", "routines", "agent"]));
        for (const name of shipped) {
          expect(
            await invoke(ctx, {
              id: "extension.remove.preview",
              input: { name },
              actor: "human",
            }),
            `preview ${name}`,
          ).toMatchObject({ status: "failed", code: "invalid_input" });
          expect(
            await invoke(ctx, {
              id: "extension.remove.delete",
              input: { name, confirm: "any" },
              actor: "human",
              approved: true,
            }),
            `delete ${name}`,
          ).toMatchObject({ status: "failed", code: "invalid_input" });
        }
      });
      test("inherited property names are not installed extensions", async () => {
        const { ctx, call } = await fixture(backend, trash);
        const input = { name: "constructor" };
        expect(await call("extension.remove", input)).toMatchObject({ uninstalled: false });
        expect(
          await invoke(ctx, { id: "extension.remove.preview", input, actor: "human" }),
        ).toMatchObject({ status: "failed", code: "not_found" });
      });
      test("unknown extension name is refused with not_found", async () => {
        const { ctx } = await fixture(backend, trash);
        expect(
          await invoke(ctx, {
            id: "extension.remove.preview",
            input: { name: "nosuch" },
            actor: "human",
          }),
        ).toMatchObject({ status: "failed", code: "not_found" });
        expect(
          await invoke(ctx, {
            id: "extension.remove.delete",
            input: { name: "nosuch", confirm: "any" },
            actor: "human",
            approved: true,
          }),
        ).toMatchObject({ status: "failed", code: "not_found" });
      });
      test("a kept select field keeps all of its options, even unused ones", async () => {
        const { add, preview, remove, alive } = await fixture(backend, trash);
        await add("person-food", undefined, {
          props: [{ field: kindField, value: { t: "ref", v: optFood } }],
        });
        const plan = await preview();
        expect(plan.keep).toContainEqual(
          expect.objectContaining({ id: kindField, code: "field_in_use", selectable: false }),
        );
        expect(plan.keep).toContainEqual(
          expect.objectContaining({ id: optFood, selectable: false }),
        );
        expect(plan.keep).toContainEqual(
          expect.objectContaining({ id: optRent, code: "field_option", selectable: false }),
        );
        await remove(plan.confirm);
        expect(alive(kindField)).toBe(true);
        expect(alive(optFood)).toBe(true);
        expect(alive(optRent)).toBe(true);
      });
      test("a pinned note picked with --also lists its pin in remove and deletes cleanly", async () => {
        const { add, preview, remove, alive } = await fixture(backend, trash);
        await add("pinned-note", "alpha");
        await add("pin-row", undefined, {
          text: "",
          parent: SYSTEM_IDS.pinnedRoot,
          props: [{ field: SYSTEM_IDS.refTargetField, value: { t: "ref", v: "pinned-note" } }],
        });
        const plan = await preview(["pinned-note"]);
        expect(plan.remove.map((r) => r.id)).toContain("pinned-note");
        if (!trash) {
          expect(plan.remove).toContainEqual(
            expect.objectContaining({ id: "pin-row", code: "pin_of_removed", selectable: false }),
          );
          expect(plan.permanent).toContain("pin-row");
        }
        await remove(plan.confirm, ["pinned-note"]);
        expect(alive("pinned-note")).toBe(false);
        expect(alive("pin-row")).toBe(trash);
      });
      test("safeguards: field in use alone, placed lock field, locked child list, Trash protection, backup race", async () => {
        const { ctx, root, add, call, preview, alive } = await fixture(backend, trash);
        // 1. Person note using only alpha's field (no tag) keeps the field.
        await add("uses-field", undefined, {
          props: [{ field, value: { t: "num", v: 7 } }],
        });
        // 2. Surviving note with a placed lock naming kindField (no value in it) keeps kindField.
        await add("locks-field", undefined);
        await call("node.lock", { id: "locks-field", parts: ["values"], fields: [kindField] });
        // 3. Parent with locked child list keeps alpha's untouched child.
        await add("locked-parent", undefined);
        await add("child-in-locked", "alpha", { parent: "locked-parent" });
        await call("node.lock", { id: "locked-parent", parts: ["children"] });
        const plan = await preview();
        expect(plan.keep).toContainEqual(
          expect.objectContaining({ id: field, code: "field_in_use", selectable: false }),
        );
        expect(plan.keep).toContainEqual(
          expect.objectContaining({ id: kindField, code: "field_in_use", selectable: false }),
        );
        expect(plan.keep).toContainEqual(
          expect.objectContaining({
            id: "child-in-locked",
            code: "locked_children",
            selectable: false,
          }),
        );

        // 4. Concurrent write from another process between store.backup and delete conflicts and deletes nothing.
        await add("raced", "alpha");
        const beforeRace = await preview();
        const other = await openKb(root);
        opened.push(other);
        const racedReceipt = await Effect.runPromise(
          Effect.gen(function* () {
            const locations = yield* KbRoots;
            return yield* invokeReceiptEffect(ctx, {
              id: "extension.remove.delete",
              input: { name: "alpha", confirm: beforeRace.confirm },
              actor: "human",
              approved: true,
            }).pipe(
              Effect.provideService(KbRoots, {
                ...locations,
                useBackup: (backup, run) =>
                  locations.useBackup(backup, (nodes) =>
                    Effect.promise(() =>
                      invoke(other, {
                        id: "node.add",
                        input: { id: "n.other-proc", text: "Other process", parent: null },
                        actor: "human",
                      }),
                    ).pipe(Effect.andThen(run(nodes))),
                  ),
              }),
            );
          }).pipe(Effect.provide(kbRuntimeLayer(ctx))),
        );
        expect(racedReceipt).toMatchObject({ status: "failed", code: "conflict" });
        expect(alive("raced")).toBe(true);
      });
      test("Trash on: protects_trash keeps holder when only Trash holds protected data", async () => {
        if (!trash) return;
        const { add, call, preview } = await fixture(backend, trash);
        await add("trashed-protected", "alpha", { tags: [tag] });
        await call("node.update", { id: "trashed-protected", parent: SYSTEM_IDS.trash }, "alpha");
        const plan = await preview();
        expect(plan.keep).toContainEqual(
          expect.objectContaining({
            id: extensionNodeId("alpha"),
            code: "protects_trash",
            selectable: false,
          }),
        );
      });
      test("full delete clears switched-off holder and does not claim to protect deleted tags", async () => {
        if (trash) return;
        const { add, call, preview, remove, alive } = await fixture(backend, trash);
        await add("only", "alpha", { tags: [tag] });
        await call("extension.switch", { name: "alpha", on: false });
        const plan = await preview();
        expect(plan.facts.retainedLocks).toBe(false);
        expect(plan.remove.map((r) => r.id)).toContain(extensionNodeId("alpha"));
        const out = backupSchema.parse(await remove(plan.confirm));
        expect(alive(extensionNodeId("alpha"))).toBe(false);
        expect(out.locks).toBeUndefined();
      });
      test("full delete when holder stays (customized) does not claim to protect deleted tags", async () => {
        if (trash) return;
        const { ctx, add, call, preview, remove } = await fixture(backend, trash);
        const holder = () => ctx.index.getNode(extensionNodeId("alpha"));
        const before = declaredLocksOf(holder());
        await add("only", "alpha", { tags: [tag] });
        await call("node.update", { id: extensionNodeId("alpha"), text: "Custom Alpha" });
        const plan = await preview();
        expect(plan.keep.map((r) => r.id)).toContain(extensionNodeId("alpha"));
        expect(plan.remove.map((r) => r.id)).toContain(tag);
        expect(plan.facts.retainedLocks).toBe(false);
        const out = backupSchema.parse(await remove(plan.confirm));
        expect(out.locks?.protected).toBeUndefined();
        expect(declaredLocksOf(holder())).toEqual(before);
      });
      test("uninstall reports a kept field without naming a permanently removed tag", async () => {
        const { ctx, call, preview, remove } = await fixture(backend, trash, {
          tags: { [tag]: { parts: ["node"] } },
          fields: { [field]: {}, [kindField]: {} },
        });
        const holder = () => ctx.index.getNode(extensionNodeId("alpha"));
        const before = declaredLocksOf(holder());
        await call("node.update", { id: field, text: "My price" });
        const plan = await preview();
        expect(plan.remove.map((r) => r.id)).toContain(tag);
        expect(plan.facts.retainedLocks).toBe(true);
        const out = backupSchema.parse(await remove(plan.confirm));
        expect(out.locks?.protected).toMatchObject({
          fields: trash ? [field, kindField].toSorted() : [field],
          tags: trash ? [tag] : [],
        });
        expect(declaredLocksOf(holder())).toEqual(before);
      });
      test("a placed lock alone protects a surviving note", async () => {
        const { add, call, preview, remove } = await fixture(backend, trash, {});
        await add("mine");
        await call("node.lock", { id: "mine" }, "alpha");
        const plan = await preview();
        expect(plan.facts.retainedLocks).toBe(true);
        const out = backupSchema.parse(await remove(plan.confirm));
        expect(out.locks?.protected).toEqual({ notes: 1, placed: 1, fields: [], tags: [] });
      });
      test("a declared id absent from the store protects nothing", async () => {
        const { preview, remove } = await fixture(backend, trash, {
          fields: { "sys.f.alpha.gone": {} },
        });
        const plan = await preview();
        expect(plan.facts.retainedLocks).toBe(false);
        const out = backupSchema.parse(await remove(plan.confirm));
        expect(out.locks?.protected).toBeUndefined();
      });
      test("a stale confirmation returns the replacement preview and changes nothing", async () => {
        const { ctx, add, preview, call } = await fixture(backend, trash);
        await add("note", "alpha");
        const { confirm } = await preview();
        await call("node.update", { id: "note", text: "person" });
        const fresh = await preview();
        const before = canonicalJson(ctx.nodes);
        expect(
          await invoke(ctx, {
            id: "extension.remove.delete",
            input: { name: "alpha", confirm },
            actor: "human",
            approved: true,
          }),
        ).toMatchObject({
          status: "failed",
          code: "conflict",
          details: { preview: fresh },
        });
        expect(canonicalJson(ctx.nodes)).toBe(before);
      });
      test("only a person or their approved agent can uninstall", async () => {
        const { ctx, add, preview, alive } = await fixture(backend, trash);
        await add("one", "alpha");
        const { confirm } = await preview();
        for (const id of ["extension.remove", "extension.remove.delete"]) {
          const request = { id, input: { name: "alpha", confirm, force: true } };
          for (const actor of ["script", { kind: "reaction", id: "notify" }] as const)
            expect(await invoke(ctx, { ...request, actor, approved: true })).toMatchObject({
              code: "forbidden",
            });
          expect(await invoke(ctx, { ...request, actor: "agent" })).toMatchObject({
            code: "approval_required",
          });
          for (const name of ["alpha", "beta"])
            expect(
              await invoke(ctx, {
                id: "ext." + name + ".run",
                input: request,
                actor: "human",
                approved: true,
              }),
            ).toMatchObject({ output: { status: "failed", code: "forbidden" } });
        }
        expect(alive("one")).toBe(true);
        expect(
          await invoke(ctx, {
            id: "extension.remove.delete",
            input: { name: "alpha", confirm },
            actor: "agent",
            approved: true,
          }),
        ).toMatchObject({ status: "succeeded" });
        expect(alive("one")).toBe(false);
      });
      test("retained notes keep their release and customized schema stays", async () => {
        const { ctx, add, call, preview, remove } = await fixture(backend, trash);
        await add("mine", undefined, { tags: [tag] });
        await call("node.update", { id: field, text: "My own name" });
        await call("lock.release", { holder: "alpha" });
        const plan = await preview();
        expect(plan.keep.map((r) => r.id)).toContain(field);
        expect(plan.facts.retainedLocks).toBe(false);
        await remove(plan.confirm);
        expect(
          ctx.index.getNode(extensionNodeId("alpha"))?.props[LOCK_IDS.extensionLockReleaseField],
        ).toBeDefined();
      });
      test("a full removal clears the release", async () => {
        const { ctx, add, call, preview, remove } = await fixture(backend, trash);
        await add("one", "alpha", { tags: [tag] });
        await call("lock.release", { holder: "alpha" });
        await call("node.update", { id: "one", text: "edited" });
        const release = () =>
          ctx.index.getNode(extensionNodeId("alpha"))?.props[LOCK_IDS.extensionLockReleaseField];
        expect(release()).toBeDefined();
        const plan = await preview(["one"]);
        expect(plan.remove.map((r) => r.id)).toContain("one");
        await remove(plan.confirm, ["one"]);
        expect(release()).toBeUndefined();
      });
      test("a replacement install between deletion and uninstall is never removed", async () => {
        const { ctx, add, preview, alive } = await fixture(backend, trash);
        await add("note", "alpha");
        const { confirm } = await preview();
        const receipt = await Effect.runPromise(
          Effect.gen(function* () {
            const storage = yield* ExtensionStorage;
            let replaced = false;
            return yield* invokeReceiptEffect(ctx, {
              id: "extension.remove.delete",
              input: { name: "alpha", confirm },
              actor: "human",
              approved: true,
            }).pipe(
              Effect.provideService(ExtensionStorage, {
                ...storage,
                fingerprint: (root) =>
                  replaced ? Effect.succeed("replacement") : storage.fingerprint(root),
                mutate: (run) =>
                  storage.mutate((tx) => {
                    replaced = true;
                    return run(tx);
                  }),
              }),
            );
          }).pipe(Effect.provide(kbRuntimeLayer(ctx))),
        );
        expect(alive("note")).toBe(false);
        expect(receipt).toMatchObject({
          status: "failed",
          code: "conflict",
          details: { restore: expect.stringContaining("kb store restore") },
        });
      });
      for (const stop of ["backup", "after backup", "after delete"] as const)
        test("retry after interruption at " + stop, async () => {
          const { ctx, add, preview, root, alive } = await fixture(backend, trash);
          await add("note", "alpha");
          await add("held", "alpha");
          await invoke(ctx, { id: "node.lock", input: { id: "held" }, actor: "human" });
          const { confirm } = await preview();
          const input = { name: "alpha", confirm };
          const receipt = await Effect.runPromise(
            Effect.gen(function* () {
              const store = yield* ExtensionStorage;
              const locations = yield* KbRoots;
              const failure = Effect.fail(domainError("internal", "test stop"));
              return yield* invokeReceiptEffect(ctx, {
                id: "extension.remove.delete",
                input,
                actor: "human",
                approved: true,
              }).pipe(
                Effect.provideService(
                  ExtensionStorage,
                  stop === "after delete" ? { ...store, mutate: () => failure } : store,
                ),
                Effect.provideService(KbRoots, {
                  ...locations,
                  backup: stop === "backup" ? () => failure : locations.backup,
                  useBackup: stop === "after backup" ? () => failure : locations.useBackup,
                }),
              );
            }).pipe(Effect.provide(kbRuntimeLayer(ctx))),
          );
          expect(receipt).toMatchObject({
            status: "failed",
            message: expect.stringContaining("test stop"),
          });
          expect(alive("note")).toBe(stop !== "after delete");
          if (stop === "after delete")
            expect(receipt).toMatchObject({
              details: { restore: expect.stringContaining("kb store restore") },
            });
          const next = await openKb(root);
          opened.push(next);
          expect(
            await invoke(next, { id: "node.delete", input: { id: "held", force: true } }),
          ).toMatchObject({ code: "forbidden" });
          const pre = await invoke(next, {
            id: "extension.remove.preview",
            input: { name: "alpha" },
          });
          const again = previewSchema.parse(pre.status === "succeeded" ? pre.output : null);
          expect(
            await invoke(next, {
              id: "extension.remove.delete",
              input: { name: "alpha", confirm: again.confirm },
              approved: true,
            }),
          ).toMatchObject({ status: "succeeded" });
          expect(next.index.getNode("held")).toBeDefined();
        });
      for (const state of ["off", "untrusted", "broken", "gone"] as const)
        test("recorded data when " + state, async () => {
          const { root, add, call } = await fixture(backend, trash);
          await add("owned", "alpha", {
            tags: [tag],
            props: [{ field, value: { t: "num", v: 5 } }],
          });
          await add("person", undefined, { tags: [tag] });
          if (state === "off") await call("extension.switch", { name: "alpha", on: false });
          else if (state === "gone") {
            for (const path of ["alpha.ts", "alpha.manifest.json"])
              await unlink(join(root, ".kb", "extensions", path));
          } else
            await writeExtension(
              root,
              "alpha.ts",
              state === "broken" ? "!!(" : source("alpha") + "\n// changed",
            );
          resetRegistryCache();
          const next = await openKb(root);
          opened.push(next);
          const input = { name: "alpha" };
          const pre = await invoke(next, { id: "extension.remove.preview", input });
          const plan = previewSchema.parse(pre.status === "succeeded" ? pre.output : null);
          expect(plan.remove.map((r) => r.id)).toContain("owned");
          expect(plan.keep.map((r) => r.id)).toContain("person");
          expect(
            await invoke(next, {
              id: "extension.remove.delete",
              input: { ...input, confirm: plan.confirm },
              approved: true,
            }),
          ).toMatchObject({ status: "succeeded" });
          expect(next.index.getNode("person")).toBeDefined();
          expect(next.index.getNode(tag)).toBeDefined();
        });
      test("migration moving words between two staying notes keeps dst; touching only untouched own notes leaves them deletable", async () => {
        const { ctx, add, call, preview, remove, alive } = await fixture(backend, trash);
        await add("mig-src-edited", "alpha", { text: "Alpha before" });
        await add("mig-dst-edited", "alpha", { text: "Dest" });
        await call("node.update", { id: "mig-src-edited", text: "Person words moved" });
        await add("mig-src-clean", "alpha", { text: "Clean A" });
        await add("mig-dst-clean", "alpha", { text: "Clean B" });

        const kernel = makeKernel({ host: "server" });
        await Effect.runPromise(
          kernel.load(
            declarationPlugin(
              defineExtension({
                name: "alpha",
                label: "alpha",
                migrations: [
                  {
                    id: "moveEdited",
                    title: "Move edited words between surviving notes",
                    run: (g: MigrationGraph) => {
                      const src = g.nodeOf("mig-src-edited");
                      const dst = g.nodeOf("mig-dst-edited");
                      if (!src || !dst || src.text === "") return { upserts: [], deletes: [] };
                      return {
                        upserts: [
                          { ...src, text: "" },
                          { ...dst, text: dst.text + " " + src.text },
                        ],
                        deletes: [],
                      };
                    },
                  },
                  {
                    id: "touchClean",
                    title: "Touch only alpha's own untouched notes",
                    run: (g: MigrationGraph) => {
                      const src = g.nodeOf("mig-src-clean");
                      const dst = g.nodeOf("mig-dst-clean");
                      if (!src || !dst || src.text === "") return { upserts: [], deletes: [] };
                      return {
                        upserts: [
                          { ...src, text: "" },
                          { ...dst, text: dst.text + " " + src.text },
                        ],
                        deletes: [],
                      };
                    },
                  },
                ],
              }),
            ),
          ),
        );
        const hosted: HostedFamilies = { rows: Effect.succeed([]), kernel };
        const runMig = async (migration: string) => {
          const invokeHosted = (id: string, input: unknown) =>
            Effect.runPromise(
              invokeReceiptEffect(ctx, { id, input, actor: "human", approved: true }).pipe(
                Effect.provide(kbRuntimeLayer(ctx, undefined, hosted)),
              ),
            );
          expect(await invokeHosted("store.backup", {})).toMatchObject({ status: "succeeded" });
          expect(await invokeHosted("migration.preview", { migration })).toMatchObject({
            status: "succeeded",
          });
          expect(await invokeHosted("migration.apply", { migration })).toMatchObject({
            status: "succeeded",
          });
        };
        await runMig("alpha.moveEdited");
        await runMig("alpha.touchClean");

        const plan = await preview();
        expect(plan.keep).toContainEqual(
          expect.objectContaining({ id: "mig-dst-edited", code: "changed", selectable: true }),
        );
        expect(plan.remove).toContainEqual(
          expect.objectContaining({ id: "mig-dst-clean", code: "untouched" }),
        );
        await remove(plan.confirm);
        expect(alive("mig-dst-edited")).toBe(true);
        expect(ctx.index.getNode("mig-dst-edited")?.text).toContain("Person words moved");
        expect(alive("mig-dst-clean")).toBe(false);
      });
      test("mixed histories keep other people's words and every surviving reference", async () => {
        const { ctx, add, call, preview, remove, alive } = await fixture(backend, trash);
        const actor = fc.constantFrom(undefined, "alpha", "beta");
        const history = fc.record({
          writer: actor,
          editor: actor,
          mover: actor,
          merger: actor,
          target: fc.nat(23),
        });
        const rows = fc.sample(history, 24);
        rows[0] = {
          writer: undefined,
          editor: "alpha",
          mover: "beta",
          merger: undefined,
          target: 3,
        };
        for (const [i, r] of rows.entries()) {
          const id = "note" + i;
          await add(id, r.writer, { text: id + " [[note" + r.target + "]]" });
          if (i % 2 === 1)
            await call(
              "node.update",
              { id, text: "edited " + id + " [[note" + r.target + "]]" },
              r.editor,
            );
          if (i % 3 === 1) await call("node.update", { id, parent: "note" + (i - 1) }, r.mover);
          if (i % 6 === 5) await call("node.merge", { id, into: "note" + (i - 1) }, r.merger);
        }
        await add("unreferenced", "alpha");
        const before = ctx.nodes.map((n) => ({
          id: n.id,
          text: n.text,
          refs: [...ctx.index.refersTo(n)].filter(alive),
        }));
        const mustKeep = before.filter(
          (n) =>
            n.id.startsWith("note") &&
            alive(n.id) &&
            n.text.split(" ").some((token) => {
              const i = rows.findIndex((_, index) => token === "note" + index);
              const event = rows[i];
              return event !== undefined && (i % 2 ? event.editor : event.writer) !== "alpha";
            }),
        );
        expect(mustKeep.length).toBeGreaterThan(0);
        expect(creationOf(ctx.index.getNode("unreferenced"))?.changed).toBe(false);
        await remove((await preview()).confirm);
        expect(alive("unreferenced")).toBe(false);
        for (const n of mustKeep) expect(alive(n.id), n.text).toBe(true);
        for (const n of before)
          if (alive(n.id))
            for (const ref of n.refs) expect(alive(ref), n.id + " -> " + ref).toBe(true);
      });
    });
