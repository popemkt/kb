import { watch } from "node:fs";
import { join, relative, resolve } from "node:path";
import { Cause, Effect, Exit, Layer, Queue, Scope, Stream } from "effect";
import { FileSystem } from "effect/FileSystem";
import type { PlatformError } from "effect/PlatformError";
import {
  IdentityPoint,
  CodeTrust,
  NO_EMBEDDING,
  UI_DEFAULT_PORT,
  directorySignals,
  type ActionHandlerEnv,
  type Embedding,
  type ExtensionEntry,
  type HostedFamilies,
  type KbContext,
  type SurfaceWire,
  type UiListener,
  uiAddressOf,
} from "@kb/contracts";
import { currentIso, diffTx, type DomainError, domainError, ensureDomainError } from "@kb/model";
import { observeUpcoming, reloadEffect } from "@kb/operations";
import {
  bunFileSystemLayer,
  sessionRegistry,
  childProcessEnv,
  openKbScoped,
  registerOpenedRoot,
  savedQueryNodes,
  writeErr,
} from "@kb/runtime";
import { makeKernel, type Kernel, type Plugin } from "@kb/plugin";
import {
  clearUiPresence,
  codeTrustLayer,
  currentCache,
  queriesDir,
  writeUiPresence,
} from "@kb/workspace-fs";
import { ensureUiBuilt, type UiBuildError, type UiEnsureResult } from "./build.ts";
import { EXTENSIONS_WATCH_NODE, extensionsWatched } from "./extension-watch.ts";
import {
  extensionRuntimeChanges,
  ownExtensionEdits,
  ownExtensionPath,
} from "./extension-changes.ts";
import {
  UI_DEV_DEFAULT_PORT,
  bunSpawnDev,
  runDevUntilExit,
  type UiDevChild,
  type UiDevSpawn,
} from "./dev.ts";
import { recordBuild } from "./build-archive.ts";
import { UI_DIST, UI_ROOT } from "./paths.ts";
import { identifyBy, serverOwner } from "./auth.ts";
import { requestGuard, type RequestGuard } from "./guard.ts";
import { listen, pendingRequests, requestHealth, type BindOptions } from "@kb/listener";
import { handleHttpRequest } from "./http.ts";
import { channelsOf, loadServerPlugins, type HostedExtensions } from "./plugins.ts";
import { SavedQuerySet, listSavedQueriesEffect } from "./saved-queries.ts";
import { serverRuntimeLayer } from "./screens.ts";
import { ClientGone, SubscriptionHub, type ClientSend, type WsData } from "./session.ts";
import { FtsTextCandidates } from "./text-candidates.ts";

/** The injectable build-ensure step, shared by both entry points. */
export type EnsureUiBuilt = (
  uiRoot: string,
  distDir: string,
) => Effect.Effect<UiEnsureResult, PlatformError | UiBuildError, FileSystem>;

