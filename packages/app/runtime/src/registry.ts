import { BUNDLED_TEXT_FORMATS } from "@kb/bundled";
import { callerActions, callerGuards, hostedRegistryEntries } from "./plugins.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { reconcileSessionSchema } from "./session-schema.ts";
import { validateInstallLocks } from "./installed-extensions.ts";
import { extensionStorageLayer } from "@kb/workspace-fs";
import { Effect } from "effect";
import type { FileSystem } from "effect/FileSystem";
import {
  bundledPlugin,
  NotificationPush,
  CapturePlannerService,
  NotificationPoint,
  topLevelPlan,
  ActionPoint,
  ContextReferencePoint,
  CurrentContextReferences,
  CurrentInterception,
  CurrentReactions,
  type Reactions,
  contextReferencesOf,
  contextRefusal,
  FamilyKernels,
  TemplatePoint,
  ViewKeyPoint,
  declarationPlugin,
  guardAction,
  actionToManifestEntry,
  extensionPagePath,
  extensionRow,
  familyOn,
  type NodeLookup,
  type ActionContribution,
  type ActionDefinition,
  type ActionHandlerEnv,
  type ActionInvocation,
  type ActionMode,
  type ActionReceipt,
  type ContextReferences,
  type ExtensionFailure,
  type CatalogRow,
  type FamilyKernel,
  type Interception,
  type KbContext,
  type LoadedExtension,
  type ManifestEntry,
  type TemplateFn,
  type ViewDef,
  familyTags,
} from "@kb/contracts";
import { roleSelections, type ActionSchemaError, type DomainError } from "@kb/model";
import {
  coreActionsFor,
  removeApproval,
  deleteApproval,
  reminders,
  coreExtension,
  installAsyncFrameCarrier,
  interceptionFrom,
  reactionsFrom,
  invokeReceiptWith,
  invokeWith,
  type RegisteredAction,
} from "@kb/operations";

const asyncFrame = new AsyncLocalStorage<unknown>();
installAsyncFrameCarrier({
  run: (value, fn) => asyncFrame.run(value, fn),
  get: () => asyncFrame.getStore(),
});
import { viewCatalogOf, type ViewCatalogOf } from "@kb/views";
import {
  definePlugin,
  makeKernel,
  roleSession,
  rootPluginName,
  type RoleSession,
  type Contribution,
  type Kernel,
  type Plugin,
} from "@kb/plugin";
import { GOVERNANCE_FAMILY, governanceMode } from "./deployment.ts";
import { resetRootFamilies, rootFamilies, vouchedFamilies, type RootFamilies } from "./families.ts";
import { writeErr } from "./output.ts";

/** Services Effect-native handlers may require; provided at the invoke tip. */
export type { ActionHandlerEnv } from "@kb/contracts";

/** A render template as registered: namespaced id plus its compat aliases. */
export interface RegisteredTemplate {
  /** Namespaced `ext.<name>.<id>`. */
  id: string;
  template: TemplateFn;
  /** "ext:<name>" */
  source: string;
  aliases: readonly string[];
}

interface RegistryExtension {
  name: string;
  /** "bundled" or the source module path. */
  source: string;
  /** Registered actions; defs carry the namespaced `ext.<name>.<id>`. */
  actions: readonly RegisteredAction[];
  /** Registered templates; ids carry the namespaced `ext.<name>.<id>`. */
  templates: readonly RegisteredTemplate[];
}

