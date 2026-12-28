import { finished } from "node:stream";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  CancelledNotificationSchema,
  ErrorCode,
  isJSONRPCNotification,
  isJSONRPCRequest,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type CallToolResult,
  type JSONRPCMessage,
  type RequestId,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import { Cause, Effect, Exit } from "effect";
import type { FileSystem } from "effect/FileSystem";
import {
  toolInputSchema,
  failed,
  listingOf,
  onWire,
  MCP_APP_MIME,
  mcpToolHints,
  mcpToolName,
  mcpToolResult,
  type KbContext,
  type ManifestEntry,
  type SurfaceWire,
  sessionOfMeta,
  Screens,
  WriteLockDeadline,
  WriteLockTaken,
} from "@kb/contracts";
import { type DomainError, currentIso, domainError, ensureDomainError } from "@kb/model";
import {
  listViewNamesEffect,
  listViewRefsEffect,
  reloadEffect,
  renderViewNodeEffect,
  type ViewRef,
} from "@kb/operations";
import { pendingRequests } from "@kb/listener";
import { viewSnapshotApp } from "./view-app.ts";
import {
  invokeReceiptEffect,
  kbRuntimeLayer,
  openKbEffect,
  processVia,
  sessionRegistry,
  resolveRootEffect,
  type RootNotFoundError,
  writeErr,
  bunFileSystemLayer,
  holdSavedQueries,
} from "@kb/runtime";

const VIEW_URI_PREFIX = "ui://kb/view/";

/** The resource a view is read as: a docs view's name or a view node's id, URI-encoded. */
function viewUri(name: string): string {
  return `${VIEW_URI_PREFIX}${encodeURIComponent(name)}`;
}

/** The segment a view resource URI addresses, or null when it addresses none. */
function viewNameOfUri(uri: string): string | null {
  if (!uri.startsWith(VIEW_URI_PREFIX)) return null;
  try {
    return decodeURIComponent(uri.slice(VIEW_URI_PREFIX.length));
  } catch {
    return null;
  }
}

/**
 * The `_meta` key under which every tool carries the action it projects:
 * `{id, mode}`, exactly as the manifest has them. A tool name is the id with
 * `.` mangled to `_`, so it cannot be mapped back, and the hints cannot say
 * "requires approval". This key lets an MCP client see both anyway.
 */
export const ACTION_META_KEY = "kb/action";

/**
 * MCP's wire: a `tools/call` has no envelope, because its arguments are the
 * input, so it cannot carry `approved`, and every call is an agent's.
 * `tools/list` therefore leaves out what would ask for approval or is denied
 * to an agent (`listedOn`); a call by tool name still reaches the invoke core
 * and is refused, and `kb.manifest` still lists every action. Every call is
 * labelled with the `KB_VIA` the server was started with: an MCP server runs
 * for one client, so its environment says whose work its calls are.
 */
export const MCP_WIRE: SurfaceWire = {
  // GAP [[01M3R2KD6V1AZ9WS62ZVG9T4G2]]
  carriesApproval: false,
  actor: "agent",
  caller: "program",
  ...processVia,
};

function causeMessage(cause: Cause.Cause<unknown>): string {
  const squashed = Cause.squash(cause);
  return squashed instanceof Error ? squashed.message : String(squashed);
}

/**
 * Map typed Failures and Die defects to an `isError` tool result.
 *
 * External Fiber interruption is not claimed as recovered here: interrupting
 * the `Effect.runPromise` host fiber can still reject at the Promise edge.
 * Pure interrupt-only causes are re-raised so we do not pretend MCP can
 * turn cancellation into a normal tool result.
 */
export function containToolResult<E, R>(
  effect: Effect.Effect<CallToolResult, E, R>,
): Effect.Effect<CallToolResult, never, R> {
  return Effect.exit(effect).pipe(
    Effect.flatMap((exit): Effect.Effect<CallToolResult> => {
      if (Exit.isSuccess(exit)) return Effect.succeed(exit.value);
      // Cancellation is not a tool failure: re-interrupt rather than
      // reporting `isError`, and the CallTool edge rejects as before.
      if (Cause.hasInterruptsOnly(exit.cause)) return Effect.interrupt;
      return Effect.succeed(mcpToolResult(failed("unknown", "internal", causeMessage(exit.cause))));
    }),
  );
}