export interface UiServerOptions {
  root: string;
  /** Bind port; 0 = ephemeral. Default UI_DEFAULT_PORT. */
  port?: number;
  openBrowser?: boolean;
  /** Serve the restricted device wire on this listener. */
  captureOnly?: boolean;
  hostname?: string;
  /**
   * Listen on a Unix socket at this path, created with mode 0600, instead
   * of a TCP port (`listen` in `@kb/listener`). Its proxy is the way in, so it needs
   * `publicOrigin`, and `port`, `hostname` and `uiPort` do not apply.
   */
  socket?: string;
  /**
   * The port the browser loads the UI from, when another server serves it
   * (the Vite dev server of `kb ui --dev`); its origin is the UI's. Default:
   * this server's own port.
   */
  uiPort?: number;
  /**
   * Browser origin when a reverse proxy serves this UI: kb's public address,
   * the one links that leave the page name (`kb ui --public-origin`).
   */
  publicOrigin?: string;
  /**
   * Other browser origins a proxy serves the same UI at, admitted as the
   * public origin is (`kb ui --alias-origin`). Links that leave the page
   * still name the public origin, or the listener's own address when there
   * is none; an alias is never one. Default: none.
   */
  aliasOrigins?: readonly string[];
  /**
   * What an app that frames the page may have (`kb ui --embed-origin`): its
   * `origins` are sent as the page's `frame-ancestors` beside its own, and
   * the whole is told to the page, so a framed page can tell its embedder
   * its tab session. Default: {@link NO_EMBEDDING}, so only the page's own
   * origin may frame it.
   */
  embedding?: Embedding;
  /**
   * The identity providers this deployment names the person with
   * (`auth.ts`): plugins that contribute to `IdentityPoint`, held whatever
   * the store switches, as its identity configuration selects them
   * (`identityPlugins`). Default: none, so the page is the account that
   * runs the server; with any, a page none of them names is nobody's, and
   * the server does not start unless every one loads (it fails closed). The
   * composition root names them, as it names every plugin it hosts.
   */
  identity?: readonly Plugin[];
  /**
   * The extensions this server hosts (`plugins.ts`), their plugins loaded in
   * order after the host itself, and each reported in `kb.manifest` beside
   * the registry's. The caller, a composition root, names them; the server
   * names none.
   */
  extensions?: readonly ExtensionEntry[];
  /**
   * The wire of the surface a person opened this root from (`kb ui`), whose
   * call registers the root among their locations once the server listens,
   * before it writes its presence. A server nobody opened a root with (a
   * test, a harness) registers nothing.
   */
  openedBy?: SurfaceWire;
  /**
   * Where the builds this server and earlier ones served are kept, so a tab
   * of an earlier build is still served its chunks (`build-archive.ts`).
   * Default: `ui-builds` in kb's cache, which a test run that names no cache
   * has none of; `null` keeps none.
   */
  builds?: string | null;
  /**
   * Watch the root's own `.kb/extensions/` for this run (`kb ui
   * --watch-extensions`), whatever core's setting says; without it, the
   * server watches while the setting is on (DESIGN.md → Watching the root's
   * own extensions). Default: false.
   */
  watchExtensions?: boolean;
}

/**
 * What a server serves whichever way it is started: the options `kb ui`'s
 * start paths ({@link startDevServer}, {@link startProductionUi},
 * {@link runUiCli}) hand {@link startUi} as they were given.
 */
export type ServedOptions = Pick<
  UiServerOptions,
  | "root"
  | "captureOnly"
  | "publicOrigin"
  | "aliasOrigins"
  | "embedding"
  | "identity"
  | "extensions"
  | "openedBy"
  | "watchExtensions"
>;

export interface UiServerHandle {
  /** Where it listens: the TCP port it bound (0 resolved), or its socket. */
  at: UiListener;
  /** Where the page is: the TCP listener's address, or the proxy's public origin. */
  url: string;
  /**
   * What it hosts beside the registry: its families' report rows and the
   * kernel it holds them in, which its runtime reaches their actions through.
   */
  hosted: HostedFamilies;
  /** Close the scope that owns the listener and the ingest lanes. */
  stop: Effect.Effect<void>;
}

/** Open `url` in the person's browser, as `kb ui` and `kb open` do. */
export function openBrowser(url: string): void {
  const cmd =
    process.platform === "darwin"
      ? ["open", url]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", "", url]
        : ["xdg-open", url];
  Bun.spawn(cmd, {
    stdout: "ignore",
    stderr: "ignore",
    stdin: "ignore",
  });
}

/** Bun's `send` answers 0 when it dropped the frame, and throws on a closed socket. */
function clientSend(ws: Bun.ServerWebSocket<WsData>): ClientSend {
  return (text) =>
    Effect.suspend(() => {
      try {
        if (ws.send(text) !== 0) return Effect.void;
      } catch {
        // closed under us: the same as dropped
      }
      return Effect.fail(new ClientGone());
    });
}

/**
 * Ingest an external write: bring the session up to date, then say what
 * changed.
 *
 * The store's tail is durable and shared, so a write another process made is
 * already recorded in it by the time this fires — `refresh` reads those
 * transactions rather than reconstructing them, which is both cheaper and the
 * only version that agrees with the writer about what happened. It doubles as
 * the double-fire guard: the store's `changes` also report writes this session made,
 * and those are already at head.
 *
 * The diff is the fallback for a write nobody recorded — a hand-edited
 * `nodes.jsonl`, an older kb, a restore from backup. A file event carries no
 * transaction, only "something happened", so that case is the one place a
 * delta still has to be recovered by comparing node sets. It runs only when
 * the reload replaced something and the tail had nothing to say: a session
 * that was current has nothing to compare (the store's `changes` announce
 * this session's own commits too, and comparing two copies of a large graph
 * to find no difference costs more than the commit did), and a change the
 * tail already explained would otherwise be recorded twice — once as the writer authored it and once
 * as this session re-derived it. An empty transaction is not appended either:
 * it costs a rev and a frame and says nothing.
 */
