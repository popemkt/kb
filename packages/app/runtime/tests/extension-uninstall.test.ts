import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import fc from "fast-check";
import { ExtensionStorage, KbRoots } from "@kb/contracts";
import { kbRuntimeLayer } from "../src/layers.ts";
import { z } from "zod";
import { domainError, SYSTEM_IDS, creationOf, extensionNodeId, canonicalJson } from "@kb/model";
import { writeExtension, writeTrustedExtension } from "@kb/test-kit";
import { invoke } from "../src/invoke.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { invokeReceiptEffect, resetRegistryCache } from "../src/registry.ts";
import { openKb } from "../src/session.ts";
import { STORE_BACKENDS, createStore, type StoreBackend } from "../src/store-selection.ts";

const tag = "sys.tag.alpha.entry";
const field = "sys.f.alpha.price";
const seed = `seed: at => [
  {id:"${tag}", text:"Entry", props:{"sys.f.type":[{t:"ref",v:"sys.tag"}]}, children:[], createdAt:at,updatedAt:at},
  {id:"${field}", text:"Price", props:{"sys.f.type":[{t:"ref",v:"sys.field"}],"sys.f.fieldType":[{t:"ref",v:"sys.ft.number"}]}, children:[], createdAt:at,updatedAt:at},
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
const row = z.object({ id: z.string(), reason: z.string(), selectable: z.boolean() });
const previewSchema = z.object({
  confirm: z.string(),
  trash: z.boolean(),
  remove: z.array(row),
  keep: z.array(row),
  lift: z.array(z.string()),
});
const backupSchema = z.object({
  backup: z.object({ id: z.string(), path: z.string() }),
  restore: z.string(),
});
async function fixture(backend: StoreBackend, trash: boolean) {
  const root = await mkdtemp(join(tmpdir(), "kb-uninstall-"));
  roots.push(root);
  await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
  await writeExtension(
    root,
    "alpha.manifest.json",
    JSON.stringify({
      description: "alpha",
      locks: { tags: { [tag]: { parts: ["values"], fields: [field] } } },
    }),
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
        expect(plan.remove.map((r) => r.id).toSorted()).toEqual(["a", "b", field]);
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
        expect(plan.keep.find((r) => r.id === "mine")?.reason).toBe("origin unknown");
        await remove(plan.confirm);
        for (const id of ["a", "b", field]) expect(alive(id)).toBe(false);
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
        const plan = await preview(["folder", "keep", "child"]);
        expect(plan.lift).toEqual(["child"]);
        const out = backupSchema.parse(await remove(plan.confirm, ["folder", "keep", "child"]));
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
        await remove(plan.confirm);
        expect(
          ctx.index.getNode(extensionNodeId("alpha"))?.props[SYSTEM_IDS.extensionLockReleaseField],
        ).toBeDefined();
      });
      test("a full removal clears the release", async () => {
        const { ctx, add, call, preview, remove } = await fixture(backend, trash);
        await add("one", "alpha", { tags: [tag] });
        await call("lock.release", { holder: "alpha" });
        await call("node.update", { id: "one", text: "edited" });
        const release = () =>
          ctx.index.getNode(extensionNodeId("alpha"))?.props[SYSTEM_IDS.extensionLockReleaseField];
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