/** Canonical JSON-RPC -32603 for resource-handler Failures and Die defects. */
export function mcpInternalError(cause: Cause.Cause<unknown>): McpError {
  return new McpError(ErrorCode.InternalError, causeMessage(cause));
}

/** Every tool this server lists is a registry action, found by its tool name. */
export interface McpToolContext {
  byToolName: ReadonlyMap<string, ManifestEntry>;
}

/**
 * Which tab session this server's calls are made in (DESIGN.md → Action
 * registry → A call made in a tab session). By default only the one a call
 * names under `_meta`; with `follow`, a call that names none is made in the
 * person's most recently active tab, resolved per call, so an agent that has
 * only MCP can work on what the person is looking at.
 */
export interface McpOptions {
  readonly session?: "follow";
}

/** The session a call is made in: the one it names, else, when following, the person's latest tab. */
interface McpCallSession {
  readonly stated?: string;
  readonly follow?: boolean;
}

/**
 * The person's most recently active tab, as the screens list it (the
 * person's first, most recently active first): none when no tab of theirs
 * is open, and then the call is made in no session.
 */
const followedSession = Effect.gen(function* () {
  const { tabs } = yield* (yield* Screens)
    .screen({ session: undefined })
    .pipe(Effect.orElseSucceed(() => ({ tabs: [] })));
  const [latest] = tabs;
  return latest !== undefined && latest.person !== null ? latest.tab : undefined;
});

/**
 * What this process has not seen since its last request, before it answers
 * the next: what another process wrote to the store, and the saved query
 * files as they stand. So a call here answers as a command run now would.
 */
const catchUp = Effect.fn("mcp.catchUp")(function* (ctx: KbContext) {
  yield* reloadEffect(ctx);
  yield* holdSavedQueries(ctx);
});

/**
 * Effect program for one MCP CallTool request. Failures and Die defects are
 * mapped to {@link CallToolResult} with `isError`. Interrupt-only cancellation
 * is not converted into a tool result (see {@link containToolResult}).
 */
export function callToolEffect(
  ctx: KbContext,
  name: string,
  args: unknown,
  tools: McpToolContext,
  made: McpCallSession = {},
): Effect.Effect<CallToolResult> {
  return containToolResult(
    Effect.gen(function* () {
      const action = tools.byToolName.get(name);
      if (!action) {
        return mcpToolResult(failed(name, "unknown_action", `unknown tool: ${name}`));
      }

      const session = made.stated ?? (made.follow === true ? yield* followedSession : undefined);
      const invocation = onWire(MCP_WIRE, {
        id: action.id,
        input: args ?? {},
        ...(session === undefined ? {} : { session }),
      });
      yield* catchUp(ctx);
      return mcpToolResult(yield* invokeReceiptEffect(ctx, invocation));
    }).pipe(Effect.provide(kbRuntimeLayer(ctx))),
  );
}

/** What a resource's segment names: a docs view's name, or a view node's id. */
function segmentOf(ref: ViewRef): string {
  return ref.name ?? ref.id;
}

/** The view a resource segment names: a docs view by that name, else the view node with that id. */
function refOfSegment(segment: string, docsNames: readonly string[]): ViewRef {
  return docsNames.includes(segment) ? { name: segment } : { id: segment };
}

/** What the MCP Apps host is told of each view's page (`_meta.ui`). */
const VIEW_UI_META = { ui: { prefersBorder: true } };

const listResourcesEffect = Effect.fn("mcp.listResources")(function* (ctx: KbContext) {
  yield* catchUp(ctx);
  const refs = yield* listViewRefsEffect();
  return {
    resources: refs.map((ref) => ({
      uri: viewUri(segmentOf(ref)),
      name: `kb view: ${segmentOf(ref)}`,
      mimeType: MCP_APP_MIME,
    })),
  };
});