export const ingestExternalWrite = Effect.fn("kb.ingestExternalWrite")(function* (ctx: KbContext) {
  const replaced = yield* reloadEffect(ctx);
  // The tail explained the change, so nothing here has to guess at it; and a
  // session that was already current (the echo of its own commit) has nothing
  // to compare.
  if (ctx.log.refresh().length > 0 || replaced === null) return;
  const ops = diffTx(replaced, ctx.index.storedNodes());
  if (ops.upserts.length === 0 && ops.deletes.length === 0) return;
  yield* ctx.log.append(ops, yield* currentIso);
});

/**
 * Ingest a change under `.kb/queries/`: re-list the saved queries and let the
 * virtual set record what moved.
 *
 * The saved-query sidebar is a projection of `.kb/queries/*.edn`. It shares
 * the store's directory watch but not its sampler: the store lane runs
 * `changes` (directory events plus `STORE_CHANGES_POLL`, announced only when
 * the fingerprint moves), while this lane runs `directorySignals` alone and
 * ingests every tick, since the listing has no fingerprint and `sync` already
 * records nothing when nothing moved. Either way the change reaches clients as
 * the same kind of frame (`DESIGN.md` → Storage).
 */
export const ingestSavedQueries = Effect.fn("kb.ingestSavedQueries")(function* (
  root: string,
  queries: SavedQuerySet,
) {
  const saved = yield* listSavedQueriesEffect(root);
  yield* queries.sync(savedQueryNodes(saved), yield* currentIso);
});

/**
 * Run `ingest` once per element of `signals`, for as long as the server lives.
 *
 * Two things feed a session from outside — the store's own `changes`, and the
 * `.kb/queries/` listing — and they differ only in what they run, so this
 * takes the program rather than the source. One element is ingested at a
 * time: a signal that lands while an ingest runs is taken after it, never
 * beside it. A failed ingest — an error or a defect — is dropped rather than
 * ending the lane, since the next signal re-reads everything it needs; the
 * error is said on the terminal, where a store that went is told of (its pages
 * only find kb away). An interruption is not a failure to drop: it is the
 * server stopping, and a lane that swallowed it would keep sampling a root
 * nobody serves any more.
 */
function ingestEach(
  signals: Stream.Stream<unknown>,
  ingest: Effect.Effect<void, DomainError>,
): Effect.Effect<void> {
  const told = Effect.tapError(ingest, (err) =>
    Effect.sync(() => writeErr(`kb ui: ${err.message}`)),
  );
  return Stream.runForEach(signals, () =>
    Effect.catchCause(told, (cause) =>
      Cause.hasInterrupts(cause) ? Effect.interrupt : Effect.void,
    ),
  );
}

/**
 * The Bun.serve boundary. Bun owns the TCP listen, the WebSocket upgrade and
 * response delivery; every callback here forks or returns one Effect against
 * the layers the caller already built.
 */
