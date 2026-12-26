/**
 * Every surface that projects the action registry, as the surface contract
 * (`@kb/test-kit`'s `surfaceContract`) runs over them: one test file per
 * contract cell, `surface-contract.<cell>.test.ts`, takes {@link SURFACES}
 * from here. This package is the one place that can reach them all: the CLI
 * is its own, and it composes the MCP server (in memory and over Streamable
 * HTTP) and the HTTP server, the page's WebMCP
 * adapter, and the agent bridge the `kb ui` server hosts.
 *
 * Each adapter speaks its surface's own protocol and turns the answer back
 * into a listing and a receipt without consulting the registry. That way a
 * surface that drops, renames or re-shapes something fails the contract.
 */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  PAGE_WIRE,
  ActionReceiptSchema,
  ActionResponseSchema,
  DecidedEntrySchema,
  ManifestEntrySchema,
  NO_SECRETS,
  envelopeOf,
  listedOn,
  onWire,
  type ActionRequest,
  type SurfaceWire,
  type ActionReceipt,
  type UiListener,
  uiAddressOf,
  SESSION_META_KEY,
} from "@kb/contracts";
import {
  ACTION_META_KEY,
  MCP_PATH,
  MCP_WIRE,
  createMcpServer,
  listenMcp,
  mcpAddressOf,
} from "@kb/mcp";
import { bunFileSystemLayer, governanceMode } from "@kb/runtime";
import { HTTP_WIRE, startUi } from "@kb/server";
import {
  AGENT_CHANNEL,
  AGENT_WIRE,
  AgentEventSchema,
  DEFAULT_ADAPTER,
  agentExtension,
  agentPlugin,
  scriptedRuntime,
  type AgentEvent,
  type ScriptStep,
} from "@kb/agent";
import {
  KB_SOURCE_BIN,
  FakeModelContext,
  FakeTab,
  type ActionSurface,
  type ListedAction,
  type ServeUi,
  type SurfaceFactory,
  type SurfaceSet,
  until,
} from "@kb/test-kit";
import { ToolCallFailed, WEBMCP_WIRE, startWebMcp, type ModelContextTool } from "@kb/webmcp";
import { requestUi } from "@kb/workspace-fs";
import { z } from "zod";
import { ACTION_INVOKE_WIRE } from "../src/command.ts";

/** What a listing must say of each action; the mode is decoded by the contracts' own schema. */
const ListedActionSchema = ManifestEntrySchema.pick({ id: true, mode: true });
const ManifestOutputSchema = z.object({
  actions: z.array(
    DecidedEntrySchema.pick({ id: true, mode: true, decision: true, aliasOf: true, callers: true }),
  ),
});

/** The CLI's listing: what `kb.manifest` lists to it, less what its wire could never call. */
function manifestOf(
  receipt: ActionReceipt,
  wire: SurfaceWire = ACTION_INVOKE_WIRE,
): ListedAction[] {
  if (receipt.status !== "succeeded") throw new Error(`kb.manifest failed: ${receipt.message}`);
  return ManifestOutputSchema.parse(receipt.output)
    .actions.filter((entry) => listedOn(wire, entry))
    .map(({ id, mode }) => ({ id, mode }));
}

/** Run the actual CLI without a controlling terminal; approval belongs to the TTY suite. */
async function kb(root: string, args: string[]): Promise<string> {
  const child = Bun.spawn(
    [KB_SOURCE_BIN, "--governance", governanceMode(), "--root", root, "--json", ...args],
    {
      detached: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      // preserve this test run's isolated home and toolchain
      env: process.env,
    },
  );
  const [output] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return output;
}

/** CLI JSON never carries approval. */
const cli: SurfaceFactory = async (root) => {
  const invokeCli = async (invocation: ActionRequest) =>
    ActionReceiptSchema.parse(
      JSON.parse(await kb(root, ["action-invoke", JSON.stringify(invocation)])),
    );
  return {
    wire: ACTION_INVOKE_WIRE,
    session: "stated",
    host: "own",
    list: async () => manifestOf(await invokeCli({ id: "kb.manifest", input: {} })),
    invoke: invokeCli,
    close: async () => undefined,
  } satisfies ActionSurface;
};

const McpToolResultSchema = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.literal("text"), text: z.string() })).min(1),
});
const McpFilledSchema = z.object({
  context: z.record(z.string(), z.object({ from: z.string(), value: z.unknown() })),
});
const McpFailureSchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z.unknown().optional(),
});

