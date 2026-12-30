import { KB_SOURCE_BIN, until } from "@kb/test-kit";
/**
 * Live sync across processes: a running `kb ui`, a `kb add` from a second
 * process, and the write reaching the UI's watchers as a `tx` frame.
 *
 * Everything else under this directory drives `ingestExternalWrite` by hand,
 * which proves the ingest and never the trigger. The trigger depends on what
 * the platform reports: on macOS an atomic replace (`tmp` → `nodes.jsonl`) is
 * reported under the temp name, and a burst coalesces to whichever single name
 * the platform picked, so a watcher that trusted event filenames would miss
 * every JSONL commit. Only a real second process, writing the way the CLI
 * writes, exercises that — for each backend, because each writes its files
 * differently.
 *
 * And a store another process converts under a running `kb ui`: no write the
 * server answers for is one the converted store lacks.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import type { ServerMessage } from "@kb/contracts";
import { childProcessEnv } from "@kb/runtime";
import { startUi, type UiServerHandle } from "../src/index.ts";

const CLI = KB_SOURCE_BIN;

type TxFrame = Extract<ServerMessage, { op: "tx" }>;

async function kb(root: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawn([CLI, "--root", root, ...args], {
    // The run's scratch home store (`KB_HOME`, test-kit test-home.ts) is the child's too.
    env: childProcessEnv("kb"),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`kb ${args.join(" ")} exited ${code}: ${err}`);
  return out;
}

/** A client opted into tx broadcasts, with every frame it has received. */
async function watchingClient(port: number): Promise<{ ws: WebSocket; frames: ServerMessage[] }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const frames: ServerMessage[] = [];
  ws.addEventListener("message", (ev) => {
    frames.push(JSON.parse(String(ev.data)) as ServerMessage);
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("ws open failed")));
  });
  ws.send(JSON.stringify({ op: "watch-tx", enabled: true }));
  return { ws, frames };
}

async function txFrameMatching(frames: ServerMessage[], text: string): Promise<TxFrame> {
  return until(
    () => frames.find((f): f is TxFrame => f.op === "tx" && f.upserts.some((n) => n.text === text)),
    `a transaction containing "${text}"`,
  );
}

async function graphRev(handle: UiServerHandle): Promise<number> {
  const res = await fetch(`${handle.url}/api/graph`);
  return ((await res.json()) as { rev: number }).rev;
}

/** Ask a served kb to add a row, as its own page does. */
async function addRow(handle: UiServerHandle, id: string): Promise<Response> {
  return fetch(`${handle.url}/api/action`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: new URL(handle.url).origin },
    body: JSON.stringify({ id: "node.add", input: { id, text: id }, callId: `call-${id}` }),
  });
}

describe.each(["jsonl", "sqlite"] as const)("a %s store", (store) => {
  let root = "";
  let handle: UiServerHandle | null = null;
  let ws: WebSocket | null = null;

  afterEach(async () => {
    ws?.close();
    ws = null;
    if (handle !== null) await Effect.runPromise(handle.stop);
    handle = null;
    await rm(root, { recursive: true, force: true });
  });

  test("a CLI write from another process reaches a running server as a tx frame", async () => {
    root = await mkdtemp(join(tmpdir(), `kb-cross-process-${store}-`));
    await kb(root, "init", "--store", store, "--bare");
    handle = await Effect.runPromise(startUi({ root, port: 0, openBrowser: false }));
    const client = await watchingClient(Number(new URL(handle.url).port));
    ws = client.ws;
    const before = await graphRev(handle);

    await kb(root, "add", "written by another process");
    const first = await txFrameMatching(client.frames, "written by another process");
    expect(first.rev).toBeGreaterThan(before);
    expect(await graphRev(handle)).toBe(first.rev);

    // The second write is the one a stale watch would miss: the first
    // replaced the file the watch was opened on.
    await kb(root, "add", "and again");
    const second = await txFrameMatching(client.frames, "and again");
    expect(second.rev).toBeGreaterThan(first.rev);
  }, 30_000);

  test("converting from another process never strands a save from the page", async () => {
    root = await mkdtemp(join(tmpdir(), `kb-converted-${store}-`));
    await kb(root, "init", "--store", store, "--bare");
    handle = await Effect.runPromise(startUi({ root, port: 0, openBrowser: false }));
    expect((await addRow(handle, "n-before")).status).toBe(200);

    if (store === "sqlite") {
      const convert = () => kb(root, "store", "migrate", "--to", "jsonl");
      await expect(convert()).rejects.toThrow(/store busy.*close the other kb.*try again/);
      expect((await addRow(handle, "n-late")).status).toBe(200);
      await Effect.runPromise(handle.stop);
      handle = null;
      await convert();
      expect(await kb(root, "get", "n-before")).toContain("n-before");
      expect(await kb(root, "get", "n-late")).toContain("n-late");
      return;
    }
    await kb(root, "store", "migrate", "--to", "sqlite");
    const away = await addRow(handle, "n-late");
    // A page keeps what it wrote while kb is away, which is what a 503 says (`api/reach.ts`).
    expect(away.status).toBe(503);
    expect(await away.json()).toMatchObject({
      status: "failed",
      message: expect.stringContaining("is not there any more"),
    });
    const converted = await kb(root, "query", "[:find ?id :where [?n :node/id ?id]]");
    expect(converted).toContain("n-before");
    expect(converted).not.toContain("n-late");

    await Effect.runPromise(handle.stop);
    handle = await Effect.runPromise(startUi({ root, port: 0, openBrowser: false }));
    expect((await addRow(handle, "n-late")).status).toBe(200);
    expect(await kb(root, "get", "n-late")).toContain("n-late");
  }, 30_000);
});