function serveUi(deps: {
  where: BindOptions;
  at: UiListener;
  uiPort: number | undefined;
  /** Every origin a proxy serves the UI at: the public origin and its aliases. */
  proxyOrigins: readonly string[];
  captureOnly: boolean;
  embedding: Embedding;
  root: string;
  ctx: KbContext;
  sockets: ReturnType<typeof pendingRequests>;
  health: ReturnType<typeof requestHealth>;
  hub: SubscriptionHub;
  hosted: HostedFamilies;
  /** The server's kernel, whose identity providers say who a request is. */
  kernel: Kernel;
  /**
   * The deployment names its people by identity providers
   * ({@link UiServerOptions.identity}), so a request none of them names is
   * nobody's, never the server's owner's, whatever is loaded.
   */
  namesPeople: boolean;
  /** Where earlier builds are kept ({@link UiServerOptions.builds}). */
  builds: string | null;
}): Bun.Server<WsData> {
  const { ctx, hub, sockets, health } = deps;
  const runSocket = (effect: Effect.Effect<void>): void => {
    void sockets.run(() => Effect.runPromiseExit(effect));
  };
  // Built on the first request, once the listener knows its port (0 binds an ephemeral one).
  let guard: RequestGuard | null = null;
  return Bun.serve<WsData>({
    ...deps.where,
    fetch(req, srv) {
      const url = new URL(req.url);
      const at = bound(deps.at, srv);
      guard ??= requestGuard({
        at,
        uiPort: deps.uiPort,
        proxyOrigins: deps.proxyOrigins,
        captureOnly: deps.captureOnly,
        identify: (request) => identifyBy(deps.kernel.contributions(IdentityPoint), request),
        owner: () =>
          deps.namesPeople || deps.kernel.contributions(IdentityPoint).length > 0
            ? null
            : serverOwner(),
      });
      const admission = guard.admit(req, url);
      if ("refused" in admission) return admission.refused;
      const { caller } = admission;

      if (url.pathname === "/ws" && req.method === "GET") {
        // Every connection is its own client. A tab names itself in the
        // screens it publishes, which outlive a reconnect.
        const ok = srv.upgrade(req, { data: { clientId: crypto.randomUUID(), caller } });
        if (!ok) {
          return new Response("WebSocket upgrade failed", { status: 400 });
        }
        return undefined;
      }

      if (req.method === "GET" && url.pathname === "/api/health") return health.response();
      return health.run(req, url.pathname, (held) =>
        handleHttpRequest(
          req,
          caller.wire,
          {
            caller,
            root: deps.root,
            page: uiAddressOf(at),
            ctx,
            hub,
            hosted: deps.hosted,
            embedding: deps.embedding,
            builds: deps.builds,
          },
          held,
        ),
      );
    },
    websocket: {
      open(ws) {
        runSocket(hub.addClient(ws.data.clientId, clientSend(ws), ws.data.caller));
      },
      message(ws, message) {
        const text = typeof message === "string" ? message : new TextDecoder().decode(message);
        runSocket(hub.handleMessage(ws.data.clientId, text));
      },
      close(ws) {
        runSocket(hub.removeClient(ws.data.clientId));
      },
    },
  });
}

/**
 * Where `opts` asks the server to listen. A socket is reached through its
 * proxy alone, so it needs the proxy's public origin, which is where its
 * page is. Its path is absolute and its origin bare, as its presence names
 * them for a process in any directory.
 */
function listenerOf(opts: UiServerOptions): Effect.Effect<UiListener, DomainError> {
  if (opts.socket === undefined) {
    return Effect.succeed({
      kind: "tcp",
      hostname: opts.hostname ?? "127.0.0.1",
      port: opts.port ?? UI_DEFAULT_PORT,
    });
  }
  if (opts.publicOrigin === undefined) {
    return Effect.fail(
      domainError(
        "invalid_input",
        "a socket listener is reached through its proxy; name the proxy's public origin",
      ),
    );
  }
  const { socket, publicOrigin } = opts;
  return Effect.try({
    try: (): UiListener => ({
      kind: "socket",
      path: resolve(socket),
      origin: new URL(publicOrigin).origin,
    }),
    catch: () => domainError("invalid_input", `${publicOrigin} is not a public origin`),
  });
}

/** Where `server` listens, as `at` asked: a TCP port of 0 is the one it bound. */
function bound(at: UiListener, server: { port?: number | undefined }): UiListener {
  return at.kind === "tcp" ? { ...at, port: server.port ?? at.port } : at;
}

/**
 * A root a person serves is one of their locations. Not being listed costs
 * the picker only, so it is reported and the server serves. It is
 * ranked before presence is written: whoever starts this server reads the
 * presence as the start being done, so by then the root is ranked first.
 */
const takeOpenedRoot = Effect.fn("kb.takeOpenedRoot")(function* (served: {
  ctx: KbContext;
  layer: Layer.Layer<ActionHandlerEnv>;
  openedBy: SurfaceWire;
}): Effect.fn.Return<void> {
  const { ctx, layer, openedBy } = served;
  const told = yield* registerOpenedRoot(ctx, openedBy).pipe(Effect.provide(layer));
  for (const line of told) writeErr(`kb ui: ${line}`);
});

/** A browser listener tells other processes where to find its tabs. */
const announceUi = Effect.fn("kb.announceUi")(function* ({
  ctx,
  layer,
  openedBy,
  at,
  lifetime,
}: {
  ctx: KbContext;
  layer: Layer.Layer<ActionHandlerEnv>;
  openedBy: SurfaceWire | undefined;
  at: UiListener;
  lifetime: Scope.Scope;
}) {
  if (openedBy !== undefined) yield* takeOpenedRoot({ ctx, layer, openedBy });
  yield* writeUiPresence(ctx.root, at).pipe(
    Effect.catch((err) => Effect.sync(() => writeErr(`kb ui: ${err.message}`))),
  );
  yield* Scope.addFinalizer(
    lifetime,
    clearUiPresence(ctx.root, at).pipe(Effect.provide(bunFileSystemLayer), Effect.ignore),
  );
});

