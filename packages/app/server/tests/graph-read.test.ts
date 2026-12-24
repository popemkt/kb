/**
 * `GET /api/graph` is built once per state of the session: a second read of
 * an unchanged graph is the same bytes under the same entity tag, a client
 * holding that tag is answered `304`, and a write moves both.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { GraphSnapshotSchema, KbStore, type KbContext } from "@kb/contracts";
import { present } from "@kb/model";
import { persistEffect } from "@kb/operations";
import { invoke, openKb } from "@kb/runtime";
import { handleHttpRequest } from "../src/http.ts";
import { SubscriptionHub } from "../src/session.ts";
import { HTTP_WIRE } from "../src/guard.ts";

async function root(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kb-graph-read-"));
  await mkdir(join(dir, ".kb"), { recursive: true });
  return dir;
}

function get(headers: Record<string, string> = {}): Request {
  return new Request("http://127.0.0.1/api/graph", { headers });
}

/** The graph `ctx` holds, as the wire's schema reads it: what the kept text must never fall behind. */
function graphOf(ctx: KbContext) {
  const nodes = [...ctx.index.allNodes()].toSorted((a, b) => (a.id < b.id ? -1 : 1));
  const virtual = nodes.filter(({ id }) => ctx.index.isVirtual(id)).map(({ id }) => id);
  return GraphSnapshotSchema.parse({ rev: ctx.log.head, nodes, virtual });
}

describe("GET /api/graph", () => {
  test("is the graph the session holds, after each kind of write", async () => {
    const dir = await root();
    try {
      const ctx = await openKb(dir);
      const hub = new SubscriptionHub(ctx);
      const deps = { root: dir, page: "http://127.0.0.1:4321", ctx, hub };
      const read = async () => (await handleHttpRequest(get(), HTTP_WIRE, deps)).json();
      expect(await read()).toEqual(graphOf(ctx));

      const writes = [
        ["node.add", { id: "n.parent", text: "parent" }],
        ["node.add", { id: "n.child", text: "child", parent: "n.parent" }],
        ["node.update", { id: "n.child", text: "renamed" }],
        [
          "node.update",
          {
            id: "n.child",
            setProps: [{ field: "sys.f.description", value: { t: "str", v: "said" } }],
          },
        ],
        ["node.update", { id: "n.child", parent: null }],
        ["node.delete", { id: "n.parent" }],
      ] as const;
      for (const [id, input] of writes) {
        const res = await handleHttpRequest(
          new Request("http://127.0.0.1/api/action", {
            method: "POST",
            body: JSON.stringify({ id, input }),
          }),
          HTTP_WIRE,
          deps,
        );
        expect(await res.json()).toMatchObject({ status: "succeeded" });
        expect(await read()).toEqual(graphOf(ctx));
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("writes out after an edit only what the edit changed", async () => {
    const dir = await root();
    try {
      const ctx = await openKb(dir);
      const hub = new SubscriptionHub(ctx);
      const text = () => new TextDecoder().decode(hub.graph.sentIn(null).bytes);
      const ran = async (id: string, input: unknown) =>
        expect((await invoke(ctx, { id, input })).status).toBe("succeeded");
      await ran("node.add", { id: "n.one", text: "one" });
      text();
      await ran("node.update", { id: "n.one", text: "two" });

      const stringify = spyOn(JSON, "stringify");
      expect(text()).toContain('"text":"two"');
      // The node and the list of virtual ids.
      expect(stringify).toHaveBeenCalledTimes(2);
      stringify.mockRestore();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("is the graph the index holds, also when a writer changed the node it held in place", async () => {
    const dir = await root();
    try {
      const ctx = await openKb(dir);
      const hub = new SubscriptionHub(ctx);
      const deps = { root: dir, page: "http://127.0.0.1:4321", ctx, hub };
      const read = async () => (await handleHttpRequest(get(), HTTP_WIRE, deps)).json();
      expect(
        (await invoke(ctx, { id: "node.add", input: { id: "n.one", text: "one" } })).status,
      ).toBe("succeeded");
      expect(await read()).toEqual(graphOf(ctx));

      const held = present(ctx.index.getNode("n.one"), "the node just added");
      held.text = "two";
      await Effect.runPromise(
        persistEffect(ctx, { upserts: [held], deletes: [] }).pipe(
          Effect.provideService(KbStore, ctx.store),
        ),
      );
      expect(ctx.index.getNode("n.one")).toBe(held);
      expect(await read()).toEqual(graphOf(ctx));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("is built once per state, revalidates to 304, and moves with a write", async () => {
    const dir = await root();
    try {
      const ctx = await openKb(dir);
      const hub = new SubscriptionHub(ctx);
      const deps = { root: dir, page: "http://127.0.0.1:4321", ctx, hub };
      const allNodes = spyOn(ctx.index, "allNodes");

      const first = await handleHttpRequest(get(), HTTP_WIRE, deps);
      const second = await handleHttpRequest(get(), HTTP_WIRE, deps);
      const tag = first.headers.get("etag");
      expect(tag).not.toBeNull();
      expect(second.headers.get("etag")).toBe(tag);
      expect(first.headers.get("cache-control")).toBe("no-cache");
      expect(await second.text()).toBe(await first.text());
      expect(allNodes).toHaveBeenCalledTimes(1);

      const held = await handleHttpRequest(get({ "if-none-match": tag ?? "" }), HTTP_WIRE, deps);
      expect(held.status).toBe(304);

      const added = await handleHttpRequest(
        new Request("http://127.0.0.1/api/action", {
          method: "POST",
          body: JSON.stringify({ id: "node.add", input: { text: "moved", id: "n.moved" } }),
        }),
        HTTP_WIRE,
        deps,
      );
      expect(((await added.json()) as { status: string }).status).toBe("succeeded");

      const after = await handleHttpRequest(get({ "if-none-match": tag ?? "" }), HTTP_WIRE, deps);
      expect(after.status).toBe(200);
      expect(after.headers.get("etag")).not.toBe(tag);
      const body = (await after.json()) as { rev: number; nodes: { id: string }[] };
      expect(body.rev).toBe(ctx.log.head);
      expect(body.nodes.some((n) => n.id === "n.moved")).toBe(true);
      allNodes.mockRestore();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