/**
 * MCP: the tool list is the listing, read from each tool's `_meta`. A call
 * is `tools/call` on that tool with the input as its arguments, and the tab
 * session under `_meta`. There is no envelope, so `approved` has nowhere to
 * go and is dropped. Every transport the server is reached over answers
 * through this one adapter, so they are held to the same listing and receipts.
 */
async function mcpSurface(client: Client, close: () => Promise<void>): Promise<ActionSurface> {
  const listed = (await client.listTools()).tools.map((tool) => ({
    tool: tool.name,
    action: ListedActionSchema.parse(tool._meta?.[ACTION_META_KEY]),
  }));

  return {
    wire: MCP_WIRE,
    session: "stated",
    host: "own",
    list: async () => listed.map(({ action }) => action),
    invoke: async ({ id, input, session }) => {
      // An action MCP leaves out of tools/list is still called by its tool
      // name: the id with `.` mangled to `_`, as a caller would guess it.
      const tool = listed.find(({ action }) => action.id === id)?.tool ?? id.replaceAll(".", "_");
      const result = McpToolResultSchema.parse(
        await client.callTool({
          name: tool,
          arguments: input as Record<string, unknown>,
          ...(session === undefined ? {} : { _meta: { [SESSION_META_KEY]: session } }),
        }),
      );
      const body: unknown = JSON.parse(result.content[0]?.text ?? "null");
      if (result.isError !== true) {
        // What the call's session filled comes after the output, as `{context}`.
        const filled = result.content[1];
        const { context } =
          filled === undefined ? {} : McpFilledSchema.parse(JSON.parse(filled.text));
        return {
          status: "succeeded",
          id,
          output: body,
          ...(context === undefined ? {} : { context }),
        };
      }
      return ActionReceiptSchema.parse({ status: "failed", id, ...McpFailureSchema.parse(body) });
    },
    close: async () => {
      await client.close();
      await close();
    },
  } satisfies ActionSurface;
}

/** MCP over a linked in-memory pair, as stdio carries it: one server for the connection. */
const mcp: SurfaceFactory = async (root) => {
  const server = await Effect.runPromise(
    createMcpServer(root).pipe(Effect.provide(bunFileSystemLayer)),
  );
  const client = new Client({ name: "kb-surface-contract", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return mcpSurface(client, () => server.close());
};

/**
 * MCP over Streamable HTTP (`kb mcp --listen`), listening the way the root's
 * `kb ui` does: on a loopback port, or on a socket reached as its proxy
 * reaches it, naming `localhost`.
 */
const mcpHttp: SurfaceFactory = async (root, ui) => {
  // Canonical, as a socket's directory must be (macOS reaches its tmpdir through /var).
  const dir = await realpath(await mkdtemp(join(tmpdir(), "kb-sc-mcp-")));
  const socket = join(dir, "mcp.sock");
  const listening = await Effect.runPromise(
    listenMcp(root, ui.at.kind === "socket" ? `unix:${socket}` : "127.0.0.1:0").pipe(
      Effect.provide(bunFileSystemLayer),
    ),
  );
  const { at } = listening;
  const transport =
    at.kind === "socket"
      ? new StreamableHTTPClientTransport(new URL(`http://localhost${MCP_PATH}`), {
          fetch: (url, init) => fetch(url, { ...init, unix: at.path }),
        })
      : new StreamableHTTPClientTransport(new URL(mcpAddressOf(at)));
  const client = new Client({ name: "kb-surface-contract", version: "0.0.0" });
  await client.connect(transport);
  return mcpSurface(client, async () => {
    await Effect.runPromise(listening.stop);
    await rm(dir, { recursive: true, force: true });
  });
};

/**
 * What the agent surface asks its scripted model to do: list the tools it
 * was given, or call one. The model answers in text, so the harness reads
 * the agent's own view of the listing and of the receipt.
 */
const ContractAskSchema = z.union([
  z.object({ list: z.literal(true) }),
  z.object({ call: z.object({ id: z.string(), input: z.unknown() }) }),
]);

const contractRuntime = scriptedRuntime((turn): readonly ScriptStep[] => {
  const ask = ContractAskSchema.parse(JSON.parse(turn.message.text));
  if ("list" in ask) {
    return [{ say: JSON.stringify(turn.tools.map(({ id, mode }) => ({ id, mode }))) }];
  }
  const { id, input } = ask.call;
  return [{ call: id, input, answer: (receipt) => JSON.stringify(receipt) }];
});

/** Where a socket `kb ui`'s proxy serves its page; no proxy runs, and the tests reach the socket as one would. */
const PUBLIC_ORIGIN = "https://kb.surface-contract.test";

/**
 * The root's one `kb ui`, hosting the agent over the scripted model: on an
 * ephemeral port, or on a socket in a directory of its own, removed with it.
 */
const serve: ServeUi = async (root, kind) => {
  const dir = kind === "socket" ? await realpath(await mkdtemp(join(tmpdir(), "kb-sc-"))) : null;
  const listen =
    dir === null ? { port: 0 } : { socket: join(dir, "kb.sock"), publicOrigin: PUBLIC_ORIGIN };
  const handle = await Effect.runPromise(
    startUi({
      root,
      ...listen,
      openBrowser: false,
      extensions: [
        {
          declaration: agentExtension,
          entry: agentPlugin({
            adapters: [{ id: DEFAULT_ADAPTER, login: () => [], runtime: () => contractRuntime }],
            secrets: NO_SECRETS,
          }),
        },
      ],
    }).pipe(Effect.provide(bunFileSystemLayer)),
  );
  return {
    at: handle.at,
    hosted: handle.hosted,
    stop: async () => {
      await Effect.runPromise(handle.stop);
      if (dir !== null) await rm(dir, { recursive: true, force: true });
    },
  };
};

/**
 * `POST /api/action` to the `kb ui` listening `at`, and the receipt from its
 * response: from its page, as the page sends it, with the UI's own Origin;
 * from a local program, with none.
 */
async function postAction(
  at: UiListener,
  invocation: ActionRequest,
  from: "page" | "program",
  signal?: AbortSignal,
): Promise<ActionReceipt> {
  const res = await requestUi(at, "/api/action", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(from === "page" ? { origin: uiAddressOf(at) } : {}),
    },
    body: JSON.stringify(envelopeOf(invocation)),
    ...(signal === undefined ? {} : { signal }),
  });
  const response = ActionResponseSchema.parse(await res.json());
  if (response.status === "failed") return response;
  // Where the server stood is the answer's, not the receipt's.
  const { rev: _rev, manifest: _manifest, ...receipt } = response;
  return receipt;
}