export interface Registry extends ActionTable {
  /** The kernel every action and template was loaded into. */
  kernel: Kernel;
  /** The action contributions its table was made from, each keeping every rule an action keeps. */
  contributions: readonly Contribution<ActionContribution>[];
  /** The guards and interceptors its plugins contribute, which every call through it goes through. */
  interception: Interception;
  /** Local after-commit listeners and their last failed attempt. */
  reactions: Reactions;
  /** The context references its plugins contribute, which fill a call made in a tab session. */
  references: ContextReferences;
  /** When its kernel is released: once it is replaced, and the calls that hold it have settled. */
  lifetime: RegistryLifetime;
  /** Render templates by namespaced id and by alias; fed to the TemplateRegistry service. */
  templates: ReadonlyMap<string, TemplateFn>;
  extensions: readonly RegistryExtension[];
  failures: readonly ExtensionFailure[];
  /** The views the loaded plugins contributed to `ViewKeyPoint`: what the `ViewCatalog` service holds. */
  views: ViewCatalogOf<ViewDef<unknown>>;
  /**
   * Every bundled family, loaded or not, then each repository extension that
   * loaded: what `kb.manifest` reports of this registry (`ExtensionCatalog`).
   */
  families: readonly CatalogRow[];
}

/**
 * A registry's lifetime. A call that runs plugin code holds the registry it
 * runs on (`withSessionRegistry`); the registry that replaces it for its
 * root retires it, and its kernel is shut down, every plugin's scope
 * closed, once it is retired and no call holds it. Releasing is done once.
 */
interface RegistryLifetime {
  /** Hold the registry for a call; false once it is released, when the call takes its root's current one. */
  readonly acquire: () => boolean;
  /** A call that held the registry has settled. */
  readonly settle: Effect.Effect<void>;
  /** The registry is replaced for its root: released once no call holds it. */
  readonly retire: Effect.Effect<void>;
}

function registryLifetime(kernel: Kernel): RegistryLifetime {
  let holds = 0;
  let retired = false;
  let released = false;
  const releaseIfIdle = Effect.suspend(() => {
    if (!retired || holds > 0 || released) return Effect.void;
    released = true;
    return kernel.shutdown;
  });
  return {
    acquire: () => {
      if (released) return false;
      holds += 1;
      return true;
    },
    settle: Effect.suspend(() => {
      holds -= 1;
      return releaseIfIdle;
    }),
    retire: Effect.suspend(() => {
      retired = true;
      return releaseIfIdle;
    }),
  };
}

/**
 * Core's server entry, bound as its bundled declaration grants (DESIGN.md →
 * Provider roles): its actions, contributed like anyone else's but in the
 * root namespace, its guard of what decides what Trash keeps, its
 * declaration's views, loaded as a child, and the default of the role it owns
 * here: `ui.capture-target` answers the top level.
 */
const corePlugin = bundledPlugin(
  coreExtension,
  definePlugin({
    name: coreExtension.name,
    tags: familyTags(coreExtension),
    namespace: "",
    apply: (ctx) =>
      Effect.all(
        [
          ctx.contribute(NotificationPoint, { id: "reminders", value: reminders }),
          ctx.provide(NotificationPush.service, (root) =>
            Effect.promise(loadNtfy).pipe(Effect.flatMap(({ ntfyProvider }) => ntfyProvider(root))),
          ),
          ctx.provide(CapturePlannerService, topLevelPlan),
          Effect.forEach(
            [...coreActionsFor(BUNDLED_TEXT_FORMATS), ...callerActions],
            (action) =>
              ctx.contribute(ActionPoint, {
                id: action.def.id,
                aliases: action.aliases,
                value: { ...action.def, effect: action.effect, handler: action.handler },
              }),
            { discard: true },
          ),
          Effect.forEach(
            [...callerGuards, removeApproval, deleteApproval],
            (guard) =>
              guardAction(ctx, guard.match, { before: guard.before }, `${guard.match}-approval`),
            { discard: true },
          ),
          ctx.plugin(declarationPlugin(coreExtension)),
        ],
        { discard: true },
      ),
  }),
);

/** The context references a kernel's plugins contribute, core's first. */
function referencesOf(kernel: Pick<Kernel, "contributions">): ContextReferences {
  return contextReferencesOf(() => kernel.contributions(ContextReferencePoint));
}

function sourceOf(contribution: Contribution<unknown>): string {
  const owner = rootPluginName(contribution.owner);
  return owner === corePlugin.name ? "core" : `ext:${owner}`;
}

