import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { BUNDLED_DECLARATIONS } from "@kb/bundled";
import { defineExtension } from "@kb/contracts";
import { invokeReceiptWith, isomorphicActionsFor } from "@kb/operations";
import { TextFormats } from "@kb/outline-paste";
import { kbRuntimeLayer, openKb } from "@kb/runtime";
import { mapAddTree, mapExport, type PlannedAction } from "../src/map.ts";

test("another family's format appears in paste, CLI import and export without loading its plugin", async () => {
  const extra = defineExtension({
    name: "verse",
    label: "Verse",
    optional: { byDefault: "off" },
    textFormats: [
      {
        id: "verse",
        label: "Verse",
        mediaType: "text/x-verse",
        pastePattern: "^> ",
        read: (text) => ({
          ok: true,
          words: [],
          items: [{ line: 1, text: text.slice(2), tags: [], fields: [], children: [] }],
        }),
        write: (items) => items.map((item) => "> " + item.text).join("\n"),
      },
    ],
  });
  const formats = new TextFormats([...BUNDLED_DECLARATIONS, extra]);
  const actions = new Map(isomorphicActionsFor(formats).map((action) => [action.def.id, action]));
  expect(formats.paste("> Dawn")).toEqual({ tree: "> Dawn", format: "verse" });
  expect(formats.paste("Dawn")).toBeNull();
  expect(formats.choices("read", "ids")).toContain("verse");
  expect(formats.choices("write", "ids")).toContain("verse");
  for (const id of ["node.addTree", "node.export"]) {
    expect(actions.get(id)?.def.description).toContain("verse");
  }

  const root = await mkdtemp(join(tmpdir(), "kb-text-formats-"));
  try {
    const ctx = await openKb(root);
    const run = (call: PlannedAction) =>
      Effect.runPromise(
        invokeReceiptWith(actions, ctx, { ...call, actor: "human" }).pipe(
          Effect.provide(kbRuntimeLayer(ctx)),
        ),
      );
    const added = await run(mapAddTree({ outline: "> Dawn", format: "verse", parent: null }));
    expect(added.status).toBe("succeeded");
    const node = ctx.nodes.find((n) => n.text === "Dawn");
    if (!node) throw new Error("the new reader did not create Dawn");
    expect(
      await run(mapExport({ ids: [node.id], format: "verse", children: true, fields: true })),
    ).toMatchObject({
      status: "succeeded",
      output: { format: "verse", mediaType: "text/x-verse", text: "> Dawn" },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
