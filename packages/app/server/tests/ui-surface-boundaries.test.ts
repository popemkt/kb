import { describe, expect, spyOn, test } from "bun:test";
import { present } from "@kb/model";
import { mkdir, mkdtemp, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { openKb } from "@kb/runtime";
import { ActionResponseSchema, WIRE_PROTOCOL } from "@kb/contracts";
import * as assets from "../src/assets.ts";
import { handleHttpRequest } from "../src/http.ts";
import { UI_DIST } from "../src/paths.ts";
import { listSavedQueries, savedQueryNodes } from "../src/saved-queries.ts";
import { rowsHash, SubscriptionHub } from "../src/session.ts";
import { HTTP_WIRE, PROGRAM } from "../src/guard.ts";

const { assetContentType, serveKbAsset, serveStatic } = assets;

describe("ui assets boundary", () => {
  test("assetContentType maps known media and falls back", () => {
    expect(assetContentType("/x/a.PNG")).toBe("image/png");
    expect(assetContentType("/x/clip.webm")).toBe("video/webm");
    expect(assetContentType("/x/note.weird")).toBe("application/octet-stream");
  });

  test("serveKbAsset rejects traversal, missing files, and symlink escapes", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-ui-assets-"));
    await mkdir(join(root, ".kb", "assets"), { recursive: true });
    await writeFile(join(root, ".kb", "assets", "ok.png"), "png-bytes");
    await writeFile(join(root, ".kb", "assets", "inner.png"), "inner");
    await writeFile(join(root, "outside.txt"), "secret");
    await symlink(join(root, "outside.txt"), join(root, ".kb", "assets", "escape.png"));
    await symlink(
      join(root, ".kb", "assets", "inner.png"),
      join(root, ".kb", "assets", "alias.png"),
    );

    const ok = await serveKbAsset(root, "/assets/ok.png");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Content-Type")).toBe("image/png");
    expect(await ok.text()).toBe("png-bytes");

    const missing = await serveKbAsset(root, "/assets/nope.png");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("Content-Type")).toBeNull();
    expect(await missing.text()).toBe("not found");

    const traversal = await serveKbAsset(root, "/assets/../nodes.jsonl");
    expect(traversal.status).toBe(403);
    expect(traversal.headers.get("Content-Type")).toBeNull();
    expect(await traversal.text()).toBe("forbidden");

    const escape = await serveKbAsset(root, "/assets/escape.png");
    expect(escape.status).toBe(403);

    // In-root symlink is allowed when the canonical target stays contained.
    const alias = await serveKbAsset(root, "/assets/alias.png");
    expect(alias.status).toBe(200);
    expect(await alias.text()).toBe("inner");
  });

  test("serveStatic returns null when UI dist is absent; blocks symlink escapes", async () => {
    // UI_DIST may or may not exist in this checkout; when missing, null.
    // When present, a traversal outside dist is forbidden.
    const missingBuild = !(await Bun.file(join(UI_DIST, "index.html")).exists());
    if (missingBuild) {
      expect(await serveStatic("/")).toBeNull();
    } else {
      const forbidden = await serveStatic("/../package.json");
      expect(forbidden?.status).toBe(403);
      expect(forbidden?.headers.get("Content-Type")).toBeNull();
      const spa = await serveStatic("/some/client/route");
      expect(spa?.status).toBe(200);
      expect(spa?.headers.get("Content-Security-Policy")).toBe("frame-ancestors 'self'");
      // index.html is revalidated, never kept blind (DESIGN-UI.md → Delivery).
      expect(spa?.headers.get("Cache-Control")).toBe("no-cache");
      expect(spa?.headers.get("ETag")).toMatch(/^W\//);

      // Canonical-path containment: symlink under dist → outside file → 403.
      const outside = join(tmpdir(), `kb-ui-static-escape-${Date.now()}.txt`);
      await writeFile(outside, "secret-static");
      const linkName = `__escape_symlink_${Date.now()}.txt`;
      const linkPath = join(UI_DIST, linkName);
      try {
        await symlink(outside, linkPath);
        const escaped = await serveStatic(`/${linkName}`);
        expect(escaped?.status).toBe(403);
        expect(escaped?.headers.get("Content-Type")).toBeNull();
      } finally {
        await unlink(linkPath).catch(() => {});
        await unlink(outside).catch(() => {});
      }
    }
  });
});