/**
 * HTTP, as a local program reaches it: `GET /api/manifest` is the listing,
 * and `POST /api/action` takes a call with no Origin, which no person
 * approves, so a call the contract says a person approved is made as it can
 * be made here, without it.
 */
const http: SurfaceFactory = async (_root, ui) => ({
  wire: HTTP_WIRE,
  session: "stated",
  host: "ui",
  list: async () =>
    z.array(ListedActionSchema).parse(await (await requestUi(ui.at, "/api/manifest")).json()),
  invoke: ({ approved: _approved, ...invocation }) => postAction(ui.at, invocation, "program"),
  close: async () => undefined,
});

/** Origin is the only page assertion; a local shell can forge it (DESIGN.md → Sandbox threats). */
const pageWire: SurfaceFactory = async (_root, ui) => ({
  wire: PAGE_WIRE,
  session: "stated",
  host: "ui",
  list: async () =>
    manifestOf(await postAction(ui.at, { id: "kb.manifest", input: {} }, "page"), PAGE_WIRE),
  invoke: (call) => postAction(ui.at, call, "page"),
  close: async () => undefined,
});

/** A tool's mode, read back from the hints alone, as a WebMCP agent sees it. */
function modeOf(tool: ModelContextTool): ListedAction["mode"] {
  const { readOnlyHint, consequentialHint, openWorldHint } = tool.annotations ?? {};
  const outside = openWorldHint === true ? { outsideRoot: true as const } : {};
  if (readOnlyHint === true && consequentialHint !== true) return { kind: "read", ...outside };
  if (consequentialHint === true && readOnlyHint !== true) return { kind: "write", ...outside };
  throw new Error(`${tool.name}: hints name no mode`);
}

/**
 * WebMCP: the tools registered on a spec-shaped `document.modelContext` are
 * the listing, and a call is `execute` on the tool of that name. The adapter
 * runs over the browser's server lane (`POST /api/action`, as the UI's
 * `postAction` sends it). A call to an action it registered no tool for
 * cannot be made at all.
 */