function registeredAction(
  contribution: Contribution<ActionContribution>,
  bundled: boolean,
): RegisteredAction {
  const { value } = contribution;
  const source = sourceOf(contribution);
  if (source === "core") {
    const caller = callerActions.find((action) => action.def.id === contribution.id);
    if (caller) return caller;
  }
  return {
    ...(bundled ? { bundled: rootPluginName(contribution.owner) } : {}),
    def: {
      id: contribution.id,
      title: value.title,
      description: value.description,
      mode: value.mode,
      ...(value.callers === undefined ? {} : { callers: value.callers }),
      ...(value.callerOutput === undefined ? {} : { callerOutput: value.callerOutput }),
      ...(value.requestEnvelope === undefined ? {} : { requestEnvelope: value.requestEnvelope }),
      ...(value.batchOf === undefined ? {} : { batchOf: value.batchOf }),
      ...(value.targets === undefined ? {} : { targets: value.targets }),
      ...(value.context === undefined ? {} : { context: value.context }),
      inputSchema: value.inputSchema,
      outputSchema: value.outputSchema,
    },
    effect: value.effect,
    handler: value.handler,
    source,
    aliases: contribution.aliases,
  };
}

function registeredTemplate(contribution: Contribution<TemplateFn>): RegisteredTemplate {
  return {
    id: contribution.id,
    template: contribution.value,
    source: sourceOf(contribution),
    aliases: contribution.aliases,
  };
}

/** What a call reaches by id: each action under its id and its aliases, and their listing. */
interface ActionTable {
  readonly actions: readonly RegisteredAction[];
  readonly byId: ReadonlyMap<string, RegisteredAction>;
  /** Every action and alias as listed, with its JSON Schemas: built on the first call, then kept. */
  readonly manifestEntries: () => readonly (ManifestEntry & { readonly source: string })[];
}

/** The table `actions` make, their context references read from `references`. */
function actionTable(
  actions: readonly RegisteredAction[],
  references: ContextReferences,
): ActionTable {
  const byId = new Map<string, RegisteredAction>();
  for (const action of actions) {
    byId.set(action.def.id, action);
    for (const alias of action.aliases) byId.set(alias, action);
  }
  const modeOf = (id: string) => byId.get(id)?.def.mode;
  // Converting every schema to JSON Schema is paid by a call that lists, not by every open.
  let listing: readonly (ManifestEntry & { readonly source: string })[] | undefined;
  const manifestEntries = () =>
    (listing ??= actions.flatMap((action) => [
      { ...actionToManifestEntry(action.def, modeOf, references), source: action.source },
      ...action.aliases.map((alias) => ({
        ...actionToManifestEntry(action.def, modeOf, references),
        id: alias,
        aliasOf: action.def.id,
        source: action.source,
      })),
    ]));
  return { actions, byId, manifestEntries };
}

/**
 * The rules every registered action keeps, as the error the first one that
 * breaks them is refused with:
 *
 * - **A batch's parts.** Each is a registered action that is not itself a
 *   batch. A batch is decided as itself and as each part by the part's own
 *   mode, one level deep, so a part must be there to read and must not need
 *   deciding as parts of its own.
 * - **What a session fills.** Each key its `context` names is one its input
 *   requires, read from a reference a loaded plugin contributes
 *   (`contextRefusal`).
 */
function brokenAction(
  contributions: readonly Contribution<ActionContribution>[],
  references: ContextReferences,
): { readonly contribution: Contribution<ActionContribution>; readonly error: string } | null {
  const batches = new Set(
    contributions.flatMap((c) => (c.value.batchOf === undefined ? [] : [c.id, ...c.aliases])),
  );
  const registered = new Set(contributions.flatMap((c) => [c.id, ...c.aliases]));
  for (const contribution of contributions) {
    if ("runsAs" in contribution.value)
      return { contribution, error: "Only bundled actions can run as their caller." };
    const bad = (contribution.value.batchOf ?? []).filter(
      (part) => !registered.has(part) || batches.has(part),
    );
    if (bad.length > 0) {
      const why = bad
        .map(
          (part) => `${part} ${registered.has(part) ? "is itself a batch" : "is not registered"}`,
        )
        .join("; ");
      return {
        contribution,
        error: `action ${contribution.id} is a batch of an action that cannot be one of its parts: ${why}`,
      };
    }
    const refused = contextRefusal({ ...contribution.value, id: contribution.id }, references);
    if (refused !== null) return { contribution, error: refused };
  }
  return null;
}