/** The `hello` frame a hub greets a local program's connection with. */
async function hello(hub: SubscriptionHub): Promise<unknown> {
  const frames: string[] = [];
  const send = (text: string) => Effect.sync(() => void frames.push(text));
  await Effect.runPromise(hub.addClient("c1", send, PROGRAM));
  hub.dispose();
  return JSON.parse(present(frames[0], "the hello frame"));
}

/** The `person` frame a hub greets a local program's connection with. */
async function greeted(hub: SubscriptionHub): Promise<unknown> {
  const frames: string[] = [];
  const send = (text: string) =>
    Effect.sync(() => {
      frames.push(text);
    });
  await Effect.runPromise(hub.addClient("c1", send, PROGRAM));
  hub.dispose();
  return JSON.parse(present(frames[1], "the person frame"));
}

describe("who may frame the page", () => {
  test("its own origin, and each origin kb ui --embed-origin names", () => {
    expect(assets.frameAncestors([])).toBe("frame-ancestors 'self'");
    expect(assets.frameAncestors(["https://bb.example", "http://localhost:3000"])).toBe(
      "frame-ancestors 'self' https://bb.example http://localhost:3000",
    );
  });

  test("each connection is told what an embedder may have, and nothing when no origin may frame it", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-ui-embed-"));
    await mkdir(join(root, ".kb"), { recursive: true });
    const ctx = await openKb(root);
    expect(
      await greeted(
        new SubscriptionHub(ctx, undefined, {
          origins: ["https://bb.example"],
          scripts: ["https://bb.example/bridge.js"],
        }),
      ),
    ).toEqual({
      op: "person",
      person: null,
      embedding: { origins: ["https://bb.example"], scripts: ["https://bb.example/bridge.js"] },
    });
    expect(await greeted(new SubscriptionHub(ctx))).toEqual({ op: "person", person: null });
  });
});

describe("what a connection is told first", () => {
  test("is the wire protocol the server speaks, whatever build it serves", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-ui-hello-"));
    await mkdir(join(root, ".kb"), { recursive: true });
    const ctx = await openKb(root);
    const hub = new SubscriptionHub(ctx);
    expect(await hello(hub)).toEqual({
      op: "hello",
      rev: ctx.log.head,
      protocol: WIRE_PROTOCOL,
      manifest: hub.manifest,
    });
  });

  test("names the manifest it stands at: another after each change, and in another server", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-ui-manifest-"));
    await mkdir(join(root, ".kb"), { recursive: true });
    const ctx = await openKb(root);
    const hub = new SubscriptionHub(ctx);
    const first = hub.manifest;
    const frames: string[] = [];
    const send = (text: string) => Effect.sync(() => void frames.push(text));
    await Effect.runPromise(hub.addClient("c1", send, PROGRAM));
    expect(hub.manifest).toBe(first);
    await Effect.runPromise(hub.manifestChanged());
    expect(hub.manifest).not.toBe(first);
    expect(JSON.parse(present(frames.at(-1), "the announcement"))).toEqual({
      op: "manifest-changed",
      manifest: hub.manifest,
    });
    expect(new SubscriptionHub(ctx).manifest).not.toBe(first);
    hub.dispose();
  });
});

