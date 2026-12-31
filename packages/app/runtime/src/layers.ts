import { BUNDLED_MARKETPLACES } from "@kb/bundled";
import { registeredLocationPaths } from "./bundled.ts";
import { SourceReader } from "@kb/extension-source";
import { gitSourceReader } from "@kb/source-git";
import { extensionCompilerLayer } from "./installed-extensions.ts";
import { Cause, Context, Effect, Layer } from "effect";
import { bunFileSystemLayer } from "./platform.ts";
import { engineOf, KbIndexService, QueryEngineService } from "@kb/query";
import { viewCatalogOf } from "@kb/views";
import {
  ActionCatalog,
  BundledMarketplaces,
  NotificationPush,
  CaptureTarget,
  CurrentInterception,
  ExtensionCatalog,
  ExtensionFailures,
  FamilyKernels,
  type FamilyKernel,
  type HostedFamilies,
  type ActionHandlerEnv,
  kbCtxLayer,
  kbStoreLayer,
  SessionSeed,
  failed,
  type KbContext,
  CoreInvoke,
  CurrentCall,
  HostSecrets,
  type CoreInvoker,
  type SecretSource,
  type Screens,
  kernelCaptureTarget,
  TemplateRegistry,
  ViewCatalog,
  ViewKeyPoint,
} from "@kb/contracts";
import { UntrustedEngine, callWithin } from "@kb/sandbox";
import { quickjsEngine } from "@kb/sandbox-quickjs";
import {
  assetsLayer,
  codeTrustLayer,
  currentData,
  extensionStorageLayer,
  legacyTrustLayer,
  ignoredRootFilesLayer,
  legacyDocsViewsLayer,
  savedQueriesLayer,
} from "@kb/workspace-fs";
import { graphWritesLayer } from "@kb/operations";
import {
  invokeReceiptEffect,
  reachableActions,
  receiptFromError,
  sessionRegistry,
  type Registry,
} from "./registry.ts";
import { sessionSeed } from "./session-schema.ts";
import { kbRootsLayer } from "./roots.ts";
import { remoteScreensLayer } from "./screens.ts";

/**
 * Full runtime for a root: Bun FileSystem + EffectStore + opened KbCtx +
 * core's write path over that session (`GraphWrites`) + the workspace ports
 * backed by `.kb/` on disk + the UI tabs' screens, held by the `kb ui`
 * serving the root + the view catalog the registry's plugins
 * contributed + QuickJS as the engine untrusted code runs on and the invoke
 * core under code it runs (`UntrustedEngine` and `CoreInvoke`, which a view's
 * figure and a script run once run code on and call actions through) + the render templates and the action
 * catalog the registry resolved from core, bundled and `.kb/extensions`
 * contributions.
 *
 * This is where "the actions run anywhere" is paid for: the actions ask for
 * {@link SavedQueries}, {@link Assets}, `CodeTrust` and `Screens`, and this
 * composition root is the only place that says those are files under
 * `ctx.root` and a server found through it. `KbRoots` is the other roots on
 * this machine, each opened as this one is.
 *
 * `screens` is where the tabs are. Every process but the `kb ui` server
 * reaches that server's (the default); the server holds them itself and
 * passes its own, so it never has a way to ask itself.
 *
 * `hosted` is what the host composes beside the registry (the `kb ui`
 * server's agent): the extension catalog reports its rows, read at each
 * call, after the registry's families, and its kernel is one of the
 * `FamilyKernels` beside the registry's, so the actions it contributes are
 * listed and reached with the registry's (`reachableActions`), and the
 * views it contributes are in the view catalog with the registry's
 * (`familyViews`). A process that hosts nothing reports none.
 */
export function kbRuntimeLayer(
  ctx: KbContext,
  screens: Layer.Layer<Screens> = remoteScreensLayer(ctx.root).pipe(
    Layer.provide(bunFileSystemLayer),
  ),
  hosted?: HostedFamilies,
): Layer.Layer<ActionHandlerEnv> {
  return Layer.mergeAll(
    Layer.effectContext(sessionServices(ctx)),
    screens,
    Layer.succeed(CoreInvoke, coreInvoke(ctx, screens, hosted)),
    Layer.effectContext(registryServices(ctx, hosted).pipe(Effect.provide(bunFileSystemLayer))),
  );
}

/**
 * The services a session's calls share whatever its registry holds: each is
 * made of the session itself (its root, its store, its graph) and the
 * person's data directory, reads what it answers from disk when it is asked,
 * and holds nothing that has to be released. None may keep what is true of
 * the first call alone: the context it is made in (its scope, its caller, its
 * clock), or what the machine and its environment say then.
 */
const sessionLayer = (ctx: KbContext) =>
  Layer.mergeAll(
    bunFileSystemLayer,
    extensionStorageLayer.pipe(Layer.provide(bunFileSystemLayer)),
    extensionCompilerLayer,
    Layer.succeed(SourceReader, gitSourceReader()),
    Layer.succeed(BundledMarketplaces, BUNDLED_MARKETPLACES),
    kbStoreLayer(ctx.store),
    kbCtxLayer(ctx),
    graphWritesLayer.pipe(Layer.provide(Layer.merge(kbCtxLayer(ctx), kbStoreLayer(ctx.store)))),
    Layer.succeed(KbIndexService, ctx.index),
    Layer.succeed(QueryEngineService, engineOf(ctx.index)),
    savedQueriesLayer(ctx.root).pipe(Layer.provide(bunFileSystemLayer)),
    assetsLayer(ctx.root).pipe(Layer.provide(bunFileSystemLayer)),
    codeTrustLayer().pipe(Layer.provide(bunFileSystemLayer)),
    legacyTrustLayer().pipe(Layer.provide(bunFileSystemLayer)),
    ignoredRootFilesLayer.pipe(Layer.provide(bunFileSystemLayer)),
    legacyDocsViewsLayer(ctx.root).pipe(Layer.provide(bunFileSystemLayer)),
    kbRootsLayer(registeredLocationPaths).pipe(Layer.provide(bunFileSystemLayer)),
    Layer.succeed(
      UntrustedEngine,
      quickjsEngine(() => import("./quickjs-build.ts").then((own) => own.processQuickJS)),
    ),
    Layer.succeed(HostSecrets, PROCESS_SECRETS),
  );