/** A hosted action left out of what a call reaches: the reason, said once per registry. */
function leftOut(contribution: Contribution<ActionContribution>, error: string): void {
  writeErr(`kb: hosted action ${contribution.id}: ${error} (left out)`);
}

/**
 * The hosted contributions every rule an action keeps admits beside the
 * registry's: an id or alias the registry holds is the registry's, and one
 * that breaks a batch's or a context's rule (`brokenAction`) is left out,
 * as a registry family's is unloaded. Each one left out is said.
 */
function admitted(
  registry: Registry,
  hosted: readonly Contribution<ActionContribution>[],
): readonly Contribution<ActionContribution>[] {
  let admit = hosted.filter((contribution) => {
    const held = [contribution.id, ...contribution.aliases].find((id) => registry.byId.has(id));
    if (held !== undefined) leftOut(contribution, `${held} is the registry's`);
    return held === undefined;
  });
  for (;;) {
    const broken = brokenAction([...registry.contributions, ...admit], registry.references);
    // The registry's own already keep every rule, so what breaks one is hosted.
    if (broken === null || !admit.includes(broken.contribution)) return admit;
    leftOut(broken.contribution, broken.error);
    const out = broken.contribution;
    admit = admit.filter((contribution) => contribution !== out);
  }
}

/** The table each registry reaches with the hosted actions it was last read with. */
const reached = new WeakMap<
  Registry,
  { readonly hosted: readonly ActionContribution[]; readonly table: ActionTable }
>();

/**
 * The actions a call on this host reaches: the registry's, then those of
 * each kernel the host composes families in beside it (`kernels`, the
 * host's `FamilyKernels`: the `kb ui` server's hosted agent), listed and
 * invoked like any other (DESIGN.md → Plugin channels → hosted actions).
 * A host that composes nothing reaches the registry's alone. The table is
 * made again only when what the host kernels contribute changes.
 */
export function reachableActions(
  registry: Registry,
  kernels: readonly FamilyKernel[],
): ActionTable {
  const hosted = kernels.flatMap(({ source, kernel }) =>
    source === "host" ? kernel.contributions(ActionPoint) : [],
  );
  if (hosted.length === 0) return registry;
  const values = hosted.map(({ value }) => value);
  const known = reached.get(registry);
  if (
    known !== undefined &&
    known.hosted.length === values.length &&
    known.hosted.every((value, at) => value === values[at])
  ) {
    return known.table;
  }
  const table = actionTable(
    [...registry.actions, ...admitted(registry, hosted).map((c) => registeredAction(c, false))],
    registry.references,
  );
  reached.set(registry, { hosted: values, table });
  return table;
}

/**
 * A plugin whose action breaks a rule every action keeps (`brokenAction`)
 * is a plugin that cannot load: it is unloaded as a unit and reported in
 * `failures`, the list a failed load reaches (`kb ext list`, and stderr).
 * Unloading it can take away another batch's part, or a reference another
 * action fills from, so the check runs until every action left holds. Core
 * breaking one is a programming error, and dies.
 */
