/**
 * What `node.delete` takes and what it answers (DESIGN.md → Operations). The
 * promises are the action's, not a backend's, so they hold over every store
 * backend.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { ActionReceipt } from "@kb/contracts";
import type { KbNode } from "@kb/model";
import { invoke } from "../src/invoke.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { resetRegistryCache } from "../src/registry.ts";
import { openKb } from "../src/session.ts";
import { createStore, STORE_BACKENDS } from "../src/store-selection.ts";

const AT = "2020-01-01T00:00:00.000Z";
const node = (id: string, ...children: string[]): KbNode => ({
  id,
  text: id,
  props: {},
  children,
  createdAt: AT,
  updatedAt: AT,
});

describe.each([...STORE_BACKENDS])("node.delete over a %s store", (backend) => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "kb-node-delete-"));
    await Effect.runPromise(createStore(root, backend).pipe(Effect.provide(bunFileSystemLayer)));
    resetRegistryCache();
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** A session over a store that holds `nodes`, as whoever wrote them left them. */
  async function opened(...nodes: KbNode[]) {
    const ctx = await openKb(root);
    await Effect.runPromise(ctx.store.commitEffect({ upserts: nodes, deletes: [] }, { at: AT }));
    ctx.log.refresh();
    const remove = (id: string): Promise<ActionReceipt> =>
      invoke(ctx, { id: "node.delete", input: { id } });
    const held = () =>
      Object.fromEntries(
        ctx.nodes.flatMap(({ id, children }) => (id.startsWith("n.") ? [[id, children]] : [])),
      );
    return { ctx, remove, held };
  }

  test("takes the node with everything under it out of its list, in one transaction", async () => {
    const { ctx, remove, held } = await opened(
      node("n.top", "n.a", "n.b", "n.c"),
      node("n.a"),
      node("n.b", "n.b1", "n.b2"),
      node("n.b1", "n.b11"),
      node("n.b11"),
      node("n.b2"),
      node("n.c"),
    );
    const { head } = ctx.log;
    expect(await remove("n.b")).toMatchObject({ output: { id: "n.b", outcome: "deleted" } });
    expect(held()).toEqual({ "n.top": ["n.a", "n.c"], "n.a": [], "n.c": [] });
    expect(ctx.log.head).toBe(head + 1);
  });

  test("answers absent for a node that is not there, and writes nothing", async () => {
    const { ctx, remove, held } = await opened(node("n.top", "n.a"), node("n.a"));
    expect(await remove("n.a")).toMatchObject({ output: { outcome: "deleted" } });
    const { head } = ctx.log;
    const state = await Effect.runPromise(ctx.store.fingerprint);
    expect(state).not.toBeNull();
    for (const id of ["n.a", "n.never", "sys.never"])
      expect(await remove(id)).toMatchObject({
        status: "succeeded",
        output: { id, outcome: "absent" },
      });
    expect(ctx.log.head).toBe(head);
    expect(await Effect.runPromise(ctx.store.fingerprint)).toEqual(state);
    expect(held()).toEqual({ "n.top": [] });
  });

  test("takes a node a hand edit left in two lists out of both", async () => {
    const { remove, held } = await opened(node("n.x", "n.a"), node("n.y", "n.a"), node("n.a"));
    expect(await remove("n.a")).toMatchObject({ output: { outcome: "deleted" } });
    expect(held()).toEqual({ "n.x": [], "n.y": [] });
  });

  test("takes a node that is gone out of a list that still names it, which mends the list", async () => {
    const { ctx, remove, held } = await opened(node("n.top", "n.a", "n.gone"), node("n.a"));
    const add = (id: string) =>
      invoke(ctx, { id: "node.add", input: { id, text: "", parent: "n.top" } });
    expect(await add("n.b")).toMatchObject({
      status: "failed",
      message: expect.stringContaining("n.top references missing child n.gone"),
    });
    const { head } = ctx.log;
    expect(await remove("n.gone")).toMatchObject({ output: { id: "n.gone", outcome: "absent" } });
    expect(held()).toEqual({ "n.top": ["n.a"], "n.a": [] });
    expect(ctx.log.head).toBe(head + 1);
    expect(await add("n.b")).toMatchObject({ status: "succeeded" });
    expect(held()).toEqual({ "n.top": ["n.a", "n.b"], "n.a": [], "n.b": [] });
  });

  test("mends a list that names several nodes that are gone in one batch", async () => {
    const { ctx, remove, held } = await opened(
      node("n.top", "n.gone", "n.a", "n.lost"),
      node("n.a"),
    );
    // One at a time leaves the other in the list, which no write may.
    expect(await remove("n.gone")).toMatchObject({
      status: "failed",
      message: expect.stringContaining("n.top references missing child n.lost"),
    });
    const calls = ["n.gone", "n.lost"].map((id) => ({ action: "node.delete", input: { id } }));
    expect(await invoke(ctx, { id: "node.batch", input: { calls } })).toMatchObject({
      status: "succeeded",
      output: { ids: ["n.gone", "n.lost"] },
    });
    expect(held()).toEqual({ "n.top": ["n.a"], "n.a": [] });
  });
});