const readResourceEffect = Effect.fn("mcp.readResource")(function* (ctx: KbContext, uri: string) {
  const segment = viewNameOfUri(uri);
  if (segment === null) return yield* domainError("not_found", `unknown resource: ${uri}`);
  yield* catchUp(ctx);
  const ref = refOfSegment(segment, yield* listViewNamesEffect());
  const rendered = yield* renderViewNodeEffect(ref, "html");
  const asOf = yield* currentIso;
  return {
    contents: [
      {
        uri,
        mimeType: MCP_APP_MIME,
        text: viewSnapshotApp(rendered.content, uri, asOf),
        _meta: VIEW_UI_META,
      },
    ],
  };
});

/**
 * Run a resource Effect to an Exit, then throw {@link McpError} (-32603) on
 * Failure/Die so the Promise edge surfaces a canonical JSON-RPC internal
 * error. Interrupt-only causes propagate as FiberFailure rejects — they are
 * not rewritten into -32603.
 */
export function runResourceHandler<A, E>(effect: Effect.Effect<A, E>): Promise<A> {
  return Effect.runPromiseExit(effect).then((exit) => {
    if (Exit.isSuccess(exit)) return exit.value;
    if (Cause.hasInterruptsOnly(exit.cause)) {
      return Effect.runPromise(Effect.failCause(exit.cause));
    }
    throw mcpInternalError(exit.cause);
  });
}

/**
 * What a kb MCP server serves: a root opened once, the registry's tools by
 * name, and how calls choose their session. One session answers every
 * transport the same way: stdio binds it to one server, and HTTP to a fresh
 * server per request, since a stateless request has no connection to keep.
 */
export interface McpSession {
  readonly ctx: KbContext;
  readonly tools: McpToolContext;
  readonly options: McpOptions;
}

/** Open `root` and read its tools; the caller owns closing `ctx.store`. */
export const openMcpSession = Effect.fn("kb.openMcpSession")(function* (
  root: string,
  options: McpOptions = {},
): Effect.fn.Return<McpSession, DomainError, FileSystem> {
  return yield* Effect.acquireUseRelease(
    openKbEffect(root),
    (ctx) =>
      Effect.gen(function* () {
        const actions = (yield* sessionRegistry(ctx)).manifestEntries();
        const byToolName = new Map(actions.map((a) => [mcpToolName(a.id), a] as const));
        return { ctx, tools: { byToolName }, options };
      }),
    (ctx, exit) => (Exit.isFailure(exit) ? ctx.store.closeEffect : Effect.void),
  );
}, Effect.provide(bunFileSystemLayer));

/**
 * Build an MCP server bound to a kb root, which it closes when the server
 * closes. Does not connect a transport — callers connect stdio (serveMcp)
 * or InMemoryTransport (tests).
 */
export const createMcpServer = Effect.fn("kb.createMcpServer")(function* (
  root: string,
  options: McpOptions = {},
  // oxlint-disable-next-line typescript/no-deprecated -- registry-built tool list; McpServer cannot express it (SDK docs)
): Effect.fn.Return<Server, DomainError> {
  const session = yield* openMcpSession(root, options);
  return mcpServerOf(session, { release: session.ctx.store.closeEffect });
});

/**
 * One listed action as an MCP tool, its hints from the mode and `{id, mode}`
 * under `_meta`. A server that follows the person's tab lists what a session
 * fills as inputs a call may leave out.
 */
function mcpTool(a: ManifestEntry, sessioned: boolean): Tool {
  return {
    name: mcpToolName(a.id),
    title: a.title,
    description: a.description,
    inputSchema: toolInputSchema(a, sessioned),
    annotations: { title: a.title, ...mcpToolHints(a.mode) },
    _meta: { [ACTION_META_KEY]: { id: a.id, mode: a.mode } },
  };
}

/**
 * `tools/list`, read at each request: what `kb.manifest` lists to an agent,
 * less what this wire could never call. A guard may decide by graph data, so the
 * list follows them as they change.
 */
const listToolsEffect = Effect.fn("mcp.listTools")(function* (ctx: KbContext, options: McpOptions) {
  yield* catchUp(ctx);
  const manifest = yield* invokeReceiptEffect(
    ctx,
    onWire(MCP_WIRE, { id: "kb.manifest", input: {} }),
  );
  const sessioned = options.session === "follow";
  return { tools: listingOf(MCP_WIRE, manifest).map((entry) => mcpTool(entry, sessioned)) };
});

