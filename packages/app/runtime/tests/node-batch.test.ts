/**
 * `node.batch` is one write of several node writes (DESIGN.md → Batches of
 * writes): each call planned over what the calls before it wrote, the whole
 * committed once, and refused whole. Its promises are the action's, not a
 * backend's, so they hold over every store backend.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { seenOf, SYSTEM_IDS, type KbNode } from "@kb/model";
import { openKb } from "../src/session.ts";
import { invoke } from "../src/invoke.ts";
import { resetRegistryCache } from "../src/registry.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { STORE_BACKENDS, createStore } from "../src/store-selection.ts";

const LINE: KbNode = { id: "", text: "", props: {}, children: [], createdAt: "", updatedAt: "" };

/** What a caller saw who saw the line `n.kept` go with `text` in it. */
const sawLine = (text: string) =>
  seenOf([{ before: { ...LINE, id: "n.kept", text }, after: undefined }]);

describe.each([...STORE_BACKENDS])("node.batch over a %s store", (backend) => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "kb-node-batch-"));
    await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
    resetRegistryCache();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function opened() {
    const ctx = await openKb(root);
    const call = async (id: string, input: Record<string, unknown>) => {
      const receipt = await invoke(ctx, { id, input });
      if (receipt.status !== "succeeded") throw new Error(`${id}: ${receipt.message}`);
      return receipt.output;
    };
    await call("node.add", { id: "n.dest", text: "dest", parent: null });
    await call("node.add", { id: "n.kept", text: "kept", parent: "n.dest" });
    await call("node.add", { id: "n.a", text: "a", parent: null });
    await call("node.add", { id: "n.b", text: "b", parent: null });
    await call("node.add", { id: "n.c", text: "c", parent: "n.b" });
    const node = (id: string) => ctx.nodes.find((n) => n.id === id);
    return { ctx, call, node };
  }

  test("plans each call over what the ones before it wrote, and commits them as one transaction", async () => {
    const { ctx, node } = await opened();
    const head = ctx.log.head;
    const receipt = await invoke(ctx, {
      id: "node.batch",
      input: {
        calls: [
          // Two moves into one parent, in order: the second sees the first.
          { action: "node.update", input: { id: "n.a", parent: "n.dest", position: 1 } },
          { action: "node.update", input: { id: "n.b", parent: "n.dest", position: 2 } },
          {
            action: "node.update",
            input: {
              id: "n.a",
              setProps: [{ field: "sys.f.type", value: { t: "ref", v: "sys.tag" } }],
            },
          },
          { action: "node.add", input: { id: "n.ref", text: "", parent: null } },
          { action: "node.delete", input: { id: "n.kept" } },
        ],
      },
    });
    expect(receipt).toMatchObject({
      status: "succeeded",
      output: { ids: ["n.a", "n.b", "n.a", "n.ref", "n.kept"] },
    });
    expect(ctx.log.head).toBe(head + 1);
    expect(node("n.dest")?.children).toEqual(["n.a", "n.b"]);
    expect(node("n.b")?.children).toEqual(["n.c"]);
    expect(node("n.a")?.props[SYSTEM_IDS.typeField]).toEqual([{ t: "ref", v: "sys.tag" }]);
    expect(node("n.ref")).toBeDefined();
    expect(node("n.kept")).toBeUndefined();
    const ranks = ["n.a", "n.b"].map((id) => node(id)?.order ?? "");
    expect(ranks.toSorted()).toEqual(ranks);
  });

  test("is refused whole, naming the call, when any call fails", async () => {
    const { ctx, node } = await opened();
    const head = ctx.log.head;
    const receipt = await invoke(ctx, {
      id: "node.batch",
      input: {
        calls: [
          { action: "node.update", input: { id: "n.a", text: "renamed" } },
          { action: "node.delete", input: { id: "n.a" } },
          // The node the call before deleted is gone for this one.
          { action: "node.update", input: { id: "n.a", text: "again" } },
        ],
      },
    });
    const reason = "node not found: n.a";
    expect(receipt).toMatchObject({
      status: "failed",
      code: "not_found",
      message: `call 2: ${reason}`,
      details: { call: 2, reason, id: "n.a" },
    });
    expect(ctx.log.head).toBe(head);
    expect(node("n.a")?.text).toBe("a");
  });

  test("creates an add that names no id under the batch's id for its call", async () => {
    // A page commits a batch first and pushes the ids its commit answered
    // (`mints: "ids"`), so the server creates the nodes the page shows.
    const { ctx, node } = await opened();
    const calls = [
      { action: "node.update", input: { id: "n.a", text: "renamed" } },
      { action: "node.add", input: { text: "minted here", parent: "n.dest" } },
      { action: "node.add", input: { id: "n.own", text: "own id", parent: null } },
    ];
    const receipt = await invoke(ctx, {
      id: "node.batch",
      input: { calls, ids: ["n.a", "n.pushed", "n.own"] },
    });
    expect(receipt).toMatchObject({
      status: "succeeded",
      output: { ids: ["n.a", "n.pushed", "n.own"] },
    });
    expect(node("n.pushed")?.text).toBe("minted here");
    // One id per call, or none: a list that does not fit the calls is refused.
    const short = await invoke(ctx, { id: "node.batch", input: { calls, ids: ["n.a"] } });
    expect(short).toMatchObject({ status: "failed", code: "invalid_input" });
  });

  test("deletes nothing more for a node an earlier call already deleted, as node.delete does", async () => {
    const { ctx, node } = await opened();
    const head = ctx.log.head;
    const receipt = await invoke(ctx, {
      id: "node.batch",
      input: {
        calls: [
          // The parent takes its subtree with it; the child's own delete finds it gone.
          { action: "node.delete", input: { id: "n.b" } },
          { action: "node.delete", input: { id: "n.c" } },
        ],
      },
    });
    expect(receipt).toMatchObject({ status: "succeeded", output: { ids: ["n.b", "n.c"] } });
    expect(ctx.log.head).toBe(head + 1);
    expect(node("n.b")).toBeUndefined();
    expect(node("n.c")).toBeUndefined();
  });

  test("is refused whole when the commit refuses any part of it", async () => {
    const { ctx, node } = await opened();
    const head = ctx.log.head;
    const receipt = await invoke(ctx, {
      id: "node.batch",
      input: {
        calls: [
          { action: "node.update", input: { id: "n.a", text: "renamed" } },
          // A system node is its owner's to delete.
          { action: "node.delete", input: { id: "sys.field" } },
        ],
      },
    });
    expect(receipt).toMatchObject({ status: "failed", code: "forbidden" });
    expect(ctx.log.head).toBe(head);
    expect(node("n.a")?.text).toBe("a");
    expect(node("sys.field")).toBeDefined();
  });

  test("refuses a move of a node under its own subtree", async () => {
    const { ctx } = await opened();
    const receipt = await invoke(ctx, {
      id: "node.batch",
      input: { calls: [{ action: "node.update", input: { id: "n.b", parent: "n.c" } }] },
    });
    expect(receipt).toMatchObject({ status: "failed", code: "invalid_move" });
  });

  test.each(["child", "text", "value"] as const)(
    "refuses the entire conversion after a concurrent %s change",
    async (change) => {
      const { ctx, call } = await opened();
      await call("field.define", { id: "field.choice", name: "Choice" });
      await call("node.update", {
        id: "field.choice",
        setProps: [
          {
            field: SYSTEM_IDS.cardinalityField,
            value: { t: "ref", v: SYSTEM_IDS.cardinalityOne },
          },
        ],
      });
      await call("node.update", { id: "n.kept", text: ">Choice" });
      const other = await openKb(root);
      const value = { t: "str", v: "another tab's choice" } as const;
      const changes = {
        child: { id: "node.add", input: { id: "n.new", parent: "n.kept", text: "new child" } },
        text: { id: "node.update", input: { id: "n.kept", text: "new text" } },
        value: {
          id: "node.update",
          input: { id: "n.dest", setProps: [{ field: "field.choice", value }] },
        },
      };
      expect(await invoke(other, changes[change])).toMatchObject({ status: "succeeded" });
      const head = other.log.head;
      const receipt = await invoke(ctx, {
        id: "node.batch",
        seen: sawLine(">Choice"),
        input: {
          calls: [
            {
              action: "node.update",
              input: {
                id: "n.dest",
                requireUnset: ["field.choice"],
                setProps: [{ field: "field.choice", value: { t: "str", v: "" } }],
              },
            },
            { action: "node.delete", input: { id: "n.kept" } },
          ],
        },
      });
      expect(receipt).toMatchObject({ status: "failed", code: "conflict" });
      const after = await openKb(root);
      expect(after.log.head).toBe(head);
      const line = after.nodes.find((n) => n.id === "n.kept");
      const parent = after.nodes.find((n) => n.id === "n.dest");
      expect(line?.text).toBe(change === "text" ? "new text" : ">Choice");
      expect(line?.children).toEqual(change === "child" ? ["n.new"] : []);
      expect(parent?.props["field.choice"]).toEqual(change === "value" ? [value] : undefined);
    },
  );

  // GAP 01M7XMMCPA7H2R1P065TVCQNYC, closed: a field the line reuses keeps its
  // value only if it still holds one when the line is consumed.
  test("refuses reusing a field whose value another tab cleared before the line went", async () => {
    const { ctx, call, node } = await opened();
    await call("field.define", { id: "field.choice", name: "Choice" });
    const value = { t: "str", v: "kept value" } as const;
    await call("node.update", { id: "n.dest", setProps: [{ field: "field.choice", value }] });
    await call("node.update", { id: "n.kept", text: ">Choice" });
    const other = await openKb(root);
    const cleared = await invoke(other, {
      id: "node.update",
      input: { id: "n.dest", unsetProps: [{ field: "field.choice" }] },
    });
    expect(cleared).toMatchObject({ status: "succeeded" });
    const receipt = await invoke(ctx, {
      id: "node.batch",
      seen: sawLine(">Choice"),
      input: {
        calls: [
          { action: "node.update", input: { id: "n.dest", requireSet: ["field.choice"] } },
          { action: "node.delete", input: { id: "n.kept" } },
        ],
      },
    });
    expect(receipt).toMatchObject({ status: "failed", code: "conflict", details: { call: 0 } });
    expect(node("n.kept")?.text).toBe(">Choice");
  });

  test.each([false, true])(
    "mints the field and converts the line together (stale draft: %s)",
    async (stale) => {
      const { ctx, call, node } = await opened();
      await call("node.update", { id: "n.kept", text: stale ? "edited" : ">New field" });
      const head = ctx.log.head;
      const value = { t: "str", v: "" } as const;
      const receipt = await invoke(ctx, {
        id: "node.batch",
        seen: sawLine(">New field"),
        input: {
          calls: [
            { action: "field.define", input: { id: "field.new", name: "New field" } },
            {
              action: "node.update",
              input: {
                id: "n.dest",
                requireUnset: ["field.new"],
                setProps: [{ field: "field.new", value }],
              },
            },
            { action: "node.delete", input: { id: "n.kept" } },
          ],
        },
      });
      if (stale) {
        expect(receipt).toMatchObject({
          status: "failed",
          code: "conflict",
          details: { id: "n.kept" },
        });
        expect(ctx.log.head).toBe(head);
        expect(node("field.new")).toBeUndefined();
        expect(node("n.kept")?.text).toBe("edited");
        expect(node("n.dest")?.props["field.new"]).toBeUndefined();
      } else {
        expect(receipt).toMatchObject({ status: "succeeded" });
        expect(ctx.log.head).toBe(head + 1);
        expect(node("field.new")?.text).toBe("New field");
        expect(node("n.kept")).toBeUndefined();
        expect(node("n.dest")?.props["field.new"]).toEqual([value]);
      }
    },
  );
  test.each([false, true])(
    "defines a tag and tags a row with it as one transaction (stale row: %s)",
    async (stale) => {
      const { ctx, call, node } = await opened();
      await call("node.update", { id: "n.kept", text: stale ? "edited" : "kept" });
      const head = ctx.log.head;
      const tagged = { t: "ref", v: "tag.new" } as const;
      const receipt = await invoke(ctx, {
        id: "node.batch",
        input: {
          calls: [
            { action: "tag.define", input: { id: "tag.new", name: "New tag", extends: [] } },
            {
              action: "node.update",
              input: {
                id: "n.kept",
                expectedText: "kept",
                setProps: [{ field: SYSTEM_IDS.typeField, value: tagged }],
              },
            },
          ],
        },
      });
      if (stale) {
        // The row refused, the tag is not left behind.
        expect(receipt).toMatchObject({ status: "failed", code: "conflict", details: { call: 1 } });
        expect(ctx.log.head).toBe(head);
        expect(node("tag.new")).toBeUndefined();
      } else {
        expect(receipt).toMatchObject({
          status: "succeeded",
          output: { ids: ["tag.new", "n.kept"] },
        });
        expect(ctx.log.head).toBe(head + 1);
        expect(node("tag.new")?.text).toBe("New tag");
        expect(node("tag.new")?.props[SYSTEM_IDS.typeField]).toEqual([
          { t: "ref", v: SYSTEM_IDS.tag },
        ]);
        expect(node("n.kept")?.props[SYSTEM_IDS.typeField]).toEqual([tagged]);
      }
    },
  );
});
