/**
 * PR 353 round 1 review findings at the action/runtime level: locking again
 * adds, unlocking subtracts only what it names, and a manifest read on open
 * only adds protection.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import {
  SYSTEM_IDS,
  present,
  unreadableLockMessage,
  declaredLocksOf,
  extensionNodeId,
  placedLocksOf,
  type KbNode,
} from "@kb/model";
import { writeExtension } from "@kb/test-kit";
import { invoke } from "../src/invoke.ts";
import { readClosures } from "../src/extension-loader.ts";
import { invalidateRootExtensions } from "../src/extension-state.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { resetRegistryCache } from "../src/registry.ts";
import type { KbContext } from "@kb/contracts";
import { openKb } from "../src/session.ts";
import { createStore, STORE_BACKENDS } from "../src/store-selection.ts";

const AT = "2026-01-01T00:00:00.000Z";
const KITTY = extensionNodeId("kitty");

const roots: string[] = [];
afterEach(async () => {
  resetRegistryCache();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "kb-lock-review-"));
  roots.push(root);
  return root;
}

const node = (id: string, text: string, props: KbNode["props"] = {}): KbNode => ({
  id,
  text,
  props,
  children: [],
  createdAt: AT,
  updatedAt: AT,
});

const field = (id: string, text: string): KbNode =>
  node(id, text, {
    [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.field }],
    [SYSTEM_IDS.fieldTypeField]: [{ t: "ref", v: SYSTEM_IDS.ftText }],
  });

async function plant(ctx: KbContext, ...nodes: KbNode[]): Promise<void> {
  await Effect.runPromise(ctx.store.commitEffect({ upserts: nodes, deletes: [] }, { at: AT }));
  ctx.index.applyTx({ upserts: nodes, deletes: [] });
}

const KITTY_EXT = `
import { ActionPoint, Effect, defineExtension, definePlugin, extensionNamespace, provideAction } from "kb-ext-sdk";
export const declaration = defineExtension({ name: "kitty", label: "Kitty" });
const any = { parse: (v) => v };
export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) => ctx.contribute(ActionPoint, provideAction({ id: "noop", title: "noop", description: "noop", mode: { kind: "read" }, inputSchema: any, outputSchema: any, effect: () => Effect.succeed({}) })),
});
`;

describe("node.lock and node.unlock scopes", () => {
  test("locking again unions parts and field scopes, and all values wins over named fields", async () => {
    const root = await scratch();
    const ctx = await openKb(root);
    await plant(ctx, field("f.amount", "Amount"), field("f.price", "Price"), node("n.1", "One"));

    expect(
      await invoke(ctx, {
        id: "node.lock",
        input: { id: "n.1", parts: ["values"], fields: ["f.amount"] },
        actor: "cli",
      }),
    ).toMatchObject({ status: "succeeded" });
    expect(
      await invoke(ctx, {
        id: "node.lock",
        input: { id: "n.1", parts: ["node"] },
        actor: "cli",
      }),
    ).toMatchObject({ status: "succeeded" });
    expect(
      await invoke(ctx, {
        id: "node.lock",
        input: { id: "n.1", parts: ["values"], fields: ["f.price"] },
        actor: "cli",
      }),
    ).toMatchObject({ status: "succeeded" });
    expect(placedLocksOf(ctx.index.getNode("n.1"))).toEqual([
      { holder: "people", parts: ["node", "values"], fields: ["f.amount", "f.price"] },
    ]);
    expect(
      await invoke(ctx, {
        id: "node.update",
        input: { id: "n.1", setProps: [{ field: "f.amount", value: { t: "str", v: "x" } }] },
        actor: "cli",
      }),
    ).toMatchObject({ status: "failed", code: "forbidden" });

    // Locking with values unscoped widens the field scope to every field.
    expect(
      await invoke(ctx, {
        id: "node.lock",
        input: { id: "n.1", parts: ["values"] },
        actor: "cli",
      }),
    ).toMatchObject({ status: "succeeded" });
    expect(placedLocksOf(ctx.index.getNode("n.1"))).toEqual([
      { holder: "people", parts: ["node", "values"], fields: [] },
    ]);
    await Effect.runPromise(ctx.store.closeEffect);
  });

  test("unlocking subtracts the named fields first and keeps values while a field remains", async () => {
    const root = await scratch();
    const ctx = await openKb(root);
    await plant(ctx, field("f.amount", "Amount"), field("f.price", "Price"), node("n.2", "Two"));
    expect(
      await invoke(ctx, {
        id: "node.lock",
        input: { id: "n.2", parts: ["values"], fields: ["f.amount", "f.price"] },
        actor: "cli",
      }),
    ).toMatchObject({ status: "succeeded" });
    expect(
      await invoke(ctx, {
        id: "node.unlock",
        input: { id: "n.2", parts: ["values"], fields: ["f.amount"] },
        actor: "cli",
      }),
    ).toMatchObject({ status: "succeeded", output: { parts: ["values"], fields: ["f.price"] } });
    expect(placedLocksOf(ctx.index.getNode("n.2"))).toEqual([
      { holder: "people", parts: ["values"], fields: ["f.price"] },
    ]);
    expect(
      await invoke(ctx, {
        id: "node.update",
        input: { id: "n.2", setProps: [{ field: "f.amount", value: { t: "str", v: "free" } }] },
        actor: "cli",
      }),
    ).toMatchObject({ status: "succeeded" });
    expect(
      await invoke(ctx, {
        id: "node.update",
        input: { id: "n.2", setProps: [{ field: "f.price", value: { t: "str", v: "kept" } }] },
        actor: "cli",
      }),
    ).toMatchObject({ status: "failed", code: "forbidden" });
    await Effect.runPromise(ctx.store.closeEffect);
  });
});

describe("manifest declarations on open only add", () => {
  const manifest = JSON.stringify({
    locks: { tags: { "sys.tag.kitty.expense": { parts: ["node"] } } },
  });
  for (const broken of ["server", "page"]) {
    test(`a valid manifest protects the first open even when its ${broken} half cannot bundle`, async () => {
      const root = await scratch();
      await writeExtension(root, "kitty.manifest.json", manifest);
      await writeExtension(root, "kitty.ts", broken === "server" ? "export const = ;" : KITTY_EXT);
      if (broken === "page") await writeExtension(root, "kitty.page.ts", "export const = ;");
      const ctx = await openKb(root);
      try {
        expect(
          declaredLocksOf(ctx.index.getNode(KITTY))?.tags?.["sys.tag.kitty.expense"]?.parts,
        ).toEqual(["node"]);
      } finally {
        await Effect.runPromise(ctx.store.closeEffect);
      }
    });
  }

  test("a watched session notices a changed manifest even while its extension remains untrusted", async () => {
    const root = await scratch();
    await writeExtension(root, "kitty.ts", KITTY_EXT);
    await writeExtension(root, "kitty.manifest.json", JSON.stringify({ description: "Kitty" }));
    const ctx = await openKb(root);
    try {
      await plant(
        ctx,
        node("n.exp", "Dinner", {
          [SYSTEM_IDS.typeField]: [{ t: "ref", v: "sys.tag.kitty.expense" }],
        }),
      );
      const edit = (text: string) =>
        invoke(ctx, { id: "node.update", input: { id: "n.exp", text }, actor: "cli" });
      expect((await edit("Edited")).status).toBe("succeeded");
      await writeExtension(root, "kitty.manifest.json", manifest);
      // The server's ownExtensionEdits signal drops the discovery reading only.
      invalidateRootExtensions(root);
      expect(await edit("Changed")).toMatchObject({
        status: "failed",
        code: "forbidden",
        details: { holder: KITTY, part: "text" },
      });
      await writeExtension(root, "kitty.manifest.json", JSON.stringify({ description: "Kitty" }));
      invalidateRootExtensions(root);
      expect(await edit("Changed")).toMatchObject({ status: "failed", code: "forbidden" });
    } finally {
      await Effect.runPromise(ctx.store.closeEffect);
    }
  });

  test("narrowing or emptying a manifest keeps the record the store holds", async () => {
    const root = await scratch();
    const full = {
      description: "Kitty with declared locks.",
      locks: {
        tags: { "sys.tag.kitty.expense": { parts: ["node", "values"] } },
      },
    };
    await writeExtension(root, "kitty.manifest.json", JSON.stringify(full));
    await writeExtension(root, "kitty.ts", KITTY_EXT);
    const raw = await openKb(root);
    await plant(
      raw,
      field("f.amount", "Amount"),
      node("n.exp", "Expense", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: "sys.tag.kitty.expense" }],
        "f.amount": [{ t: "str", v: "1" }],
      }),
    );
    await Effect.runPromise(raw.store.closeEffect);

    resetRegistryCache();
    const first = await openKb(root);
    expect(declaredLocksOf(first.index.getNode(KITTY))?.tags?.["sys.tag.kitty.expense"]).toEqual({
      parts: ["node", "values"],
      fields: [],
    });
    expect(
      await invoke(first, {
        id: "node.update",
        input: { id: "n.exp", setProps: [{ field: "f.amount", value: { t: "str", v: "2" } }] },
        actor: "cli",
      }),
    ).toMatchObject({ status: "failed", code: "forbidden" });
    await Effect.runPromise(first.store.closeEffect);

    await writeExtension(
      root,
      "kitty.manifest.json",
      JSON.stringify({
        description: "Narrower Kitty.",
        locks: { tags: { "sys.tag.kitty.expense": { parts: ["node"] } } },
      }),
    );
    resetRegistryCache();
    const narrowed = await openKb(root);
    expect(declaredLocksOf(narrowed.index.getNode(KITTY))?.tags?.["sys.tag.kitty.expense"]).toEqual(
      { parts: ["node", "values"], fields: [] },
    );
    expect(
      await invoke(narrowed, {
        id: "node.update",
        input: { id: "n.exp", setProps: [{ field: "f.amount", value: { t: "str", v: "2" } }] },
        actor: "cli",
      }),
    ).toMatchObject({ status: "failed", code: "forbidden" });
    await Effect.runPromise(narrowed.store.closeEffect);

    await writeExtension(
      root,
      "kitty.manifest.json",
      JSON.stringify({ description: "Empty Kitty.", locks: {} }),
    );
    resetRegistryCache();
    const emptied = await openKb(root);
    expect(declaredLocksOf(emptied.index.getNode(KITTY))?.tags?.["sys.tag.kitty.expense"]).toEqual({
      parts: ["node", "values"],
      fields: [],
    });
    expect(
      await invoke(emptied, {
        id: "node.update",
        input: { id: "n.exp", text: "Tampered" },
        actor: "cli",
      }),
    ).toMatchObject({ status: "failed", code: "forbidden" });
    await Effect.runPromise(emptied.store.closeEffect);
  });
});

test("contradictory scope and unlocking an absent part are input errors, retrying whole unlock is safe", async () => {
  const ctx = await openKb(await scratch());
  await plant(ctx, field("f.amount", "Amount"), node("n", "Note"));
  const invokeLock = (id: string, input: Record<string, unknown>) =>
    invoke(ctx, { id, input: { id: "n", ...input }, actor: "agent", approved: true });
  for (const action of ["node.lock", "node.unlock"]) {
    expect(await invokeLock(action, { parts: ["node"], fields: ["f.amount"] })).toMatchObject({
      status: "failed",
      code: "invalid_input",
    });
  }
  expect(await invokeLock("node.unlock", { parts: ["node"] })).toMatchObject({
    status: "failed",
    code: "invalid_input",
  });
  expect(await invokeLock("node.lock", { fields: ["f.amount"] })).toMatchObject({
    status: "succeeded",
    output: { parts: ["values"] },
  });
  for (const scope of [{ parts: ["fields"] }, { fields: ["f.unknown"] }]) {
    expect(await invokeLock("node.unlock", scope)).toMatchObject({
      status: "failed",
      code: "invalid_input",
    });
  }
  expect(await invokeLock("node.unlock", { fields: ["f.amount"] })).toMatchObject({
    status: "succeeded",
    output: { released: true },
  });
  expect(await invokeLock("node.unlock", {})).toMatchObject({
    status: "succeeded",
    output: { released: false },
  });
  await Effect.runPromise(ctx.store.closeEffect);
});

test("the lock field on an unlocked node explains the allowed operation without inventing a holder", async () => {
  const ctx = await openKb(await scratch());
  await plant(ctx, node("n", "Note"));
  const receipt = await invoke(ctx, {
    id: "node.update",
    input: {
      id: "n",
      force: true,
      setProps: [{ field: SYSTEM_IDS.lockField, value: { t: "str", v: "{}" } }],
    },
    actor: "cli",
  });
  expect(receipt).toMatchObject({
    status: "failed",
    code: "forbidden",
    message: expect.stringContaining("node.lock"),
  });
  if (receipt.status === "failed") expect(receipt.message).not.toContain("people");
  await Effect.runPromise(ctx.store.closeEffect);
});

for (const backend of STORE_BACKENDS) {
  test(`${backend}: an unknown declaration or release mark stops all writes until repaired`, async () => {
    const root = await scratch();
    await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
    const ctx = await openKb(root);
    const writer = await openKb(root);
    const extensions = present(writer.index.getNode(SYSTEM_IDS.extensionsRoot), "extensions");
    const tag = "sys.tag.kitty.entry";
    const tagged = node("n.tagged", "A", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: tag }] });
    const free = node("n.free", "B");
    await plant(
      writer,
      { ...extensions, children: [...extensions.children, KITTY] },
      node(tag, "Entry", { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] }),
      tagged,
      free,
    );
    const edit = (id: string) =>
      invoke(ctx, { id: "node.update", input: { id, text: "Changed", force: true }, actor: "cli" });
    for (const [recordField, record] of [
      [
        SYSTEM_IDS.extensionLocksField,
        JSON.stringify({ tags: { [tag]: { parts: ["node", "future"] } } }),
      ],
      [SYSTEM_IDS.extensionLockReleaseField, "{}"],
    ] as const) {
      const holder = node(KITTY, "Kitty", { [recordField]: [{ t: "str", v: record }] });
      await plant(writer, holder);
      for (const { id } of [tagged, free])
        expect(await edit(id)).toMatchObject({
          status: "failed",
          code: "forbidden",
          message: unreadableLockMessage(KITTY),
        });
      const stored = await Effect.runPromise(ctx.store.loadEffect);
      for (const { id, text, props: fields } of [tagged, free, holder])
        expect(stored.find((n) => n.id === id)).toMatchObject({ text, props: fields });
    }
    await plant(writer, node(KITTY, "Kitty"));
    expect(await edit(free.id)).toMatchObject({ status: "succeeded" });
    await Effect.runPromise(writer.store.closeEffect);
    await Effect.runPromise(ctx.store.closeEffect);
  });

  test(`${backend}: an unreadable placed lock leaves inherited protection in force`, async () => {
    const root = await scratch();
    await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
    const ctx = await openKb(root);
    const writer = await openKb(root);
    const extensions = present(writer.index.getNode(SYSTEM_IDS.extensionsRoot), "extensions");
    const tag = "sys.tag.kitty.entry";
    const kind = { [SYSTEM_IDS.typeField]: [{ t: "ref" as const, v: SYSTEM_IDS.tag }] };
    const child = node("n.child", "Child", {
      ...kind,
      [SYSTEM_IDS.extendsField]: [{ t: "ref", v: tag }],
    });
    const other = node("n.other", "Other", kind);
    await plant(
      writer,
      { ...extensions, children: [...extensions.children, KITTY] },
      node(KITTY, "Kitty", {
        [SYSTEM_IDS.extensionLocksField]: [
          { t: "str", v: JSON.stringify({ tags: { [tag]: { parts: ["node"] } } }) },
        ],
      }),
      node(tag, "Entry", kind),
      child,
      other,
      node("n.note", "Note", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: child.id }],
        [SYSTEM_IDS.lockField]: [{ t: "str", v: '{"holder":"people","parts":["future"]}' }],
      }),
    );
    await Effect.runPromise(writer.store.closeEffect);
    const edge = { field: SYSTEM_IDS.extendsField, value: { t: "ref", v: tag } } as const;
    expect(
      await invoke(ctx, {
        id: "node.update",
        actor: "cli",
        input: { id: child.id, unsetProps: [edge] },
      }),
    ).toMatchObject({
      status: "failed",
      code: "forbidden",
      details: { holder: KITTY, id: "n.note" },
    });
    expect(
      await invoke(ctx, {
        id: "node.update",
        actor: "cli",
        input: { id: other.id, setProps: [edge] },
      }),
    ).toMatchObject({ status: "succeeded" });
    const stored = await Effect.runPromise(ctx.store.loadEffect);
    for (const { id } of [child, other])
      expect(stored.find((n) => n.id === id)?.props[SYSTEM_IDS.extendsField]).toEqual([edge.value]);
    await Effect.runPromise(ctx.store.closeEffect);
  });

  test(`${backend}: an open session refuses an edit after another writer places an unreadable lock`, async () => {
    const root = await scratch();
    await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
    const ctx = await openKb(root);
    const id = "n.future";
    const parent = "n.parent";
    await plant(ctx, node(id, "Note"), { ...node(parent, "Parent"), children: [id] });
    const writer = await openKb(root);
    const future = node(id, "Note", {
      [SYSTEM_IDS.lockField]: [{ t: "str", v: '{"holder":"people","parts":["node","future"]}' }],
    });
    await plant(writer, future);
    await Effect.runPromise(writer.store.closeEffect);
    const receipt = await invoke(ctx, {
      id: "node.update",
      input: { id, text: "Edited", force: true },
      actor: "cli",
    });
    expect(receipt).toMatchObject({
      status: "failed",
      code: "forbidden",
      message: expect.stringContaining(id + " has a lock record this version of kb cannot read"),
    });
    const sibling = "n.free";
    for (const [action, input] of [
      ["node.add", { id: sibling, text: "Free", parent }],
      ["node.update", { id: sibling, text: "Edited" }],
      ["node.update", { id: sibling, parent, position: 0 }],
      ["node.delete", { id: sibling }],
    ] as const) {
      expect(await invoke(ctx, { id: action, input, actor: "cli" })).toMatchObject({
        status: "succeeded",
      });
    }
    for (const [action, input] of [
      ["node.lock", { id, parts: ["values"] }],
      ["node.update", { id, parent: null }],
      ["node.delete", { id: parent }],
    ] as const) {
      expect(await invoke(ctx, { id: action, input, actor: "cli" })).toMatchObject({
        status: "failed",
        code: "forbidden",
        message: expect.stringContaining("cannot read"),
      });
    }
    const stored = await Effect.runPromise(ctx.store.loadEffect);
    await Effect.runPromise(ctx.store.closeEffect);
    expect(stored.find((n) => n.id === id)).toMatchObject({
      text: future.text,
      props: future.props,
    });
  });
}

test("an unreadable stored lock stops opening with the node id and leaves the record intact", async () => {
  const root = await scratch();
  const ctx = await openKb(root);
  await plant(
    ctx,
    node("n.future", "Note", {
      [SYSTEM_IDS.lockField]: [{ t: "str", v: '{"holder":"people","parts":["future"]}' }],
    }),
  );
  await Effect.runPromise(ctx.store.closeEffect);
  await expect(openKb(root)).rejects.toThrow(/n.future.*lock/);
});

test("a manifest cannot claim system ids via sys name or hijack a bundled family node", async () => {
  const sysRoot = await scratch();
  await writeExtension(
    sysRoot,
    "sys.manifest.json",
    JSON.stringify({ locks: { tags: { "sys.tag.day": { parts: ["node"] } } } }),
  );
  await writeExtension(sysRoot, "sys.ts", "export default {};\n");
  const read = await Effect.runPromise(
    readClosures([
      { dir: join(sysRoot, ".kb", "extensions"), origin: "own", contained: false },
    ]).pipe(Effect.provide(bunFileSystemLayer)),
  );
  expect(read.failures.map(({ error }) => error).join(" ")).toContain("not in sys's namespace");
  const sysCtx = await openKb(sysRoot);
  expect(declaredLocksOf(sysCtx.index.getNode(extensionNodeId("sys")))).toBeNull();
  await Effect.runPromise(sysCtx.store.closeEffect);

  const canvasRoot = await scratch();
  await writeExtension(
    canvasRoot,
    "canvas.manifest.json",
    JSON.stringify({ locks: { tags: { "sys.tag.canvas": { parts: ["node"] } } } }),
  );
  await writeExtension(canvasRoot, "canvas.ts", "export default {};\n");
  const canvasCtx = await openKb(canvasRoot);
  expect(declaredLocksOf(canvasCtx.index.getNode(extensionNodeId("canvas")))).toBeNull();
  await Effect.runPromise(canvasCtx.store.closeEffect);
});

test("a manifest cannot lock ids seeded by another declaration, while own sys and short ids work", async () => {
  const root = await scratch();
  await writeExtension(
    root,
    "day.manifest.json",
    JSON.stringify({ locks: { tags: { "sys.tag.day": { parts: ["node"] } } } }),
  );
  await writeExtension(root, "day.ts", "export default {};\n");
  await writeExtension(
    root,
    "extension.manifest.json",
    JSON.stringify({ locks: { fields: { "sys.f.extension.enabled": {} } } }),
  );
  await writeExtension(root, "extension.ts", "export default {};\n");
  await writeExtension(
    root,
    "kitty.manifest.json",
    JSON.stringify({
      locks: {
        tags: {
          "sys.tag.kitty.expense": { parts: ["node", "values"], fields: ["sys.f.kitty.amount"] },
          "kitty.note": { parts: ["values"], fields: ["kitty.code"] },
        },
        fields: { "sys.f.kitty.amount": {}, "kitty.code": {} },
      },
    }),
  );
  await writeExtension(root, "kitty.ts", "export default {};\n");

  const ctx = await openKb(root);
  expect(declaredLocksOf(ctx.index.getNode(extensionNodeId("day")))).toBeNull();
  expect(declaredLocksOf(ctx.index.getNode(extensionNodeId("extension")))).toBeNull();
  const kitty = declaredLocksOf(ctx.index.getNode(KITTY));
  expect(Object.keys(kitty?.tags ?? {}).toSorted()).toEqual([
    "kitty.note",
    "sys.tag.kitty.expense",
  ]);
  expect(Object.keys(kitty?.fields ?? {}).toSorted()).toEqual(["kitty.code", "sys.f.kitty.amount"]);
  await Effect.runPromise(ctx.store.closeEffect);
});

test("node.lock refuses sys.f.type, sys.f.lock, and sys.f.extension.locks as fields", async () => {
  const ctx = await openKb(await scratch());
  await plant(ctx, node("n.note", "Note"));
  for (const fieldId of [
    SYSTEM_IDS.typeField,
    SYSTEM_IDS.lockField,
    SYSTEM_IDS.extensionLocksField,
  ]) {
    const receipt = await invoke(ctx, {
      id: "node.lock",
      input: { id: "n.note", fields: [fieldId] },
      actor: "cli",
    });
    expect(receipt).toMatchObject({ status: "failed", code: "invalid_input" });
    if (fieldId === SYSTEM_IDS.typeField && receipt.status === "failed") {
      expect(receipt.message).toContain("node");
    }
  }
  await Effect.runPromise(ctx.store.closeEffect);
});

for (const backend of STORE_BACKENDS) {
  for (const [fieldId, record] of [
    [SYSTEM_IDS.lockField, { holder: "people", parts: ["children"], future: true }],
    [
      SYSTEM_IDS.extensionLocksField,
      { tags: { "sys.tag.kitty.entry": { parts: ["children"], future: true } } },
    ],
    [SYSTEM_IDS.extensionLocksField, { fields: { "sys.f.kitty.id": { future: true } } }],
    [
      SYSTEM_IDS.extensionLocksField,
      { tags: { "sys.tag.kitty.entry": { parts: ["children"] } }, future: true },
    ],
    [SYSTEM_IDS.extensionLockReleaseField, { at: AT, count: 1, future: true }],
  ] as const)
    test(`${backend}: open preserves unknown keys in ${JSON.stringify(record)} and the gate refuses writes`, async () => {
      const root = await scratch();
      await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
      const initial = await openKb(root);
      const local = fieldId === SYSTEM_IDS.lockField;
      const id = local ? "n.future" : KITTY;
      const props = { [fieldId]: [{ t: "str" as const, v: JSON.stringify(record) }] };
      await plant(initial, node(id, "Future", props), node("n.free", "Free"));
      await Effect.runPromise(initial.store.closeEffect);
      await writeExtension(root, "kitty.ts", "export default {};\n");
      await writeExtension(
        root,
        "kitty.manifest.json",
        JSON.stringify({ locks: { tags: { "sys.tag.kitty.new": { parts: ["node"] } } } }),
      );
      const ctx = await openKb(root);
      expect(ctx.index.getNode(id)?.props[fieldId]).toEqual(props[fieldId]);
      const edit = (target: string) =>
        invoke(ctx, {
          id: "node.update",
          input: { id: target, text: "Changed", force: true },
          actor: "cli",
        });
      expect(await edit("n.free")).toMatchObject(
        local ? { status: "succeeded" } : { status: "failed", message: unreadableLockMessage(id) },
      );
      if (local)
        expect(await edit(id)).toMatchObject({
          status: "failed",
          message: unreadableLockMessage(id),
        });
      await Effect.runPromise(ctx.store.closeEffect);
    });

  for (const attachment of [
    SYSTEM_IDS.locksField,
    SYSTEM_IDS.locksTaggedField,
    SYSTEM_IDS.locksValuesField,
  ]) {
    test(`${backend}: a legacy ${attachment} collision leaves both records for a newer build`, async () => {
      const root = await scratch();
      await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
      const first = await openKb(root);
      const placed = attachment === SYSTEM_IDS.locksField;
      const old = node("sys.lock.old", "Old", {
        [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.lockTag }],
        [SYSTEM_IDS.lockHolderField]: [{ t: "ref", v: KITTY }],
        [SYSTEM_IDS.lockKeepsField]: [
          { t: "ref", v: SYSTEM_IDS.lockKeepsNode },
          { t: "ref", v: SYSTEM_IDS.lockKeepsValues },
        ],
      });
      const target = placed
        ? "n.future"
        : attachment === SYSTEM_IDS.locksTaggedField
          ? "sys.tag.kitty.entry"
          : "sys.f.kitty.id";
      const future = placed ? target : KITTY;
      const record = placed
        ? { holder: "people", parts: ["node"], future: 1 }
        : { tags: { "sys.tag.kitty.other": { parts: ["node"] } }, future: 1 };
      const held = node(future, "Future", {
        [placed ? SYSTEM_IDS.lockField : SYSTEM_IDS.extensionLocksField]: [
          { t: "str", v: JSON.stringify(record) },
        ],
      });
      const source = placed ? held : node(target, "Target");
      source.props[attachment] = [{ t: "ref", v: old.id }];
      const second = node("n.second", "Second", {
        [SYSTEM_IDS.locksField]: [{ t: "ref", v: old.id }],
      });
      await plant(first, old, held, ...(placed ? [] : [source]), second);
      const before = await Effect.runPromise(first.store.loadEffect);
      await Effect.runPromise(first.store.closeEffect);
      const ctx = await openKb(root);
      expect(ctx.index.getNode(target)?.props[attachment]).toEqual(source.props[attachment]);
      for (const id of [second.id, old.id, target]) {
        expect(
          await invoke(ctx, {
            id: "node.update",
            input: { id, text: "Changed", force: true },
            actor: "cli",
          }),
        ).toMatchObject({ status: "failed", message: unreadableLockMessage(future) });
      }
      expect(await Effect.runPromise(ctx.store.loadEffect)).toEqual(before);
      await Effect.runPromise(ctx.store.closeEffect);
    });
  }
}
