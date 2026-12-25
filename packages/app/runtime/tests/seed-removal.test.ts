/**
 * A person's removal of what kb ships lasts (DESIGN.md → Extension families,
 * "A deliberate removal suppresses its seed default"): deleted, a seeded node
 * stays gone when the store is opened again, and written back, it stays.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { ActionReceipt } from "@kb/contracts";
import { isSysPrefixed } from "@kb/model";
import { invoke } from "../src/invoke.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { openKb } from "../src/session.ts";
import { STORE_BACKENDS, createStore } from "../src/store-selection.ts";

function succeeded(receipt: ActionReceipt): void {
  if (receipt.status !== "succeeded") throw new Error(JSON.stringify(receipt));
}

for (const backend of STORE_BACKENDS) {
  describe(`seeded nodes a person deletes (${backend})`, () => {
    test("stay gone when the store is opened again, and stay once written back", async () => {
      const root = await mkdtemp(join(tmpdir(), "kb-seed-removal-"));
      try {
        await Effect.runPromise(
          createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)),
        );
        const ctx = await openKb(root);
        const placed = new Set(ctx.nodes.flatMap((node) => node.children));
        const editable = ctx.nodes.filter(({ id }) => !isSysPrefixed(id) && !placed.has(id));
        expect(editable.map(({ id }) => id)).toEqual(expect.arrayContaining(["pinned", "views"]));
        for (const { id } of editable) {
          succeeded(
            await invoke(ctx, { id: "node.delete", input: { id, descendants: "cascade" } }),
          );
        }

        const reopened = await openKb(root);
        const held = new Set(reopened.nodes.map(({ id }) => id));
        expect(editable.filter(({ id }) => held.has(id))).toEqual([]);

        succeeded(
          await invoke(reopened, {
            id: "node.add",
            input: { id: "views", text: "Views", parent: null },
          }),
        );
        const again = await openKb(root);
        expect(again.nodes.some(({ id }) => id === "views")).toBe(true);
        expect(again.nodes.some(({ id }) => id === "pinned")).toBe(false);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  });
}