describe("ui saved-queries boundary", () => {
  test("listSavedQueries reads sorted .edn names", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-ui-sq-"));
    await mkdir(join(root, ".kb", "queries"), { recursive: true });
    await writeFile(join(root, ".kb", "queries", "zeta.edn"), "[:find ?x]");
    await writeFile(join(root, ".kb", "queries", "alpha.edn"), "[:find ?y]");
    await writeFile(join(root, ".kb", "queries", "skip.txt"), "nope");

    const listed = await listSavedQueries(root);
    expect(listed.map((q) => q.name)).toEqual(["alpha", "zeta"]);
    expect(listed[0]?.edn).toContain("?y");
  });

  test("savedQueryNodes builds virtual root + children", () => {
    const nodes = savedQueryNodes([{ name: "t", edn: " [:find ?id] " }]);
    expect(nodes.map((n) => n.id)).toEqual(["sys.queries", "sys.query.t"]);
    expect(nodes[0]?.children).toEqual(["sys.query.t"]);
  });
});

describe("ui session boundary", () => {
  test("rowsHash is stable per row set", () => {
    expect(rowsHash([["x"]])).toBe(rowsHash([["x"]]));
    expect(rowsHash([["x"]])).not.toBe(rowsHash([["y"]]));
  });

  test("session cleanup removes client; malformed messages become error frames", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-ui-sess-"));
    await mkdir(join(root, ".kb"), { recursive: true });
    const ctx = await openKb(root);
    const hub = new SubscriptionHub(ctx);
    const frames: string[] = [];
    const send = (text: string) =>
      Effect.sync(() => {
        frames.push(text);
      });

    await Effect.runPromise(hub.addClient("c1", send, PROGRAM));
    expect(hub.clientCount).toBe(1);
    // rev 1, not 0: `rev` is the store's durable counter now, and opening a
    // fresh root seeds it — which is a recorded transaction like any other.
    expect(JSON.parse(present(frames[0], "expected frames[0]"))).toEqual({
      op: "hello",
      rev: 1,
      protocol: WIRE_PROTOCOL,
      manifest: hub.manifest,
    });
    // Then who the server takes the connection to be: a local program is nobody's.
    expect(JSON.parse(present(frames[1], "expected frames[1]"))).toEqual({
      op: "person",
      person: null,
    });
    expect(JSON.parse(present(frames[2], "expected frames[2]"))).toEqual({
      op: "extension-watch",
      folder: null,
    });
    frames.splice(1, 2);

    await Effect.runPromise(hub.handleMessage("c1", "not-json{{{"));
    expect(JSON.parse(present(frames[1], "expected frames[1]"))).toMatchObject({
      op: "error",
      code: "invalid_json",
    });

    await Effect.runPromise(hub.handleMessage("c1", JSON.stringify({ op: "subscribe" })));
    expect(JSON.parse(present(frames[2], "expected frames[2]"))).toMatchObject({
      op: "error",
      code: "invalid_message",
    });

    // Malformed EDN on a valid subscribe yields a query_error frame, never a
    // crash or a bogus rows push (C4 datalog-input classification at the WS edge).
    await Effect.runPromise(
      hub.handleMessage("c1", JSON.stringify({ op: "subscribe", id: "s1", query: "not [valid" })),
    );
    expect(JSON.parse(present(frames[3], "expected frames[3]"))).toMatchObject({
      op: "error",
      id: "s1",
      code: "query_error",
    });

    await Effect.runPromise(hub.removeClient("c1"));
    expect(hub.clientCount).toBe(0);

    // Messages after remove are no-ops (no throw, no frame).
    const before = frames.length;
    await Effect.runPromise(hub.handleMessage("c1", JSON.stringify({ op: "ping" })));
    expect(frames.length).toBe(before);
  });
});

