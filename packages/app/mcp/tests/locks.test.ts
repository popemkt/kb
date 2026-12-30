/**
 * Lock enforcement on the MCP surface: `node_update`, `node_delete` and
 * `node_batch` are refused on a locked node while untagged children under it
 * are allowed and the holder's own action succeeds.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { present } from "@kb/model";
import { bunFileSystemLayer, resetRegistryCache } from "@kb/runtime";
import { writeExtension, writeTrustedExtension } from "@kb/test-kit";
import { createMcpServer } from "../src/mcp.ts";

const KITTY = `
import {
  ActionPoint,
  defineExtension,
  definePlugin,
  extensionNamespace,
  invokeAction,
  provideAction,
} from "kb-ext-sdk";

const EXPENSE = "sys.tag.kitty.expense";
export const declaration = defineExtension({
  name: "kitty",
  label: "Kitty",
  seed: (at) => [
    {
      id: EXPENSE,
      text: "expense",
      props: { "sys.f.type": [{ t: "ref", v: "sys.tag" }] },
      children: [],
      createdAt: at,
      updatedAt: at,
    },
  ],
});
const any = { parse: (v) => v };
export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) =>
    ctx.contribute(
      ActionPoint,
      provideAction({
        id: "record",
        title: "record",
        description: "Record an expense",
        mode: { kind: "write" },
        inputSchema: any,
        outputSchema: any,
        effect: ({ text }) => invokeAction("node.add", { text, tags: [EXPENSE] }),
      }),
    ),
});
`;

const run = <A, E, R>(effect: Effect.Effect<A, E, R>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provide(bunFileSystemLayer)) as Effect.Effect<A, E>);

async function callJson(client: Client, name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const [first] = result.content as { type: string; text: string }[];
  return {
    isError: result.isError === true,
    body: JSON.parse(present(first, "a text content").text) as Record<string, unknown>,
  };
}

describe("MCP lock enforcement", () => {
  let root: string;

  beforeEach(async () => {
    resetRegistryCache();
    root = await mkdtemp(join(tmpdir(), "kb-mcp-locks-"));
    await writeExtension(
      root,
      "kitty.manifest.json",
      JSON.stringify({
        locks: { tags: { "sys.tag.kitty.expense": { parts: ["node", "fields", "values"] } } },
      }),
    );
    await writeTrustedExtension(root, "kitty.ts", KITTY);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  test("refuses node_update and node_batch on a locked node while allowing holder action and untagged child", async () => {
    const server = await run(createMcpServer(root));
    const client = new Client({ name: "kb-mcp-locks-test", version: "0.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    try {
      const recorded = await callJson(client, "ext_kitty_record", { text: "Lunch" });
      expect(recorded.isError).toBe(false);
      const expenseId = (recorded.body.output as { id: string }).id;
      expect(expenseId).toBeTruthy();

      const refusedUpdate = await callJson(client, "node_update", {
        id: expenseId,
        text: "Tampered via MCP",
      });
      expect(refusedUpdate.isError).toBe(true);
      expect(refusedUpdate.body).toMatchObject({
        code: "forbidden",
        message: `${expenseId}: text is locked by Kitty. Only Kitty can change it.`,
      });

      const refusedBatch = await callJson(client, "node_batch", {
        calls: [{ action: "node.update", input: { id: expenseId, text: "Tampered batch" } }],
      });
      expect(refusedBatch.isError).toBe(true);
      expect(refusedBatch.body).toMatchObject({ code: "forbidden" });

      const child = await callJson(client, "node_add", {
        text: "Untagged note under expense",
        parent: expenseId,
      });
      expect(child.isError).toBe(false);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