export const unloadBrokenActions = Effect.fnUntraced(function* (
  kernel: Kernel,
  loaded: {
    readonly core: string;
    readonly sources: Map<string, string>;
    readonly failures: ExtensionFailure[];
  },
): Effect.fn.Return<void> {
  for (;;) {
    const first = brokenAction(kernel.contributions(ActionPoint), referencesOf(kernel));
    if (first === null) return undefined;
    const { error } = first;
    const owner = rootPluginName(first.contribution.owner);
    if (owner === loaded.core) return yield* Effect.die(new Error(`core: ${error}`));
    const inside = (name: string) => name === owner || name.startsWith(`${owner}/`);
    const nested = kernel.plugins().filter((p) => p.name !== owner && inside(p.name));
    yield* kernel.unload(owner).pipe(Effect.orDie);
    // The fixpoint ends only because each pass takes a plugin away for good.
    const left =
      kernel.plugins().some((p) => inside(p.name)) || kernel.contributionsOf(owner).length > 0;
    if (left) return yield* Effect.die(new Error(`plugin ${owner} is still loaded after unload`));
    const file = loaded.sources.get(owner) ?? owner;
    loaded.failures.push({ file, error });
    for (const child of nested) {
      loaded.failures.push({ file, error: `${child.name} unloaded with ${owner}: ${error}` });
    }
    loaded.sources.delete(owner);
  }
});

/**
 * The registry is a reading of the kernel: load core and each of the root's
 * families (`rootFamilies`) the store has on (`on`), then derive every table
 * from the points they contributed to. A plugin that cannot load (a clash,
 * a throwing module) is reported, as is a module discovery refused
 * (`refused`), and leaves nothing behind.
 */
const buildRegistry = Effect.fnUntraced(function* (
  families: readonly LoadedExtension[],
  on: readonly LoadedExtension[],
  refused: readonly ExtensionFailure[],
  {
    required,
    session = roleSession(),
    hosted,
  }: {
    readonly required: readonly string[];
    readonly session?: RoleSession;
    readonly hosted?: FamilyKernel["kernel"] | undefined;
  },
): Effect.fn.Return<Registry> {
  const kernel = makeKernel({
    host: "registry",
    roleSession: session,
    ...(hosted === undefined
      ? {}
      : {
          importedContribution: (point, id) =>
            point.name === ActionPoint.name ? hosted.lookup(point, id) : undefined,
        }),
  });
  const failures: ExtensionFailure[] = [...refused];
  const sources = new Map<string, string>();

  const load = (plugin: Plugin, source: string): Effect.Effect<void> =>
    kernel.load(plugin).pipe(
      Effect.map(() => {
        sources.set(plugin.name, source);
      }),
      Effect.catchTag("Kb/PluginError", (error) =>
        Effect.sync(() => {
          failures.push({ file: source, error: error.message });
        }),
      ),
    );

  yield* load(corePlugin, "core");
  for (const { entry, source } of on) yield* load(entry, source);

  yield* unloadBrokenActions(kernel, { core: corePlugin.name, sources, failures });

  const references = referencesOf(kernel);
  const contributions = kernel.contributions(ActionPoint);
  const actions = contributions.map((c) =>
    registeredAction(c, sources.get(rootPluginName(c.owner)) === "bundled"),
  );
  const { byId, manifestEntries } = actionTable(actions, references);
  const templateEntries = kernel.contributions(TemplatePoint).map(registeredTemplate);
  const templates = new Map<string, TemplateFn>();
  for (const template of templateEntries) {
    templates.set(template.id, template.template);
    for (const alias of template.aliases) templates.set(alias, template.template);
  }

  const extensions: RegistryExtension[] = [...sources]
    .filter(([name]) => name !== corePlugin.name)
    .map(([name, source]) => ({
      name,
      source,
      actions: actions.filter((action) => action.source === `ext:${name}`),
      templates: templateEntries.filter((template) => template.source === `ext:${name}`),
    }));

  const views = viewCatalogOf(kernel.contributions(ViewKeyPoint).map(({ value }) => value));

  const selected = new Set(on);
  const rows = families.map((family) => {
    const { declaration, source, origin, digest, page } = family;
    return extensionRow(declaration, { source, origin }, sources.get(declaration.name) === source, {
      page: page === undefined || digest === undefined ? undefined : extensionPagePath(digest),
      digest,
      selection: { on: selected.has(family), requirements: kernel.requirementsFor(family.entry) },
    });
  });

  return {
    kernel,
    contributions,
    interception: interceptionFrom(kernel, { required }),
    reactions: reactionsFrom(kernel),
    references,
    lifetime: registryLifetime(kernel),
    actions,
    byId,
    templates,
    extensions,
    failures,
    manifestEntries,
    views,
    families: rows,
  };
});