const webmcp: SurfaceFactory = async (_root, ui) => {
  const page = new FakeModelContext();
  const adapter = startWebMcp({
    modelContext: () => page,
    invoke: (invocation) => postAction(ui.at, invocation, "page"),
    report: (message) => {
      throw new Error(message);
    },
  });
  await adapter.settled();
  return {
    wire: WEBMCP_WIRE,
    session: "own",
    host: "ui",
    list: async () => page.tools().map((tool) => ({ id: tool.name, mode: modeOf(tool) })),
    invoke: async ({ id, input }) => {
      const tool = page.tool(id);
      if (tool === undefined) return null;
      // WebMCP reports a receipt that did not succeed as the tool's error.
      try {
        return ActionReceiptSchema.parse(await tool.execute(input));
      } catch (error) {
        if (error instanceof ToolCallFailed) return ActionReceiptSchema.parse(error.receipt);
        throw error;
      }
    },
    close: async () => {
      adapter.stop();
    },
  } satisfies ActionSurface;
};

/** The agent channel's events of one conversation, from what `tab` has heard so far. */
function agentEvents(tab: FakeTab, from: number, conversation: string): AgentEvent[] {
  return tab
    .heard(AGENT_CHANNEL)
    .slice(from)
    .flatMap((frame) => (frame.kind === "data" ? [AgentEventSchema.parse(frame.data)] : []))
    .filter((event) => event.conversation === conversation);
}

/** Post an approval through the page and relay its receipt while the test is active. */
export async function answerApproval(
  at: UiListener,
  invocation: ActionRequest,
  signal: AbortSignal,
  sendReceipt: (receipt: ActionReceipt) => void,
): Promise<void> {
  signal.throwIfAborted();
  const receipt = await postAction(at, invocation, "page", signal);
  signal.throwIfAborted();
  sendReceipt(receipt);
}

/**
 * The agent: a sidebar tab on the root's `kb ui` sends a message on the
 * agent channel, and the scripted model lists its tools or makes the call.
 * A call the invoke core answers `approval_required` reaches the person,
 * who makes it through the browser's lane (`POST /api/action`) with
 * approval exactly as the invocation declares it, and answers the receipt.
 * The receipt is the one the model was given.
 */
const agent: SurfaceFactory = async (_root, ui, signal) => {
  // A connection that publishes no screen, so the root's one tab stays the contract's own.
  const tab = await Effect.runPromise(FakeTab.open(ui.at, "sidebar.surface-contract", null), {
    signal,
  });
  let turns = 0;
  const say = async (ask: unknown, approved: boolean): Promise<string> => {
    signal.throwIfAborted();
    turns += 1;
    const conversation = `contract-${turns}`;
    const from = tab.heard(AGENT_CHANNEL).length;
    tab.say(AGENT_CHANNEL, { type: "send", conversation, text: JSON.stringify(ask) });
    const answered = new Set<string>();
    return until(
      async () => {
        const events = agentEvents(tab, from, conversation);
        for (const event of events) {
          if (event.type !== "approval" || answered.has(event.call)) continue;
          answered.add(event.call);
          const call = events.find(
            (held): held is Extract<AgentEvent, { type: "tool-call" }> =>
              held.type === "tool-call" && held.call === event.call,
          );
          if (call === undefined) throw new Error(`approval for a call never made: ${event.call}`);
          const invocation = onWire(approved ? PAGE_WIRE : AGENT_WIRE, {
            id: call.action,
            input: call.input,
            ...(approved ? {} : { approved: false }),
          });
          await answerApproval(ui.at, invocation, signal, (receipt) =>
            tab.say(AGENT_CHANNEL, { type: "receipt", conversation, call: event.call, receipt }),
          );
        }
        const end = events.find((event) => event.type === "turn-end");
        if (end !== undefined) {
          if (end.outcome !== "done") throw new Error(`agent turn ${end.outcome}`);
          return events.flatMap((event) => (event.type === "text" ? [event.delta] : [])).join("");
        }
        return undefined;
      },
      () => `agent turn end: ${JSON.stringify(agentEvents(tab, from, conversation))}`,
    );
  };
  return {
    wire: AGENT_WIRE,
    session: "own",
    host: "ui",
    list: async () =>
      z.array(ListedActionSchema).parse(JSON.parse(await say({ list: true }, false))),
    invoke: async ({ id, input, approved }) =>
      ActionReceiptSchema.parse(JSON.parse(await say({ call: { id, input } }, approved === true))),
    close: () => Effect.runPromise(tab.close),
  } satisfies ActionSurface;
};

/** How a root is served, and every surface by name: what each contract cell runs over. */
export const SURFACES: SurfaceSet = {
  serve,
  surfaces: { cli, mcp, "mcp-http": mcpHttp, http, page: pageWire, webmcp, agent },
};