/** One observer owns graph switches and the registry identity announced to clients. */
const observeExtensions = Effect.fn("kb.observeExtensions")(function* (
  ctx: KbContext,
  hosted: HostedExtensions,
  hub: SubscriptionHub,
) {
  const registry = sessionRegistry(ctx, hosted.kernel);
  let composition = yield* registry;
  const announceComposition = Effect.gen(function* () {
    const next = yield* registry;
    if (next === composition) return;
    composition = next;
    yield* hub.manifestChanged();
  });
  // A switch written anywhere reaches this session's log; the server composes what it says.
  const fork = Effect.runForkWith(yield* Effect.context());
  const unsubscribe = ctx.log.subscribe((tx) => {
    const ids = [...tx.ops.upserts.map(({ id }) => id), ...tx.ops.deletes];
    fork(
      Effect.gen(function* () {
        if (ids.some((id) => hosted.switches.has(id))) yield* hosted.converge;
        yield* announceComposition;
      }).pipe(Effect.provide(bunFileSystemLayer)),
    );
  });
  // Runtime changes include machine-local trust even when the loaded extension set is unchanged.
  // That state is part of kb.manifest too, and pages must withdraw revoked confirmations. What
  // kb.manifest reports is the composition and the machine's trusted digests, so a signal that
  // moved neither (a watcher's first reading at start, a rewrite of the same bytes) tells nobody;
  // a trust reading that fails reads as moved.
  const trusted = Effect.gen(function* () {
    const records = yield* (yield* CodeTrust).records;
    return JSON.stringify(records.map(({ digest }) => digest).toSorted());
  }).pipe(
    Effect.orElseSucceed(() => null),
    Effect.provide(codeTrustLayer().pipe(Layer.provide(bunFileSystemLayer))),
  );
  let told = yield* trusted;
  const refresh = Effect.gen(function* () {
    const next = yield* registry;
    const reading = yield* trusted;
    if (next === composition && reading !== null && reading === told) return;
    composition = next;
    told = reading;
    yield* hub.manifestChanged();
  }).pipe(Effect.provide(bunFileSystemLayer));
  return { refresh, unsubscribe };
});

/**
 * Whether the server watches the root's own extensions, each time that
 * changes: always, when this run `asked` (`--watch-extensions`); otherwise
 * as core's setting reads now and after each write to core's node, from
 * any surface, since every write reaches the session's log.
 */
function extensionWatching(ctx: KbContext, asked: boolean): Stream.Stream<boolean> {
  if (asked) return Stream.succeed(true);
  const read = () =>
    extensionsWatched(
      (id) => ctx.index.getNode(id),
      (warning) => writeErr(`kb ui: the extensions.watch setting: ${warning} (read as off)`),
    );
  return Stream.callback<boolean>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const unsubscribe = ctx.log.subscribe((tx) => {
          const ids = [...tx.ops.upserts.map(({ id }) => id), ...tx.ops.deletes];
          if (ids.includes(EXTENSIONS_WATCH_NODE)) Queue.offerUnsafe(queue, read());
        });
        Queue.offerUnsafe(queue, read());
        return unsubscribe;
      }),
      (unsubscribe) => Effect.sync(unsubscribe),
    ),
  ).pipe(Stream.changes);
}

/** Every runtime or watched-source change uses the same composition refresh path. */
function extensionSignals(ctx: KbContext, hub: SubscriptionHub, watchExtensions: boolean) {
  const edits = extensionWatching(ctx, watchExtensions).pipe(
    Stream.tap((on) => hub.extensionWatch(on ? ownExtensionPath(ctx.root) : null)),
    Stream.switchMap((on) => (on ? ownExtensionEdits(ctx.root) : Stream.empty)),
  );
  return Stream.merge(extensionRuntimeChanges(ctx.root), edits).pipe(
    Stream.provide(bunFileSystemLayer),
  );
}

/**
 * Every identity provider the deployment chose is loaded, or `kb ui` does not
 * start: a provider that failed to load would leave its people unnamed, and
 * a server that guessed who they are would fail open.
 */