/** The transport owns the session until its request handlers settle. */
// oxlint-disable-next-line typescript/no-deprecated -- this transport uses registry-built tool lists
class SessionServer extends Server {
  private readonly requests = pendingRequests();
  private closing: Promise<void> | undefined;

  private readonly release: Effect.Effect<void>;

  constructor(release: Effect.Effect<void>) {
    // oxlint-disable-next-line typescript/no-deprecated -- the low-level server supplies registry-built tool lists
    super({ name: "kb", version: "0.1.0" }, { capabilities: { tools: {}, resources: {} } });
    this.release = release;
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the MCP transport exposes onclose, without an event-listener API
    this.onclose = () => {
      void this.drain().catch((error: unknown) => this.onerror?.(ensureDomainError(error)));
    };
  }

  run<A>(request: () => Promise<A>): Promise<A> {
    if (this.closing !== undefined) {
      return Promise.reject(new McpError(ErrorCode.ConnectionClosed, "the kb session is closed"));
    }
    return this.requests.run(request);
  }

  private drain(): Promise<void> {
    this.closing ??= this.requests.settle().then(() => Effect.runPromise(this.release));
    return this.closing;
  }

  override close(): Promise<void> {
    // oxlint-disable-next-line typescript/no-deprecated -- close the transport owned by the low-level server
    return super.close().then(
      () => this.drain(),
      (error: unknown) =>
        this.drain().then(() => {
          throw ensureDomainError(error);
        }),
    );
  }
}

/**
 * What a server answering for a session is held to: `release`, run once it
 * closes and its requests settle, and `writesBy`, the Effect-clock time
 * after which none of its calls takes a write lock (`WriteLockDeadline`,
 * which caps the wait each write starts as it begins; none leaves that
 * wait as it is). A transport that answers within a
 * deadline sets it, so a write either takes the lock in time to commit and
 * answer, or fails saying so and never commits afterwards.
 * `committing` is told each time a call's write takes its lock
 * (`WriteLockTaken`), so that transport knows a commit may have begun.
 */
interface McpServerTerms {
  readonly release: Effect.Effect<void>;
  readonly writesBy?: number;
  readonly committing?: () => void;
}

/**
 * The MCP SDK boundary: a server answering for `session` on `terms`. Every request handler
 * must hand the SDK a promise, so this is where kb's Effects are run — a
 * plain function beside the builder, not inside it.
 */
export function mcpServerOf(
  { ctx, tools: toolsCtx, options }: McpSession,
  { release, writesBy, committing = () => undefined }: McpServerTerms,
) {
  const server = new SessionServer(release);

  server.setRequestHandler(ListToolsRequestSchema, () =>
    server.run(() =>
      runResourceHandler(listToolsEffect(ctx, options).pipe(Effect.provide(kbRuntimeLayer(ctx)))),
    ),
  );

  // MCP Apps: every view (a docs view by name, any other view node by id) is a
  // ui:// resource, served as a snapshot as of the read (view-app.ts).
  server.setRequestHandler(ListResourcesRequestSchema, () =>
    server.run(() =>
      runResourceHandler(listResourcesEffect(ctx).pipe(Effect.provide(kbRuntimeLayer(ctx)))),
    ),
  );

  server.setRequestHandler(ReadResourceRequestSchema, (request) =>
    server.run(() =>
      runResourceHandler(
        readResourceEffect(ctx, request.params.uri).pipe(Effect.provide(kbRuntimeLayer(ctx))),
      ),
    ),
  );

  server.setRequestHandler(CallToolRequestSchema, (request, extra) => {
    const { name, arguments: args, _meta } = request.params;
    // callToolEffect provides kbRuntimeLayer and maps Fail/Die → isError.
    const made = { stated: sessionOfMeta(_meta), follow: options.session === "follow" };
    // The request's own signal interrupts the call: a cancellation, or the
    // server closing (an HTTP request past its deadline). A write interrupted
    // before it commits does not commit; one past `writesBy` takes no lock.
    const call = callToolEffect(ctx, name, args, toolsCtx, made).pipe(
      Effect.provideService(WriteLockDeadline, writesBy),
      Effect.provideService(WriteLockTaken, committing),
    );
    return server.run(() => Effect.runPromise(call, { signal: extra.signal }));
  });

  return server;
}

