import { BUNDLED_MARKETPLACES } from "@kb/bundled";
import { registeredLocationPaths } from "./bundled.ts";
import { SourceReader } from "@kb/extension-source";
import { gitSourceReader } from "@kb/source-git";
import { extensionCompilerLayer } from "./installed-extensions.ts";
import { Cause, Effect, Layer } from "effect";
import { bunFileSystemLayer } from "./platform.ts";
import { engineOf, KbIndexService, QueryEngineService } from "@kb/query";
import { viewCatalogOf } from "@kb/views";
import {
  ActionCatalog,
  BundledMarketplaces,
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
  const hostedRows = hosted?.rows ?? Effect.succeed([]);
  const compose = hostedRows.pipe(
    Effect.andThen(sessionRegistry(ctx, hosted?.kernel)),
    Effect.provide(bunFileSystemLayer),
  );
  // One registry per runtime: every service below reads the one snapshot, so
  // the root's families are read and reconciled once, not once per service.
  return Layer.unwrap(
    Effect.map(Effect.cached(compose), (registry) =>
      Layer.mergeAll(
        bunFileSystemLayer,
        extensionStorageLayer.pipe(Layer.provide(bunFileSystemLayer)),
        extensionCompilerLayer,
        Layer.succeed(SourceReader, gitSourceReader()),
        Layer.succeed(BundledMarketplaces, BUNDLED_MARKETPLACES),
        kbStoreLayer(ctx.store),
        Layer.effect(SessionSeed, registry.pipe(Effect.map(() => sessionSeed(ctx)))),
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
        screens,
        Layer.effect(TemplateRegistry, registry.pipe(Effect.map(({ templates }) => templates))),
        Layer.effect(ViewCatalog, registry.pipe(Effect.map((held) => familyViews(held, hosted)))),
        Layer.effect(
          CaptureTarget,
          registry.pipe(Effect.map(({ kernel }) => kernelCaptureTarget(kernel))),
        ),
        Layer.effect(
          ExtensionCatalog,
          Effect.all([registry, hostedRows]).pipe(
            Effect.map(([{ families }, rows]) => [...families, ...rows]),
          ),
        ),
        Layer.effect(ExtensionFailures, registry.pipe(Effect.map(({ failures }) => failures))),
        Layer.effect(
          FamilyKernels,
          registry.pipe(Effect.map((held) => familyKernels(held, hosted))),
        ),
        Layer.succeed(
          UntrustedEngine,
          quickjsEngine(() => import("./quickjs-build.ts").then((own) => own.processQuickJS)),
        ),
        Layer.succeed(CoreInvoke, coreInvoke(ctx, screens, hosted)),
        Layer.succeed(HostSecrets, PROCESS_SECRETS),
        Layer.effect(
          ActionCatalog,
          registry.pipe(
            Effect.map(
              (held) => reachableActions(held, familyKernels(held, hosted)).manifestEntries,
            ),
          ),
        ),
        // The session's guards and interceptors: a commit made under this layer
        // is put to them whoever planned it.
        Layer.effect(
          CurrentInterception,
          registry.pipe(Effect.map(({ interception }) => interception)),
        ),
      ),
    ),
  );
}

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
function familyViews(registry: Registry, hosted: HostedFamilies | undefined) {
  return viewCatalogOf(
    familyKernels(registry, hosted).flatMap(({ kernel }) =>
      kernel.contributions(ViewKeyPoint).map(({ value }) => value),
    ),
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