describe("ui http boundary", () => {
  test("route Content-Types match pre-Effect Response.json / bare text", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-ui-http-ct-"));
    await mkdir(join(root, ".kb", "queries"), { recursive: true });
    await writeFile(join(root, ".kb", "queries", "q.edn"), "[:find ?x]");
    const ctx = await openKb(root);
    const hub = new SubscriptionHub(ctx);
    const deps = { root, page: "http://127.0.0.1:4321", ctx, hub };
    const jsonCt = "application/json;charset=utf-8";

    const graph = await handleHttpRequest(
      new Request("http://127.0.0.1/api/graph"),
      HTTP_WIRE,
      deps,
    );
    expect(graph.status).toBe(200);
    expect(graph.headers.get("Content-Type")).toBe(jsonCt);

    const queries = await handleHttpRequest(
      new Request("http://127.0.0.1/api/queries"),
      HTTP_WIRE,
      deps,
    );
    expect(queries.status).toBe(200);
    expect(queries.headers.get("Content-Type")).toBe(jsonCt);

    const manifest = await handleHttpRequest(
      new Request("http://127.0.0.1/api/manifest"),
      HTTP_WIRE,
      deps,
    );
    expect(manifest.status).toBe(200);
    expect(manifest.headers.get("Content-Type")).toBe(jsonCt);

    const api404 = await handleHttpRequest(
      new Request("http://127.0.0.1/api/nope"),
      HTTP_WIRE,
      deps,
    );
    expect(api404.status).toBe(404);
    expect(api404.headers.get("Content-Type")).toBeNull();
    expect(await api404.text()).toBe("not found");

    const badJson = await handleHttpRequest(
      new Request("http://127.0.0.1/api/action", {
        method: "POST",
        body: "not-json",
        headers: { "content-type": "application/json" },
      }),
      HTTP_WIRE,
      deps,
    );
    expect(badJson.status).toBe(400);
    expect(badJson.headers.get("Content-Type")).toBe(jsonCt);
    const badBody = (await badJson.json()) as { code: string };
    expect(badBody.code).toBe("invalid_input");

    const fallback = await handleHttpRequest(new Request("http://127.0.0.1/"), HTTP_WIRE, deps);
    // Built UI → 200 SPA; unbuilt → 503 ui_not_built.
    if (fallback.status === 503) {
      expect(fallback.headers.get("Content-Type")).toBe(jsonCt);
      const body = (await fallback.json()) as { error: string };
      expect(body.error).toBe("ui_not_built");
    } else {
      expect(fallback.status).toBe(200);
    }
  });

  test("an action's answer names the manifest from before it ran, so one that moved meanwhile is news", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-ui-http-manifest-"));
    await mkdir(join(root, ".kb"), { recursive: true });
    const ctx = await openKb(root);
    const hub = new SubscriptionHub(ctx);
    const deps = { root, page: "http://127.0.0.1:4321", ctx, hub };
    const call = async (invocation: unknown) => {
      const answer = await handleHttpRequest(
        new Request("http://127.0.0.1/api/action", {
          method: "POST",
          body: JSON.stringify(invocation),
          headers: { "content-type": "application/json" },
        }),
        HTTP_WIRE,
        deps,
      );
      return ActionResponseSchema.parse(await answer.json());
    };
    const before = hub.manifest;
    expect(await call({ id: "kb.manifest", input: {} })).toMatchObject({ manifest: before });
    const off = ctx.log.subscribe(() => Effect.runSync(hub.manifestChanged()));
    expect(await call({ id: "node.add", input: { text: "a note" } })).toMatchObject({
      status: "succeeded",
      manifest: before,
    });
    off();
    expect(hub.manifest).not.toBe(before);
    expect(await call({ id: "kb.manifest", input: {} })).toMatchObject({ manifest: hub.manifest });
    hub.dispose();
  });

  test("rejected serveKbAssetEffect becomes controlled 500 (not handler reject)", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-ui-http-500-"));
    await mkdir(join(root, ".kb"), { recursive: true });
    const ctx = await openKb(root);
    const hub = new SubscriptionHub(ctx);

    const spy = spyOn(assets, "serveKbAssetEffect").mockImplementation(() =>
      Effect.die(new Error("asset-read-failed")),
    );
    try {
      const res = await handleHttpRequest(new Request("http://127.0.0.1/assets/x.png"), HTTP_WIRE, {
        root,
        page: "http://127.0.0.1:4321",
        ctx,
        hub,
      });
      expect(res.status).toBe(500);
      expect(res.headers.get("Content-Type")).toBe("application/json;charset=utf-8");
      const body = (await res.json()) as {
        status: string;
        code: string;
        message: string;
      };
      expect(body).toEqual({
        status: "failed",
        code: "internal",
        message: "asset-read-failed",
      });
    } finally {
      spy.mockRestore();
    }
  });

  test("GET /api/queries stays 200 when a directory is named *.edn", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-ui-sq-dir-"));
    await mkdir(join(root, ".kb", "queries", "dir.edn"), { recursive: true });
    await writeFile(join(root, ".kb", "queries", "good.edn"), "[:find ?x]");
    const ctx = await openKb(root);
    const hub = new SubscriptionHub(ctx);

    const queries = await handleHttpRequest(
      new Request("http://127.0.0.1/api/queries"),
      HTTP_WIRE,
      {
        root,
        page: "http://127.0.0.1:4321",
        ctx,
        hub,
      },
    );
    expect(queries.status).toBe(200);
    const body = (await queries.json()) as { name: string }[];
    expect(body.map((q) => q.name)).toEqual(["good"]);
  });

  test("POST /api/action graph.query malformed EDN returns invalid_input receipt", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-ui-http-badq-"));
    await mkdir(join(root, ".kb", "queries"), { recursive: true });
    const ctx = await openKb(root);
    const hub = new SubscriptionHub(ctx);

    const res = await handleHttpRequest(
      new Request("http://127.0.0.1/api/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: "graph.query", input: { query: "not [valid" } }),
      }),
      HTTP_WIRE,
      { root, page: "http://127.0.0.1:4321", ctx, hub },
    );
    expect(res.status).toBe(200);
    const receipt = (await res.json()) as {
      status: string;
      code: string;
      message: string;
    };
    expect(receipt.status).toBe("failed");
    expect(receipt.code).toBe("invalid_input");
  });

  test("POST /api/action node.add minting a sys.* id is forbidden", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-ui-http-sys-"));
    await mkdir(join(root, ".kb", "queries"), { recursive: true });
    const ctx = await openKb(root);
    const hub = new SubscriptionHub(ctx);

    const res = await handleHttpRequest(
      new Request("http://127.0.0.1/api/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: "node.add",
          input: { text: "evil", id: "sys.evil" },
        }),
      }),
      HTTP_WIRE,
      { root, page: "http://127.0.0.1:4321", ctx, hub },
    );
    expect(res.status).toBe(200);
    const receipt = (await res.json()) as { status: string; code: string };
    expect(receipt.status).toBe("failed");
    expect(receipt.code).toBe("forbidden");
  });

  test("POST /api/action node.update on a missing field id returns not_found", async () => {
    // Mirrors the CLI `field type no-such-field` contract at the HTTP edge:
    // the "equivalent action" (node.update targeting the field id) resolves
    // the id server-side and must fail with not_found, not internal.
    const root = await mkdtemp(join(tmpdir(), "kb-ui-http-nf-"));
    await mkdir(join(root, ".kb", "queries"), { recursive: true });
    const ctx = await openKb(root);
    const hub = new SubscriptionHub(ctx);

    const res = await handleHttpRequest(
      new Request("http://127.0.0.1/api/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: "node.update",
          input: {
            id: "no-such-field-id",
            setProps: [{ field: "sys.f.fieldType", value: { t: "str", v: "text" } }],
          },
        }),
      }),
      HTTP_WIRE,
      { root, page: "http://127.0.0.1:4321", ctx, hub },
    );
    expect(res.status).toBe(200);
    const receipt = (await res.json()) as { status: string; code: string };
    expect(receipt.status).toBe("failed");
    expect(receipt.code).toBe("not_found");
  });
});