/** Each root's current registry, by the key it was composed for. */
type RegistryCache = Map<
  string,
  { readonly key: string; readonly registry: Effect.Effect<Registry, never, FileSystem> }
>;
const standalone: RegistryCache = new Map();
let hostedRegistries = new WeakMap<FamilyKernel["kernel"], RegistryCache>();

function registriesFor(hosted: FamilyKernel["kernel"] | undefined): RegistryCache {
  if (hosted === undefined) return standalone;
  const current = hostedRegistries.get(hosted) ?? new Map();
  hostedRegistries.set(hosted, current);
  return current;
}

const NO_ROOT_KEY = "no-root";
const roleSessions = new Map<string, RoleSession>();
function sessionFor(root: string): RoleSession {
  let session = roleSessions.get(root);
  if (session === undefined) {
    session = roleSession();
    roleSessions.set(root, session);
  }
  return session;
}

const withRoleChoices = Effect.fnUntraced(function* (registry: Registry, nodeOf: NodeLookup) {
  yield* registry.kernel.configureRoles(roleSelections(registry.kernel.roles(), nodeOf));
  return registry;
});

/**
 * Registry for a kb root: core actions + each of its families
 * (`rootFamilies`: the bundled ones, then `.kb/extensions/*.ts`) its store
 * has on. An optional family is on while the store `nodeOf` reads says so,
 * or by its declared default where it says nothing (`familyOn`); a caller
 * with no store passes `NO_SWITCHES`. Every caller says which, since a
 * registry composed without a live session's switches would replace the one
 * that session runs on. A host keeps a
 * root's registry while the families on, their closure digests and its
 * hosted registrations are the same. Switching or changing trust
 * composes a new one, and the one it replaces is retired, so the plugins of
 * a family switched off or untrusted are unloaded, their scopes closed,
 * once the calls running on it have settled. `null` root = core + bundled
 * only.
 * GAP [[01M39F3N7TS10VJ881RNC0Z4X3]] A changed family still replaces unrelated plugin scopes.
 */
export const registryFor = Effect.fn("kb.registryFor")(function* (
  root: string | null,
  nodeOf: NodeLookup,
): Effect.fn.Return<Registry, never, FileSystem> {
  return yield* registryOf(root, yield* rootFamilies(root), nodeOf);
});

