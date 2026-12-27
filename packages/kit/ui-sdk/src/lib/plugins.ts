/**
 * The browser's plugin kernel, which the UI is assembled from.
 *
 * The same `@kb/plugin` kernel the server loads extensions into runs here, so
 * a page is a contribution, not a branch in the shell: a plugin (a shell
 * folder, or a family's `-ui` package) contributes its views, the routes that
 * lead to them, and the sidebar section that lists them, and the shell renders
 * whatever is registered. Unloading a plugin removes all three, because the
 * kernel ties every contribution to the plugin's scope.
 *
 * Each point lives in its own module (`view-point.ts`, `route-point.ts`,
 * `shell-points.ts`); their contract is stated once, in DESIGN-UI.md → UI
 * points: routes and views.
 */
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
  type ComponentType,
} from "react";
import { Cause, Effect } from "effect";
import { runtimeFootprint, type FamilyKernel, type FootprintRow } from "@kb/contracts";
import {
  makeKernel,
  type Contribution,
  type Kernel,
  type Plugin,
  type PointReference,
  type ServiceKey,
  type RoleKey,
  roleCall,
} from "@kb/plugin";
import { isFrameViewKey, type FrameViewKey, type ViewKey } from "@kb/views";
import { roleSelections, type KbNode } from "@kb/model";
import { roleComponent } from "./roles";
import { toast, wordsOf } from "./toast";
import type { FamilyView } from "./view-key";
import type { KeyCatalog } from "./tag-opening";
import { familyViews, findView, ViewPoint, type ProvidedView, type View } from "./view-point.ts";

/**
 * A shared snapshot of the page's provided views and view catalog, held once
 * at a view boundary (`ViewSlot`) so rows and tag chips read it without
 * subscribing per item to the plugin kernel.
 */
export interface ViewSnapshot {
  readonly views: readonly Contribution<ProvidedView>[];
  readonly catalog: KeyCatalog | null;
}

export const ViewSnapshotContext = createContext<ViewSnapshot | null>(null);

export const NOOP_SUBSCRIBE = (): (() => void) => () => {};

/** One kernel per page: everything the UI shows is contributed to it. */
const uiKernel = makeKernel({ host: "page" });

/**
 * Converge the UI kernel on exactly `plugins` (`Kernel.sync`, the one
 * convergence every host uses): a top-level plugin no longer listed unloads,
 * and its routes, views and sidebar section go with it, live. A plugin that
 * fails is reported and leaves nothing behind; the rest of the UI still
 * loads.
 */
export function syncUiPlugins(plugins: readonly Plugin[]): void {
  for (const { name, verb, cause } of Effect.runSync(uiKernel.sync(plugins))) {
    toast(`UI plugin ${name} failed to ${verb}: ${wordsOf(Cause.squash(cause))}`);
  }
}

/** Per-store choices derived by the host from role nodes. */
export function configureUiRoles(
  nodeOf: (id: string) => Pick<KbNode, "id" | "props"> | undefined,
): void {
  Effect.runSync(uiKernel.configureRoles(roleSelections(uiKernel.roles(), nodeOf)));
}

/** The page's admitted claim for one exact role, shared with candidate registration. */
// GAP [[01M6YS6XH9XS4TX7S7AYWXJX3A]] prepared for the owner-blocked keybinding follow-up
export function replacementApproved(owner: string, role: string): boolean {
  return uiKernel.replacementApproved(owner, role);
}

/** Whether a page role's elected provider is its owner's default, no replacement standing in. */
export function defaultElected(role: RoleKey<unknown>): boolean {
  return uiKernel.role(role)?.default ?? true;
}

/** Role consumers get a stable boundary rather than the unguarded implementation. */
export function useRole<P extends object>(role: RoleKey<ComponentType<P>>): ComponentType<P> {
  return roleComponent(uiKernel, role);
}

/**
 * What a page role's provider rejects with when it works and has no answer
 * this time: what it asked was refused, or kb is away. Its message is for
 * the person. It is the role call's typed failure, so the provider keeps
 * its place and the caller gets the words; any other rejection is a fault.
 */
export class Refused extends Error {
  override readonly name = "Refused";
}

/** What a provider's promise comes to: its answer, its refusal, or the fault it is demoted for. */
const answerOf = <A>(ask: () => Promise<A>): Effect.Effect<A, Refused> =>
  Effect.tryPromise({ try: ask, catch: (cause) => cause }).pipe(
    Effect.catch((cause) => (cause instanceof Refused ? Effect.fail(cause) : Effect.die(cause))),
  );

/**
 * Call a page service role's elected provider (`roleCall`): a replacement
 * that dies or overruns `budgetMs` is demoted and the next candidate tried,
 * down to the role's default. A call that fails there rejects, and so does
 * one its provider refused ({@link Refused}); the failure is the caller's to
 * report.
 */
export function callPageRole<C, A>(
  role: RoleKey<C>,
  invoke: (provider: C) => Promise<A>,
  budgetMs: number,
): Promise<A> {
  return Effect.runPromise(
    roleCall(uiKernel, role, (provider) => answerOf(() => invoke(provider)), budgetMs),
  );
}