function identityLoaded(
  kernel: Kernel,
  identity: readonly Plugin[],
): Effect.Effect<void, DomainError> {
  const active = new Set(
    kernel
      .plugins()
      .filter((state) => state.status === "active")
      .map((state) => state.name),
  );
  const down = identity.map(({ name }) => name).filter((name) => !active.has(name));
  return down.length === 0
    ? Effect.void
    : Effect.fail(
        domainError("invalid_input", `identity provider ${down.join(", ")} did not load`),
      );
}

const watchNotifications = Effect.fn("kb.watchNotifications")(function* (
  ctx: KbContext,
  layer: Layer.Layer<ActionHandlerEnv>,
  lifetime: Scope.Scope,
) {
  // A burst of commits while the provider sends needs one fresh read.
  const changes = yield* Queue.sliding<void>(1);
  const stop = ctx.log.subscribe(() => {
    Queue.offerUnsafe(changes, undefined);
  });
  yield* Scope.addFinalizer(lifetime, Effect.sync(stop));
  yield* Effect.forkIn(
    Effect.gen(function* () {
      let previous: string | undefined;
      for (;;) {
        previous = yield* observeUpcoming(previous).pipe(
          Effect.provide(layer),
          Effect.catchCause(() => Effect.succeed(previous)),
        );
        yield* Queue.take(changes);
      }
    }),
    lifetime,
  );
});

/**
 * Start the `kb ui` HTTP+WS server.
 *
 * Single Bun.serve / Effect runtime boundary: `Bun.serve` owns the TCP listen,
 * WebSocket upgrade, and response delivery (`Bun.file` bodies). Request
 * routing, asset/static reads, hub message processing, publishing, and reload
 * are Effect programs provided with FileSystem/KbStore layers. Binds
 * 127.0.0.1 only by default.
 */
const startUiIn = Effect.fn("kb.startUiIn")(function* (
  opts: UiServerOptions,
  lifetime: Scope.Closeable,
): Effect.fn.Return<UiServerHandle, DomainError, FileSystem> {
  const asked = yield* listenerOf(opts);
  const openBrowserFlag = opts.captureOnly !== true && opts.openBrowser !== false;

  const textCandidates = yield* Effect.acquireRelease(
    Effect.sync(() => new FtsTextCandidates()),
    (index) => Effect.sync(() => index.close()),
  ).pipe(Scope.provide(lifetime));
  const ctx = yield* openKbScoped(opts.root, textCandidates).pipe(Scope.provide(lifetime));
  const kernel = makeKernel({ host: "server" });
  yield* Scope.addFinalizer(lifetime, kernel.shutdown);
  const hub = new SubscriptionHub(ctx, channelsOf(ctx, kernel), opts.embedding ?? NO_EMBEDDING);
  yield* Scope.addFinalizer(
    lifetime,
    Effect.sync(() => hub.dispose()),
  );
  const hosted = yield* loadServerPlugins(
    kernel,
    ctx,
    hub.screens,
    opts.extensions ?? [],
    opts.identity ?? [],
  );
  yield* identityLoaded(kernel, opts.identity ?? []);
  const observation = yield* observeExtensions(ctx, hosted, hub);
  yield* Scope.addFinalizer(lifetime, Effect.sync(observation.unsubscribe));
  const queries = new SavedQuerySet(ctx);

  const layer = serverRuntimeLayer(ctx, hub.screens, hosted);
  // The directory has to be there to be watched, and `kb ui` is the surface
  // that projects it — a root that has never saved a query would otherwise
  // never notice its first one.
  const savedDir = queriesDir(opts.root);
  yield* Effect.gen(function* () {
    const fs = yield* FileSystem;
    yield* fs.makeDirectory(savedDir, { recursive: true });
  }).pipe(Effect.ignoreCause);

  const cache = yield* currentCache;
  const defaultBuilds = cache === null ? null : join(cache, "ui-builds");
  const builds =
    opts.captureOnly === true ? null : opts.builds === undefined ? defaultBuilds : opts.builds;

  yield* watchNotifications(ctx, layer, lifetime);
  // Bind before starting the background watchers.
  const sockets = pendingRequests();
  const health = requestHealth((line) => writeErr(`kb ui: ${line}`));
  yield* Scope.addFinalizer(
    lifetime,
    Effect.promise(() => health.settle()),
  );
  const server = yield* listen(asked, lifetime, (where) =>
    serveUi({
      where,
      at: asked,
      uiPort: opts.uiPort,
      captureOnly: opts.captureOnly === true,
      proxyOrigins: [
        ...(opts.publicOrigin === undefined ? [] : [opts.publicOrigin]),
        ...(opts.aliasOrigins ?? []),
      ],
      embedding: opts.embedding ?? NO_EMBEDDING,
      root: opts.root,
      ctx,
      sockets,
      health,
      hub,
      hosted,
      kernel,
      namesPeople: (opts.identity ?? []).length > 0,
      builds,
    }),
  );
  // Kept beside the server's start, not before it: the tabs it keeps them
  // for are of earlier builds, which earlier starts kept.
  if (builds !== null) yield* Effect.forkIn(recordBuild(builds, UI_DIST), lifetime);

  yield* Scope.addFinalizer(
    lifetime,
    Effect.promise(() => server.stop(true).then(sockets.settle)),
  );

  // The store says when it moved; the server never names its files. The first
  // element is the state once the subscription is armed, so a write that
  // landed between the open above and the watch is caught by it too.
  yield* Effect.forkIn(
    ingestEach(ctx.store.changes, ingestExternalWrite(ctx).pipe(Effect.provide(layer))),
    lifetime,
  );
  yield* Effect.forkIn(
    ingestEach(extensionSignals(ctx, hub, opts.watchExtensions === true), observation.refresh),
    lifetime,
  );
  yield* Effect.forkIn(
    ingestEach(
      directorySignals([savedDir], watch),
      ingestSavedQueries(opts.root, queries).pipe(Effect.provide(layer)),
    ),
    lifetime,
  );

  const at = bound(asked, server);
  const url = uiAddressOf(at);
  if (opts.captureOnly !== true) {
    yield* announceUi({ ctx, layer, at, openedBy: opts.openedBy, lifetime });
  }

  if (openBrowserFlag) openBrowser(url);

  return {
    at,
    url,
    hosted,
    stop: Scope.close(lifetime, Exit.void),
  };
});