/** Compile a registry from a root's already-read family snapshot. */
const registryOf = Effect.fn("kb.registryOf")(function* (
  root: string | null,
  snapshot: RootFamilies,
  nodeOf: NodeLookup,
  hosted?: FamilyKernel["kernel"],
): Effect.fn.Return<Registry, never, FileSystem> {
  const { families, failures, inventory } = snapshot;
  const unread: string[] = [];
  const on = [...families, ...hostedRegistryEntries].filter(({ declaration }) =>
    familyOn(declaration, nodeOf, (warning) => unread.push(`${declaration.name}: ${warning}`)),
  );
  const rootKey = root ?? NO_ROOT_KEY;
  const current = registriesFor(hosted);
  const key = JSON.stringify([
    on.map(({ declaration, digest }) => `${declaration.name}@${digest ?? "bundled"}`),
    inventory,
    failures,
    hosted?.version(),
  ]);
  const held = current.get(rootKey);
  if (held?.key === key) return yield* withRoleChoices(yield* held.registry, nodeOf);
  // `Effect.cached` is what makes the entry a build-once value rather than a
  // recipe: concurrent callers share the one in-flight build.
  // The deployment, not the store, decides whether governance is composed (`deploys`).
  const built = yield* Effect.cached(
    buildRegistry(families, on, failures, {
      required: requiredFamilies(),
      session: sessionFor(rootKey),
      hosted,
    }).pipe(
      Effect.map((registry) => ({
        ...registry,
        families: [
          ...registry.families.map((row) => {
            const candidate = inventory.find(
              (entry) => entry.name === row.name && entry.shadowed === undefined,
            );
            return candidate === undefined
              ? row
              : {
                  ...row,
                  ...candidate,
                  label: row.label,
                  enabled: row.enabled,
                  page: row.page,
                  ...(row.digest !== undefined && row.digest !== candidate.digest
                    ? { running: { digest: row.digest, source: row.source } }
                    : {}),
                };
          }),
          ...inventory.filter(
            (candidate) =>
              candidate.shadowed !== undefined ||
              !registry.families.some((row) => row.name === candidate.name),
          ),
        ],
      })),
      Effect.tap((registry) =>
        Effect.sync(() => {
          for (const failure of registry.failures) {
            writeErr(`kb: extension ${failure.file}: ${failure.error} (skipped)`);
          }
        }),
      ),
    ),
  );
  // Another caller may have composed this key while the build was set up.
  const replaced = current.get(rootKey);
  if (replaced?.key === key) return yield* withRoleChoices(yield* replaced.registry, nodeOf);
  for (const warning of unread) writeErr(`kb: extension switch ${warning} (read as its default)`);
  current.set(rootKey, { key, registry: built });
  if (replaced !== undefined) yield* (yield* replaced.registry).lifetime.retire;
  return yield* withRoleChoices(yield* built, nodeOf);
});

/**
 * Admission: every failure `root`'s families meet when each of its
 * repository extensions is vouched for and every family is on, composed
 * as `registryFor` composes them (`vouchedFamilies`, then the kernel load
 * with its clash and handler checks), so an extension a gate admits is one
 * the runtime loads. Empty when all of them load; it prints nothing, the
 * caller reports. The registry it builds is retired before it answers, so
 * nothing it loaded stays.
 */
// GAP [[01M5ZC6V2ZAVDG9972PADX58S0]] Admission bundles a page half but imports and
// decodes only the server half; a page half that bundles yet fails in the page
// still passes the gate (DESIGN.md → Core boundary & extensions).
export const admitExtensions = Effect.fn("kb.admitExtensions")(function* (
  root: string,
): Effect.fn.Return<readonly ExtensionFailure[], never, FileSystem> {
  return yield* Effect.acquireUseRelease(
    refuseExit,
    () =>
      Effect.gen(function* () {
        const { families, failures } = yield* vouchedFamilies(root);
        const registry = yield* buildRegistry(families, families, failures, {
          required: requiredFamilies(),
        });
        yield* registry.lifetime.retire;
        const locks = yield* validateInstallLocks(root).pipe(Effect.provide(extensionStorageLayer));
        return [...registry.failures, ...locks];
      }),
    (held) =>
      Effect.sync(() => {
        process.exit = held.exit;
        process.reallyExit = held.reallyExit;
      }),
  );
});

/**
 * While admission runs code nobody trusted, `process.exit` and
 * `process.reallyExit` (`PROCESS_EXITS`) throw instead of ending the
 * process, so a module that calls either at import fails its own load
 * rather than ending the gate with the exit code it chose. Answers the
 * calls it replaced.
 */
const refuseExit = Effect.sync(() => {
  const held = { exit: process.exit.bind(process), reallyExit: process.reallyExit.bind(process) };
  for (const name of PROCESS_EXITS) {
    process[name] = (code?: number | string | null) => {
      throw new Error(`called process.${name}(${String(code ?? "")}) while it was admitted`);
    };
  }
  return held;
});

/**
 * The calls that end the process at once, each refused while admission
 * runs (`refuseExit`): `exit`, and Bun's `reallyExit`, which `exit` itself
 * ends in and which a module can call past it.
 */
const PROCESS_EXITS = ["exit", "reallyExit"] as const;

/** The families a registry refuses to run without: governance, where the deployment requires it (`deploys`). */
function requiredFamilies(): readonly string[] {
  return governanceMode() === "required" ? [GOVERNANCE_FAMILY] : [];
}

