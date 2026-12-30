/**
 * Drives `@kb/test-kit`'s shared write-path lock contract over every real
 * delivery surface (CLI, HTTP, MCP, Page, Direct Client, Routines Sync,
 * merge-jsonl, plus every in-process write path).
 */
import { readFile } from "node:fs/promises";
import { Effect } from "effect";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  ActionReceiptSchema,
  ActionResponseSchema,
  type ActionReceipt,
  type UiHostService,
} from "@kb/contracts";
import { KbClientError, openClient } from "@kb/client";
import { createMcpServer } from "@kb/mcp";
import { makeRoutineHost } from "@kb/routines-host";
import {
  bunFileSystemLayer,
  governanceMode,
  invokeReceiptEffect,
  kbRuntimeLayer,
  openKb,
} from "@kb/runtime";
import { startUi } from "@kb/server";
import {
  creationWritePathContract,
  KB_SOURCE_BIN,
  lockWritePathContract,
  type LockWritePathSurfaces,
} from "@kb/test-kit";
import { requestUi } from "@kb/workspace-fs";
import { z } from "zod";
import { atTerminal } from "./terminal.ts";

async function spawnKb(
  root: string,
  args: string[],
): Promise<{ exitCode: number; stdout: string }> {
  const child = Bun.spawn(
    [KB_SOURCE_BIN, "--governance", governanceMode(), "--root", root, ...args],
    {
      detached: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: process.env,
    },
  );
  const [stdout, , exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout };
}

const McpToolResultSchema = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.literal("text"), text: z.string() })).min(1),
});
const McpFailureSchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
});

const SURFACES: LockWritePathSurfaces = {
  async invokeCli(root, request) {
    const { stdout } = await spawnKb(root, ["--json", "action-invoke", JSON.stringify(request)]);
    return ActionReceiptSchema.parse(JSON.parse(stdout));
  },

  async restoreCli(root, id) {
    const { stdout } = await spawnKb(root, ["--json", "restore", id]);
    return ActionReceiptSchema.parse(JSON.parse(stdout));
  },

  async emptyTrashCli(root) {
    const { code, lines } = await atTerminal(root, process.env, "y", ["trash", "empty"]);
    if (code !== 0) throw new Error(lines.join("\n"));
    return lines;
  },

  async invokeHttp(root, request) {
    const ui = await Effect.runPromise(
      startUi({ root, port: 0, openBrowser: false }).pipe(Effect.provide(bunFileSystemLayer)),
    );
    try {
      const response = await requestUi(ui.at, "/api/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });
      const raw: unknown = await response.json();
      return ActionResponseSchema.parse(raw);
    } finally {
      await Effect.runPromise(ui.stop);
    }
  },

  async invokeMcp(root, toolName, args) {
    const server = await Effect.runPromise(
      createMcpServer(root).pipe(Effect.provide(bunFileSystemLayer)),
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "kb-lock-contract", version: "0.0.0" });
    await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
    try {
      const result = McpToolResultSchema.parse(
        await client.callTool({ name: toolName, arguments: args }),
      );
      const body: unknown = JSON.parse(result.content[0]?.text ?? "{}");
      if (result.isError === true) {
        const failure = McpFailureSchema.parse(body);
        return ActionReceiptSchema.parse({
          status: "failed",
          id: toolName,
          code: failure.code,
          message: failure.message,
          details: failure.details,
        });
      }
      return { status: "succeeded", id: toolName, output: body } satisfies ActionReceipt;
    } finally {
      await client.close();
      await server.close();
    }
  },

  async commitDirectClient(root, mutate) {
    const client = await openClient(root);
    try {
      const snap = await client.snapshot();
      const { upserts, deletes } = mutate(snap.nodes);
      await client.commit({
        expectedRevision: snap.revision,
        upserts: [...upserts],
        deletes: [...deletes],
      });
      return { ok: true };
    } catch (err) {
      if (err instanceof KbClientError) return { ok: false, code: err.code, message: err.message };
      throw err;
    } finally {
      await client.close();
    }
  },

  async syncRoutines(root, nodeId) {
    const ctx = await openKb(root);
    try {
      let writeReceipt: ActionReceipt | undefined;
      const host: UiHostService = {
        root,
        invoke: (invocation) =>
          invokeReceiptEffect(ctx, invocation).pipe(
            Effect.tap((receipt) =>
              Effect.sync(() => {
                if (invocation.id === "node.update") writeReceipt = receipt;
              }),
            ),
            Effect.provide(kbRuntimeLayer(ctx)),
          ),
      };
      const routines = makeRoutineHost(host);
      const ok = await Effect.runPromise(
        routines
          .status(nodeId, {
            state: "synced",
            message: "",
            eventId: "gcal-1",
            at: "2026-01-01T00:00:00.000Z",
          })
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          ),
      );
      return { ok, ...(writeReceipt === undefined ? {} : { receipt: writeReceipt }) };
    } finally {
      await Effect.runPromise(ctx.store.closeEffect);
    }
  },

  async mergeJsonl(basePath, oursPath, theirsPath) {
    const { exitCode } = await spawnKb(process.cwd(), [
      "merge-jsonl",
      basePath,
      oursPath,
      theirsPath,
    ]);
    const merged = await readFile(oursPath, "utf8");
    return { exitCode, merged };
  },
};

lockWritePathContract(SURFACES, { backends: ["jsonl", "sqlite"] });
creationWritePathContract(SURFACES, ["jsonl", "sqlite"]);
