/**
 * `kb mcp` on stdio ends when its client closes stdin, which is how an MCP
 * client says it is done (DESIGN.md → Surfaces → MCP): with nothing on
 * stderr and exit 0, once every request read before that is answered. When
 * it is the server that breaks off, it says why and fails.
 */
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { governanceMode } from "@kb/runtime";
import { KB_SOURCE_BIN, extensionModule, writeTrustedExtension } from "@kb/test-kit";

const ANY_SCHEMA = "{ parse: (value) => value }";
const read = (id: string, handler: string) =>
  `{ id: "${id}", title: "${id}", description: "${id}", mode: { kind: "read" }, inputSchema: ${ANY_SCHEMA}, outputSchema: ${ANY_SCHEMA}, handler: ${handler} }`;

const CALLS = extensionModule("calls", {
  actions: `[${read("slow", "() => Bun.sleep(600).then(() => ({ slept: true }))")}, ${read("never", "() => new Promise(() => {})")}]`,
});

const INITIALIZE = {
  id: "start",
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "kb-mcp-stdio", version: "0.0.0" },
  },
};
const calling = (id: number, name: string) => ({
  id,
  method: "tools/call",
  params: { name, arguments: {} },
});

/** `kb mcp` whose client writes `messages`, closes stdin at once, and reads what came back. */
async function conversation(...messages: readonly object[]) {
  const root = await mkdtemp(join(tmpdir(), "kb-mcp-stdio-"));
  try {
    await writeTrustedExtension(root, "calls.ts", CALLS);
    const child = Bun.spawn(
      [KB_SOURCE_BIN, "--governance", governanceMode(), "--root", root, "mcp"],
      {
        env: { ...process.env },
        stdin: new Blob(messages.map((m) => `${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`)),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const answers = out
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as { id: string | number });
    return { answers, err, code };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("a client that asks nothing", async () => {
  expect(await conversation()).toEqual({ answers: [], err: "", code: 0 });
});

test("a client that closes while its calls run gets every answer first", async () => {
  const { answers, err, code } = await conversation(
    INITIALIZE,
    calling(1, "ext_calls_slow"),
    calling(2, "kb_manifest"),
    { id: 3, method: "no/such/method" },
  );
  expect({ err, code }).toEqual({ err: "", code: 0 });
  expect(new Set(answers.map(({ id }) => id))).toEqual(new Set(["start", 1, 2, 3]));
  expect(answers.find(({ id }) => id === 1)).toMatchObject({
    result: { content: [{ type: "text", text: JSON.stringify({ slept: true }) }] },
  });
});

test("a call the client cancelled is not waited for", async () => {
  const { answers, err, code } = await conversation(INITIALIZE, calling(1, "ext_calls_never"), {
    method: "notifications/cancelled",
    params: { requestId: 1 },
  });
  expect({ err, code }).toEqual({ err: "", code: 0 });
  expect(answers.map(({ id }) => id)).toEqual(["start"]);
});

test("a message the transport will not take ends it with why, and exit 1", async () => {
  const { answers, err, code } = await conversation(
    { method: "notifications/large", params: { text: "a".repeat(11 * 1024 * 1024) } },
    INITIALIZE,
  );
  expect({ answers, code }).toEqual({ answers: [], code: 1 });
  expect(err).toMatch(/^ReadBuffer exceeded maximum size[^\n]*\n$/);
});