/**
 * stdio as one client's host: it closes when the client closes its side,
 * which the SDK's transport goes on past, and only then once every request
 * read before that is answered, since a closed transport drops the answers
 * still to come.
 */
class ClientStdio extends StdioServerTransport {
  private readonly unanswered = new Set<RequestId>();
  private inputEnded = false;
  private broken: Error | undefined;
  /** Settles when the transport has closed, with what broke it off unless its client had closed its side. */
  readonly closed: Promise<Error | undefined>;

  constructor() {
    super();
    const { promise, resolve } = Promise.withResolvers<Error | undefined>();
    this.closed = promise;
    // The SDK's server calls what it finds here before its own handlers.
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- the MCP transport exposes onclose, without an event-listener API
    this.onclose = () => resolve(this.inputEnded ? undefined : this.broken);
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- as onclose
    this.onerror = (error) => {
      this.broken = error;
    };
    // oxlint-disable-next-line unicorn/prefer-add-event-listener -- as onclose
    this.onmessage = (message) => {
      if (isJSONRPCRequest(message)) this.unanswered.add(message.id);
      else if (isJSONRPCNotification(message)) this.cancelled(message);
    };
  }

  override start(): Promise<void> {
    finished(process.stdin, { writable: false }, () => {
      this.inputEnded = true;
      this.closeOnceAnswered();
    });
    return super.start();
  }

  override send(message: JSONRPCMessage): Promise<void> {
    const sent = super.send(message);
    if ("method" in message || message.id === undefined) return sent;
    const { id } = message;
    return sent.then(() => this.settled(id));
  }

  /** A request its client cancelled gets no answer. */
  private cancelled(notification: unknown): void {
    const { data } = CancelledNotificationSchema.safeParse(notification);
    if (data?.params.requestId !== undefined) this.settled(data.params.requestId);
  }

  private settled(id: RequestId): void {
    this.unanswered.delete(id);
    this.closeOnceAnswered();
  }

  private closeOnceAnswered(): void {
    if (this.inputEnded && this.unanswered.size === 0) void this.close();
  }
}

/**
 * Serve the root's MCP server on stdio until its client closes it: the
 * Effect ends once every request the client made is answered and the store
 * is released, and fails when the transport broke off by itself. Safe for
 * CLI `kb mcp` to call without importing commander.
 */
export const serveMcp = Effect.fn("kb.serveMcp")(function* (
  root: string,
  options: McpOptions = {},
): Effect.fn.Return<void, DomainError, FileSystem> {
  const server = yield* createMcpServer(root, options);
  const transport = new ClientStdio();
  const broken = yield* Effect.tryPromise({
    try: () => server.connect(transport).then(() => transport.closed),
    catch: ensureDomainError,
  }).pipe(Effect.ensuring(Effect.promise(() => server.close())));
  if (broken !== undefined) return yield* ensureDomainError(broken);
  return undefined;
});

const parseRoot = Effect.fn("kb.mcp.parseRoot")(function* (
  argv: string[],
): Effect.fn.Return<string, DomainError | RootNotFoundError, FileSystem> {
  const idx = argv.indexOf("--root");
  if (idx >= 0) {
    const value = argv[idx + 1];
    if (value === undefined || value === "" || value.startsWith("-")) {
      return yield* domainError("invalid_input", "missing value for --root");
    }
    return value;
  }
  // MCP clients launch with cwd = project dir; walk upward to find .kb/.
  return yield* resolveRootEffect();
});

if (import.meta.main) {
  await Effect.runPromise(
    Effect.gen(function* () {
      const root = yield* parseRoot(process.argv.slice(2));
      yield* serveMcp(root);
    }).pipe(
      Effect.provide(bunFileSystemLayer),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          const err: unknown = Cause.squash(cause);
          writeErr(`kb mcp: ${err instanceof Error ? err.message : String(err)}`);
          process.exit(1);
        }),
      ),
    ),
  );
}