/** Keep the host scope through a successful start and release it on startup failure. */
export const startUi = Effect.fn("kb.startUi")(function* (opts: UiServerOptions) {
  return yield* Effect.acquireUseRelease(
    Effect.sync(() => Scope.makeUnsafe("sequential")),
    (lifetime) => startUiIn(opts, lifetime),
    (lifetime, exit) => (Exit.isFailure(exit) ? Scope.close(lifetime, exit) : Effect.void),
  );
}, Effect.provide(bunFileSystemLayer));

export interface UiDevServer {
  backend: UiServerHandle;
  child: UiDevChild;
  /** Browser URL for the Vite dev server. */
  url: string;
  /** Kill the Vite child and stop the backend listener. */
  stop: Effect.Effect<void>;
}

/**
 * `kb ui --dev`: the kb backend plus a Vite dev child that proxies /api,
 * /assets and /ws back to it (HMR on the Vite port). Fails fast — stopping
 * the backend — if either cannot come up (e.g. backend port already bound).
 */
export const startDevServer = Effect.fn("kb.startDevServer")(function* (
  opts: ServedOptions & {
    backendPort: number;
    devPort: number;
    uiRoot: string;
    spawn?: UiDevSpawn;
  },
): Effect.fn.Return<UiDevServer, DomainError, FileSystem> {
  const { backendPort, devPort, uiRoot, spawn: spawnDev, ...served } = opts;
  const backend = yield* startUi({
    ...served,
    port: backendPort,
    openBrowser: false,
    uiPort: devPort,
  });
  const spawn = spawnDev ?? bunSpawnDev;
  const child = yield* Effect.try({
    try: () =>
      spawn({
        cmd: "bun",
        args: ["run", "dev", "--port", String(devPort)],
        cwd: join(uiRoot),
        env: childProcessEnv("tool", {
          // Vite proxy target: /api, /assets, /ws all route to the kb backend.
          KB_UI_API_PORT: new URL(backend.url).port,
        }),
      }),
    catch: ensureDomainError,
  }).pipe(Effect.tapError(() => backend.stop));
  return {
    backend,
    child,
    url: `http://127.0.0.1:${devPort}`,
    stop: Effect.sync(() => {
      child.kill();
    }).pipe(Effect.andThen(backend.stop)),
  };
}, Effect.provide(bunFileSystemLayer));