type SessionServices = Context.Context<Layer.Success<ReturnType<typeof sessionLayer>>>;

const made = new WeakMap<
  KbContext,
  { readonly data: string; readonly services: SessionServices }
>();

/** {@link sessionLayer}'s services, made once a session, and again for another data directory. */
const sessionServices = Effect.fnUntraced(function* (
  ctx: KbContext,
): Effect.fn.Return<SessionServices> {
  const data = yield* currentData;
  const held = made.get(ctx);
  if (held?.data === data) return held.services;
  const services = yield* Effect.scoped(Layer.build(sessionLayer(ctx)));
  made.set(ctx, { data, services });
  return services;
});

/**
 * The services the session's registry decides, all read from the one
 * selected here, so they agree with each other: its templates, views,
 * capture target, guards and actions, what it loaded and what it could not.
 */
const registryServices = Effect.fnUntraced(function* (
  ctx: KbContext,
  hosted: HostedFamilies | undefined,
) {
  const hostedRows = hosted?.rows ?? Effect.succeed([]);
  // The host converges on its switches first (`rows`), so the registry is composed beside what it holds.
  yield* hostedRows;
  const registry = yield* sessionRegistry(ctx, hosted?.kernel);
  const kernels = familyKernels(registry, hosted);
  return Context.empty().pipe(
    Context.add(SessionSeed, sessionSeed(ctx)),
    Context.add(TemplateRegistry, registry.templates),
    Context.add(ViewCatalog, familyViews(kernels)),
    Context.add(NotificationPush.current, NotificationPush.forStore(registry.kernel, ctx.root)),
    Context.add(CaptureTarget, kernelCaptureTarget(registry.kernel)),
    Context.add(ExtensionCatalog, [...registry.families, ...(yield* hostedRows)]),
    Context.add(ExtensionFailures, registry.failures),
    Context.add(FamilyKernels, kernels),
    Context.add(ActionCatalog, reachableActions(registry, kernels).manifestEntries),
    // The session's guards and interceptors: a commit made under this layer
    // is put to them whoever planned it.
    Context.add(CurrentInterception, registry.interception),
  );
});

/**
 * The process's secret store as code the core runs reads it (`readSecret`):
 * loaded at the first key read, so a command that reads none never loads
 * the keychain or the sealed store.
 */
const PROCESS_SECRETS: SecretSource = {
  resolve: (ref) =>
    Effect.promise(() => import("./secrets.ts")).pipe(
      Effect.flatMap(({ processSecrets }) => processSecrets().resolve(ref)),
    ),
};

/** The kernels a host holds families in: the registry's, then the one it hosts beside it, if any. */
function familyKernels(registry: Registry, hosted: HostedFamilies | undefined): FamilyKernel[] {
  return [
    { source: "registry", kernel: registry.kernel },
    ...(hosted === undefined ? [] : [{ source: "host" as const, kernel: hosted.kernel }]),
  ];
}

/**
 * The view catalog of every kernel a host holds families in
 * (`familyKernels`): the views their plugins contributed to `ViewKeyPoint`,
 * so a view of a family the host composes beside the registry (the events'
 * calendar) is listed, opened and resolved as the registry's are.
 */
function familyViews(kernels: readonly FamilyKernel[]) {
  return viewCatalogOf(
    kernels.flatMap(({ kernel }) => kernel.contributions(ViewKeyPoint).map(({ value }) => value)),
  );
}

/**
 * The invoke core on this root, for code it is already running
 * (`CoreInvoke`): the core applies the caller's admission and the requested
 * scope in the same host's runtime (its tabs' screens and what it hosts).
 */
function coreInvoke(
  ctx: KbContext,
  screens: Layer.Layer<Screens>,
  hosted: HostedFamilies | undefined,
): CoreInvoker {
  return (request, scope) =>
    Effect.gen(function* () {
      const invocation = callWithin(yield* CurrentCall, request);
      if (invocation === null) {
        return failed(
          request.id,
          "forbidden",
          `${request.id} is called while no call runs, and names no actor to make it`,
        );
      }
      return yield* invokeReceiptEffect(ctx, invocation, scope).pipe(
        Effect.provide(kbRuntimeLayer(ctx, screens, hosted)),
      );
    }).pipe(
      Effect.provide(bunFileSystemLayer),
      Effect.catchCause((cause) =>
        Effect.succeed(receiptFromError(request.id, Cause.squash(cause))),
      ),
    );
}

/** Run an Effect that needs KbCtx (+ Bun FileSystem) against a live session. */
export function runWithKb<A, E>(
  ctx: KbContext,
  effect: Effect.Effect<A, E, ActionHandlerEnv>,
): Promise<A> {
  return Effect.runPromise(effect.pipe(Effect.provide(kbRuntimeLayer(ctx))));
}