/** The registry a session runs in: its root's, as its own store switches the families. */
export function sessionRegistry(
  ctx: KbContext,
  hosted?: FamilyKernel["kernel"],
): Effect.Effect<Registry, never, FileSystem> {
  return reconcileSessionSchema(ctx).pipe(
    Effect.orDie,
    Effect.flatMap((families) =>
      registryOf(ctx.root, families, (id) => ctx.index.getNode(id), hosted),
    ),
  );
}

/**
 * Run `use` on the selected registry, holding it until `use` settles, so a
 * registry replaced meanwhile is released only after: what a call that runs
 * plugin code goes through. One already released is never used; the call
 * takes its root's current registry instead.
 */
export const withSessionRegistry = <A, E, R, RegistryEnv>(
  select: Effect.Effect<Registry, never, RegistryEnv>,
  use: (registry: Registry) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R | RegistryEnv> =>
  Effect.gen(function* () {
    const registry = yield* select;
    if (!registry.lifetime.acquire()) return yield* withSessionRegistry(select, use);
    return yield* use(registry).pipe(
      Effect.provideService(CurrentInterception, registry.interception),
      Effect.provideService(CurrentReactions, registry.reactions),
      Effect.provideService(CurrentContextReferences, registry.references),
      Effect.ensuring(registry.lifetime.settle),
    );
  });

/** Test hook: forget cached registries so fresh roots re-discover extensions. */
export function resetRegistryCache(): void {
  standalone.clear();
  hostedRegistries = new WeakMap();
  resetRootFamilies();
}

/**
 * The actions a call reaches through `registry` on this host: its own, and
 * the hosted ones of the host's `FamilyKernels` (`reachableActions`).
 */
const reachedBy = Effect.fnUntraced(function* (registry: Registry) {
  return reachableActions(registry, yield* FamilyKernels).byId;
});

/** The registry selected for calls on the current host. */
const invocationRegistry = Effect.fnUntraced(function* (ctx: KbContext) {
  const hosted = (yield* FamilyKernels).find(({ source }) => source === "host")?.kernel;
  return yield* sessionRegistry(ctx, hosted);
});

/**
 * Invoke over the discovered registry. The invoke core lives in
 * `@kb/operations` (`invokeWith`); this binds it to the session's registry
 * and what its host composes beside it.
 */
export const invokeEffect = Effect.fn("kb.invoke")(function* (
  ctx: KbContext,
  invocation: ActionInvocation,
): Effect.fn.Return<ActionReceipt, ActionSchemaError | DomainError, ActionHandlerEnv> {
  return yield* withSessionRegistry(invocationRegistry(ctx), (registry) =>
    Effect.flatMap(reachedBy(registry), (byId) => invokeWith(byId, ctx, invocation)),
  );
});

/** Look up a reachable action's definition by id (core, bundled, repo, or hosted), without building JSON Schemas. */
export const actionDefinitionEffect = Effect.fn("kb.actionDefinition")(function* (
  ctx: KbContext,
  id: string,
): Effect.fn.Return<ActionDefinition | undefined, never, FileSystem | FamilyKernels> {
  return yield* withSessionRegistry(invocationRegistry(ctx), (registry) =>
    Effect.map(reachedBy(registry), (byId) => byId.get(id)?.def),
  );
});

export const invokeReceiptEffect = Effect.fn("kb.invokeReceipt")(function* (
  ctx: KbContext,
  invocation: ActionInvocation,
  scope?: ActionMode["kind"],
): Effect.fn.Return<ActionReceipt, never, ActionHandlerEnv> {
  return yield* withSessionRegistry(invocationRegistry(ctx), (registry) =>
    Effect.flatMap(reachedBy(registry), (byId) => invokeReceiptWith(byId, ctx, invocation, scope)),
  );
});

export { receiptFromError, isEffectNativeAction } from "@kb/operations";

export const loadNtfy = () => import("./ntfy.ts");