/** Called after every change to the page kernel's plugins, services or contributions. */
export const subscribeUiKernel = uiKernel.subscribe;

/**
 * The page kernel as the kernel the page holds families in: what the
 * Settings' Extensions part reads the page's half of a family's organisation and
 * ordered points from, beside the server's (`extension.list`).
 */
export const PAGE_FAMILY_KERNEL: FamilyKernel = { source: "page", kernel: uiKernel };

/**
 * A family's footprint on the page (DESIGN.md → Extension families →
 * footprint): what its browser entry, children included, contributed to
 * `kernel`, the page's own by default, as rows from `page`. The server's
 * rows come from `extension.footprint`; Settings joins the two.
 */
export function pageFootprint(family: string, kernel: Kernel = uiKernel): readonly FootprintRow[] {
  return runtimeFootprint(family, { source: "page", kernel });
}

/**
 * A reader for one point that returns the same array until the kernel moves.
 * `useSyncExternalStore` compares snapshots by identity, and the kernel hands
 * out a fresh array per read.
 */
export function pointReader<C>(point: PointReference<C>): () => readonly Contribution<C>[] {
  let version = -1;
  let items: readonly Contribution<C>[] = [];
  return () => {
    if (uiKernel.version() !== version) {
      version = uiKernel.version();
      items = uiKernel.contributions(point);
    }
    return items;
  };
}

/**
 * The page kernel as something to read, never to load into: its points, the
 * plugins it holds, and its version. What the page's own invoke reads its
 * guards and interceptors from.
 */
export const uiKernelReader: Pick<Kernel, "contributions" | "plugins" | "provenance" | "version"> =
  {
    contributions: (point) => uiKernel.contributions(point),
    provenance: uiKernel.provenance,
    plugins: () => uiKernel.plugins(),
    version: () => uiKernel.version(),
  };

/** A point's contributions now, for a reader outside React (a port the shell wires). */
export function currentContributions<C>(point: PointReference<C>): readonly Contribution<C>[] {
  return uiKernel.contributions(point);
}

/** The service provided under `key` now, or undefined while no plugin provides it. */
export function currentService<S>(key: ServiceKey<S>): S | undefined {
  return uiKernel.service(key);
}

/** A service as provided now, or undefined while none is; re-read whenever the kernel changes. */
export function useService<S>(key: ServiceKey<S>): S | undefined {
  const read = useCallback(() => uiKernel.service(key), [key]);
  return useSyncExternalStore(uiKernel.subscribe, read, read);
}

function sharedViewsFor<C>(
  point: PointReference<C>,
  snapshot: ViewSnapshot | null,
): readonly Contribution<C>[] | null {
  if (snapshot === null || !Object.is(point, ViewPoint)) return null;
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Object.is(point, ViewPoint) proves C is ProvidedView
  return snapshot.views as unknown as readonly Contribution<C>[];
}

/** A point's contributions, re-read whenever the kernel changes. */
export function useContributions<C>(point: PointReference<C>): readonly Contribution<C>[] {
  const snapshot = useContext(ViewSnapshotContext);
  const shared = sharedViewsFor(point, snapshot);
  const read = useMemo(
    () => (shared !== null ? () => shared : pointReader(point)),
    [shared, point],
  );
  return useSyncExternalStore(shared !== null ? NOOP_SUBSCRIBE : uiKernel.subscribe, read, read);
}

/** The view provided under `key` now, for a reader outside React. */
export function currentView<P>(key: ViewKey<P>): View<P> | null {
  return findView(uiKernel, key);
}

/**
 * The frame views provided now, in their pickers' order: what a frame's row
 * walk lays its rows out by and the view commands offer (`familyViews`).
 */
export function providedFrameViews(): readonly FamilyView<FrameViewKey>[] {
  return familyViews(currentContributions(ViewPoint), isFrameViewKey);
}

// GAP [[01M79H9PY7XVHHVGAN1WA3VYAF]]: belongs beside BackdropPoint in @kb/appearance-kit; its `canvas`
// key reads as a family name there, and that debt may not move to a new file.
/**
 * What a backdrop may spend drawing one frame (DESIGN-UI.md → Page-head
 * backdrops → The surface): milliseconds of the GPU's time for a GPU scene,
 * of the main thread's for a canvas one. A host that meters its frames
 * holds the backdrop to it, stepping its quality down while it runs over.
 */
export interface BackdropBudget {
  readonly frameMs: number;
}

/**
 * The page head's frame budget, by what draws a backdrop: a third of a 60 Hz
 * frame of the GPU's time for a GPU scene, 2 ms of the main thread for a
 * canvas scene, and 1 ms for one the page's own layout and CSS draw, which
 * no host meters (GAP [[01M6RT9R6AXGVYZWCSTG26EET8]]). A contribution names the one that
 * applies; one that needs less may declare less, never more.
 */
export const BACKDROP_BUDGETS = {
  gpu: { frameMs: 6 },
  canvas: { frameMs: 2 },
  dom: { frameMs: 1 },
} as const satisfies Record<string, BackdropBudget>;
