/** Extend a real declaration before either the CLI or the server reads the build. */
import { expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { VERSE_FORMAT } from "@kb/extension-test-kit";
import type { PlannedAction } from "../src/map.ts";
import { galleryExtension } from "@kb/gallery";

Object.assign(galleryExtension, { textFormats: [VERSE_FORMAT] });
const { programFor } = await import("../src/cli.ts");
const { bundledFold } = await import("@kb/bundled");
const { actionDefinitionEffect, invokeReceiptEffect, kbRuntimeLayer, openKb } =
  await import("@kb/runtime");
const { mapAddTree, mapExport } = await import("../src/map.ts");

for (const name of ["add", "export"]) {
  const program = await programFor(["bun", "kb", name]);
  const command = program.commands.find((cmd) => cmd.name() === name);
  expect(command?.options.find((option) => option.long === "--format")?.description).toContain(
    VERSE_FORMAT.id,
  );
}

const { nodes, owners } = bundledFold();
const optionId = "sys.outline.copy.format.gallery.verse";
expect(nodes.find((node) => node.id === "sys.f.outline.copy.format")?.children).toContain(optionId);
expect(owners.get(optionId)).toBe("gallery");

const root = await mkdtemp(join(tmpdir(), "kb-text-formats-"));
try {
  const ctx = await openKb(root);
  const env = kbRuntimeLayer(ctx);
  for (const id of ["node.addTree", "node.export"]) {
    const def = await Effect.runPromise(actionDefinitionEffect(ctx, id).pipe(Effect.provide(env)));
    expect(def?.description).toContain(VERSE_FORMAT.id);
    if (id === "node.addTree") {
      expect(def?.description).toContain("Start each verse with >.");
      expect(def?.description).not.toContain("nested `- ` items");
    }
  }
  const run = (call: PlannedAction) =>
    Effect.runPromise(
      invokeReceiptEffect(ctx, { ...call, actor: "human" }).pipe(Effect.provide(env)),
    );
  const added = await run(mapAddTree({ outline: "> Dawn", parent: null }));
  expect(added.status).toBe("succeeded");
  const node = ctx.nodes.find((n) => n.text === "Dawn");
  if (!node) throw new Error("the default reader did not create Dawn");
  expect(
    await run(mapExport({ ids: [node.id], format: VERSE_FORMAT.id, children: true, fields: true })),
  ).toMatchObject({
    status: "succeeded",
    output: { format: VERSE_FORMAT.id, mediaType: VERSE_FORMAT.mediaType, text: "> Dawn" },
  });
} finally {
  await rm(root, { recursive: true, force: true });
}