/**
 * Production lifecycle: ensure the built UI is present and fresh, then serve.
 * The build step is injectable for tests (fake runner, no live checkout).
 */
export const startProductionUi = Effect.fn("kb.startProductionUi")(function* (
  opts: ServedOptions & {
    port: number;
    socket?: string;
    openBrowser: boolean;
    uiRoot: string;
    ensureBuilt?: EnsureUiBuilt;
  },
): Effect.fn.Return<{ handle: UiServerHandle; build: UiEnsureResult }, DomainError, FileSystem> {
  const { uiRoot, ensureBuilt, ...served } = opts;
  const ensure = ensureBuilt ?? ensureUiBuilt;
  const build = yield* ensure(uiRoot, UI_DIST).pipe(Effect.mapError(ensureDomainError));
  const handle = yield* startUi(served);
  return { handle, build };
}, Effect.provide(bunFileSystemLayer));

/** Stop on SIGINT/SIGTERM; the returned function detaches on the normal path. */
function onTerminationSignal(stop: Effect.Effect<void>): () => void {
  const handler = (): void => {
    Effect.runFork(stop);
    process.exit(0);
  };
  process.once("SIGINT", handler);
  process.once("SIGTERM", handler);
  return () => {
    process.off("SIGINT", handler);
    process.off("SIGTERM", handler);
  };
}

export interface RunUiCliOptions extends ServedOptions {
  port?: number;
  /** Listen on this Unix socket instead of a port ({@link UiServerOptions.socket}); not with `dev`. */
  socket?: string;
  openBrowser?: boolean;
  dev?: boolean;
  devPort?: number;
  uiRoot?: string;
  /** Injectable build-ensure step (default {@link ensureUiBuilt}). */
  ensureBuilt?: EnsureUiBuilt;
  spawnDev?: UiDevSpawn;
}

/**
 * CLI entry used by `kb ui`. Production auto-builds `ui/dist` when required
 * (missing or stale), then serves it; `--dev` spawns the Vite dev server and
 * proxies to the kb backend. Stays alive until signal (production) or the Vite
 * child exits (dev).
 */
export const runUiCli = Effect.fn("kb.runUiCli")(function* (
  opts: RunUiCliOptions,
): Effect.fn.Return<never, DomainError, FileSystem> {
  const {
    port,
    socket,
    openBrowser: asked,
    dev,
    devPort,
    uiRoot,
    ensureBuilt,
    spawnDev,
    ...served
  } = opts;
  const open = asked !== false;

  if (served.captureOnly === true) {
    if (dev === true)
      return yield* domainError("invalid_input", "--capture-only cannot serve --dev");
    const handle = yield* startUi({ ...served, port, socket, openBrowser: false });
    const where = handle.at.kind === "socket" ? handle.at.path : handle.url;
    writeErr(`kb capture listening on ${where}`);
    return yield* Effect.never;
  }

  if (dev === true) {
    const started = yield* startDevServer({
      ...served,
      backendPort: port ?? UI_DEFAULT_PORT,
      devPort: devPort ?? UI_DEV_DEFAULT_PORT,
      uiRoot: uiRoot ?? UI_ROOT,
      spawn: spawnDev,
    });
    writeErr(`kb ui dev server listening on ${started.url}`);
    if (open) openBrowser(started.url);

    const detachSignals = onTerminationSignal(started.stop);

    const code = yield* runDevUntilExit(started, (exitCode) => {
      detachSignals();
      if (exitCode !== 0 && exitCode !== null) {
        writeErr(`kb ui: vite dev server exited with code ${exitCode}`);
      }
    });
    process.exit(code === 0 ? 0 : 1);
  }

  const { build, handle } = yield* startProductionUi({
    ...served,
    port: port ?? UI_DEFAULT_PORT,
    socket,
    openBrowser: open,
    uiRoot: uiRoot ?? UI_ROOT,
    ensureBuilt,
  });
  if (build.built) {
    writeErr(`kb ui: built UI at ${relative(process.cwd(), UI_DIST)} (${build.state})`);
  }
  const where = handle.at.kind === "socket" ? handle.at.path : handle.url;
  writeErr(`kb ui listening on ${where}; the page is ${handle.url}`);
  // The listener owns the process from here; the scope closes on signal.
  return yield* Effect.never;
}, Effect.provide(bunFileSystemLayer));
