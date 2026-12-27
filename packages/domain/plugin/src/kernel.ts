import { roleSession as newRoleSession, type RoleSession } from "./role-session.ts";
import { checkHost, checkPointSpec } from "./specs.ts";
import { contributeErased, contributionsAt, matchesPoint, pointValue } from "./points.ts";
import { type Cause, Effect, Exit, Predicate, Scope } from "effect";
import type { PluginError } from "./errors.ts";
import {
  authorityOf,
  bindContextAuthority,
  pointUseAllowed,
  type PluginAuthority,
} from "./authority.ts";
import {
  elected,
  registration,
  canOccupy,
  roleCell,
  readRole,
  roleStates,
  configureRoles,
  faultRole,
  replacementApproved,
  type RoleState,
  type RoleCandidate,
  type RoleProvider,
} from "./roles.ts";
import {
  asOneMove,
  changed,
  visible,
  refusal,
  failureOf,
  pointSlot,
  scopeOf,
  assertActive,
  pluginFailure,
  alive,
  claim,
  type State,
  type Entry,
  type Activation,
  type ServiceSlot,
} from "./state.ts";
import {
  registrationCell,
  cellEntries,
  addCandidate,
  removeCandidate,
  type Registration,
} from "./cells.ts";
import {
  asKeyType,
  localPointName,
  namespaced,
  rootPluginName,
  roleKeyAt,
  asPointKey,
  isPointKey,
  pointKey,
  type RoleKey,
  type AnyServiceKey,
  type InjectKey,
  type PointKey,
  type PointReference,
  type PointName,
  type PointSpec,
  type KernelHost,
  type ServiceKey,
} from "./keys.ts";

/** What a plugin hands a point: a local id, optional absolute aliases, the value. */
export interface ContributionEntry<C> {
  readonly id: string;
  /** Extra ids this contribution also answers to, taken as written (compat shims). */
  readonly aliases?: readonly string[];
  /** Full role name of the keyed cell this entry asks to replace. Not approval. */
  readonly replaces?: string;
  readonly value: C;
}

/** A contribution as a point holds it: namespaced id, and who contributed it. */
export interface Contribution<C> {
  /** `<namespace>.<id>`, or the bare id for a plugin in the root namespace. */
  readonly id: string;
  readonly aliases: readonly string[];
  /** Name of the plugin that contributed it. */
  readonly owner: string;
  readonly value: C;
}

/**
 * A contribution as one plugin's list of what it made reads it: the point it
 * was made to, by name, and the contribution with its value left out, since
 * one list spans every point and so every value type.
 */
interface PointContribution extends Omit<Contribution<unknown>, "value"> {
  readonly point: string;
}

/**
 * A plugin's handle on the kernel. Everything registered through it —
 * services, contributions, children — belongs to the plugin's scope, so it
 * is undone when the plugin unloads or goes back to pending.
 */
export interface PluginContext {
  readonly name: string;
  /** Prefix of this plugin's contribution ids; `""` is the root namespace. */
  readonly namespace: string;
  /** The host this plugin is applied in (DESIGN.md → Point specifications). */
  readonly host: KernelHost;
  declare<C>(name: string | PointName<C>, spec: PointSpec): Effect.Effect<PointKey<C>, PluginError>;
  point<C>(name: string | PointName<C>): Effect.Effect<PointKey<C>, PluginError>;
  contributions<C>(point: PointKey<C>): readonly Contribution<C>[];
  /** A service or contribution this plugin declared in `inject`. */
  get<S>(key: InjectKey<S>): Effect.Effect<S, PluginError>;
  provide<S>(key: ServiceKey<S>, impl: S): Effect.Effect<void, PluginError>;
  contribute<C>(
    point: PointKey<C>,
    entry: ContributionEntry<C>,
  ): Effect.Effect<Contribution<C>, PluginError>;
  /** Load a child plugin; it unloads with this one and shares its namespace by default. */
  plugin(child: Plugin): Effect.Effect<PluginHandle, PluginError>;
}

/**
 * A plugin is a value. One that takes configuration is a function returning
 * a plugin, so composing plugins is composing values — no config channel.
 */
export interface Plugin {
  readonly name: string;
  /** Contribution id prefix. Defaults to the name (a child: its parent's namespace). */
  readonly namespace?: string;
  /** Requirements that must be available before `apply` runs. */
  readonly inject?: readonly InjectKey<unknown>[];
  readonly uses?: readonly string[];
  /**
   * Labels for organising plugins (DESIGN.md → Plugin organisation). The
   * kernel reports them and never reads them. Default: none (a child: its
   * parent's).
   */
  readonly tags?: readonly string[];
  /** Runs with the plugin's scope as `Scope`: `acquireRelease` in here is released on unload. */
  readonly apply: (this: void, ctx: PluginContext) => Effect.Effect<void, PluginError, Scope.Scope>;
}

export function definePlugin(plugin: Plugin): Plugin {
  return plugin;
}

/**
 * Whether `value`, code from elsewhere (a repository extension's module),
 * is a plugin as far as a runtime check can see: a name and an `apply`.
 * What `apply` does is the kernel's to find out when it loads it.
 */
export function isPlugin(value: unknown): value is Plugin {
  return (
    typeof value === "object" &&
    value !== null &&
    "name" in value &&
    typeof value.name === "string" &&
    "apply" in value &&
    typeof value.apply === "function"
  );
}

/**
 * `pending`: loaded, waiting for a service or declared point. `active`: applied.
 * `failed`: `apply` failed and everything it registered was undone.
 */
export type PluginStatus = "pending" | "active" | "failed";

/** Effective code origin supplied by the host, independent of contribution namespaces. */
interface PluginProvenance extends Pick<PluginAuthority, "source" | "digest"> {
  readonly root: string;
}

interface PluginState {
  readonly name: string;
  readonly namespace: string;
  readonly tags: readonly string[];
  readonly status: PluginStatus;
  /** The plugin that loaded this one as a child, if any. */
  readonly parent: string | null;
  /** Requirements nobody supplies right now. */
  readonly missing: readonly string[];
  readonly requirements: readonly RequirementState[];
  /** The services it provides right now, in the order it provided them. */
  readonly provides: readonly string[];
  /** Whether its apply has run to its end and it is active: what it contributed is visible. */
  readonly applied: boolean;
  readonly error: PluginError | null;
}

/**
 * One edge of the dependency graph the kernel derives (DESIGN.md → Plugin
 * organisation): a requirement names its kind and provider (or declarer).
 * Contributions depend on a point's declarer, not on its readers.
 */
export interface RequirementState {
  readonly kind: "service" | "point" | "contribution";
  readonly name: string;
  readonly from: string | null;
  readonly family?: string;
}

interface Dependency {
  readonly from: string;
  readonly to: string;
  readonly kind: RequirementState["kind"];
  readonly name: string;
}

export interface PluginHandle {
  readonly name: string;
  /** Unload the plugin; unloading one that is already gone does nothing. */
  readonly unload: Effect.Effect<void>;
}

/** One plugin a {@link Kernel.sync} could not move, and why. */
interface SyncFailure {
  readonly name: string;
  readonly verb: "load" | "unload";
  readonly cause: Cause.Cause<unknown>;
}

/**
 * Members are closures over the kernel's state, not methods: any of them can
 * be passed on unbound (`useSyncExternalStore(kernel.subscribe, kernel.version)`).
 * Each member that changes the kernel is one move: subscribers are told once,
 * when it and everything that follows from it is done.
 */
export interface Kernel {
  readonly load: (plugin: Plugin) => Effect.Effect<PluginHandle, PluginError>;
  readonly unload: (name: string) => Effect.Effect<void, PluginError>;
  /**
   * Converge on exactly `plugins`, the one way a host follows a list that
   * moves (the page on the families its server reports, the `kb ui` server
   * on the extensions its store has on): unload each top-level plugin no
   * longer listed, or listed as another value than the one held under its
   * name (a page half re-served from new bytes, a working one after a
   * failed one), then load each listed one not held, in order. A plugin
   * listed as the very value held is left as it is, so a converged kernel
   * does not move. Unloading takes everything the plugin registered with
   * it, because every contribution is tied to the plugin's scope. A plugin
   * that fails either way is returned, and leaves nothing behind; the rest
   * still converge, so one broken extension never holds the others back.
   */
  readonly sync: (plugins: readonly Plugin[]) => Effect.Effect<readonly SyncFailure[]>;
  /** Unload every plugin, newest first. */
  readonly shutdown: Effect.Effect<void>;
  /**
   * Every contribution to a point, in the order it was made, of the plugins
   * that have applied: a plugin still applying, or already going, shows none.
   */
  readonly contributions: <C>(point: PointReference<C>) => readonly Contribution<C>[];
  /** The contribution holding `id` as its id or one of its aliases. */
  readonly lookup: <C>(point: PointReference<C>, id: string) => Contribution<C> | undefined;
  /**
   * Everything `owner` contributed, at every point, its children's
   * contributions included: a child loaded by a plugin is that plugin's.
   * Points in the order first contributed to, then each point's order.
   */
  readonly contributionsOf: (owner: string) => readonly PointContribution[];
  readonly points: () => readonly PointState[];
  readonly service: <S>(key: ServiceKey<S>) => S | undefined;
  readonly role: <C>(key: RoleKey<C>) => RoleCandidate<C> | undefined;
  readonly roles: () => readonly RoleState[];
  /** Whether this loaded family holds a host-approved claim for this exact role. */
  // GAP [[01M6YS6XH9XS4TX7S7AYWXJX3A]] the editor follow-up supplies the production inspection consumer
  readonly replacementApproved: (owner: string, role: string) => boolean;
  readonly configureRoles: (preferences: ReadonlyMap<string, string>) => Effect.Effect<void>;
  readonly fault: (
    role: string | RoleKey<unknown>,
    provider: RoleProvider,
    cause: unknown,
  ) => Effect.Effect<boolean>;
  /** Effective host-bound code origin of a visible owner; not membership or replacement approval. */
  readonly provenance: (owner: string) => PluginProvenance | undefined;
  readonly plugins: () => readonly PluginState[];
  /** Inspect an entry's top-level requirements without applying it or any children. */
  readonly requirementsFor: (
    plugin: Plugin,
  ) => Effect.Effect<readonly RequirementState[], PluginError>;
  /**
   * Fulfilled requirements, in plugin load order, then inject and uses
   * order. A missing requirement has no edge.
   */
  readonly dependencies: () => readonly Dependency[];
  /** Called once after each move that changed plugins, services or contributions. */
  readonly subscribe: (listener: () => void) => () => void;
  /** Goes up with every change; the snapshot `useSyncExternalStore` compares. */
  readonly version: () => number;
}

interface PointState {
  readonly key: PointKey<unknown>;
  readonly owner: string | null;
}

function serviceProvider(
  state: State,
  slot: ServiceSlot | undefined,
): Registration<unknown> | undefined {
  const candidate = slot === undefined ? undefined : elected(state, slot.cell);
  return candidate !== undefined && alive(state, candidate.owner) ? candidate : undefined;
}

function contributionAt<C>(
  state: State,
  point: PointReference<C>,
  id: string,
): Contribution<C> | undefined {
  const slot = state.points.get(point.name);
  const cell = matchesPoint(slot, point) ? slot?.byId.get(id) : undefined;
  const candidate = cell === undefined ? undefined : elected(state, cell);
  if (cell === undefined || candidate === undefined || !visible(state, candidate.owner))
    return undefined;
  const item = pointValue(cell, candidate);
  return { ...item, value: asKeyType(point, item.value) };
}

function injectedProvider(state: State, key: InjectKey<unknown>) {
  if (key.kind === "contribution") {
    const item =
      contributionAt(state, key.point, key.name) ??
      state.importedContribution?.(key.point, key.name);
    return item?.id === key.name && rootPluginName(item.owner) === key.family ? item : undefined;
  }
  const slot = state.services.get(key.name);
  return slot?.key === key ? serviceProvider(state, slot) : undefined;
}

function requirementsOf(state: State, entry: Entry): RequirementState[] {
  return [
    ...entry.inject.map(
      (key): RequirementState => ({
        kind: key.kind,
        name: key.name,
        from: injectedProvider(state, key)?.owner ?? null,
        ...(key.kind === "contribution" ? { family: key.family } : {}),
      }),
    ),
    ...entry.uses.map(
      (name): RequirementState => ({
        kind: "point",
        name,
        from: state.points.get(name)?.key.declarer ?? null,
      }),
    ),
  ];
}

function missingOf(state: State, entry: Entry): string[] {
  return requirementsOf(state, entry)
    .filter((requirement) => requirement.from === null)
    .map((requirement) => requirement.name);
}

const deactivate = Effect.fnUntraced(function* (state: State, entry: Entry, next: PluginStatus) {
  const active = entry.activation;
  entry.status = next;
  if (active === null || active.phase === "closing") return;
  active.phase = "closing";
  changed(state);
  yield* Scope.close(active.scope, Exit.void);
  if (entry.activation === active) entry.activation = null;
  changed(state);
});

const invalidateDependents = Effect.fnUntraced(function* (state: State) {
  for (const dependent of state.entries.values()) {
    const current = requirementsOf(state, dependent);
    const moved = current.some(
      (requirement, index) => requirement.from !== dependent.activation?.bound[index]?.from,
    );
    if (dependent.status === "active" && (moved || current.some(({ from }) => from === null))) {
      yield* deactivate(state, dependent, "pending");
    }
  }
});

/**
 * What `entry`'s `apply` does, as one Effect. No compiler read the code of
 * a repository extension, so an `apply` that throws, or returns no Effect
 * (a promise, or nothing because its `return` was left out), is a plugin
 * that failed, as one whose Effect fails is.
 */
const applied = (entry: Entry, context: PluginContext) =>
  Effect.suspend(() => {
    const { apply } = entry;
    const effect = apply(context);
    const returned: unknown = effect;
    if (Effect.isEffect(returned)) return effect;
    const promised = Predicate.isPromise(returned);
    // Refused as it stands, so a rejection is nobody's to hear.
    if (promised) returned.catch(() => undefined);
    return Effect.fail(
      refusal(
        entry.name,
        "apply-failed",
        `apply must return an Effect, and returned ${promised ? "a promise" : typeof returned}`,
      ),
    );
  });

const activate = Effect.fnUntraced(function* (state: State, entry: Entry) {
  const scope = yield* Scope.make();
  const active: Activation = {
    entry,
    scope,
    bound: requirementsOf(state, entry),
    phase: "applying",
  };
  entry.activation = active;
  entry.status = "active";
  entry.error = null;
  changed(state);
  const exit = yield* Effect.exit(Scope.provide(scope)(applied(entry, contextFor(state, active))));
  if (entry.activation !== active || active.phase === "closing") return;
  if (Exit.isSuccess(exit)) {
    active.phase = "active";
    changed(state);
    return;
  }
  active.phase = "closing";
  entry.status = "failed";
  entry.error = failureOf(entry.name, exit.cause);
  yield* Scope.close(scope, exit);
  if (entry.activation === active) entry.activation = null;
  changed(state);
});

/** Activate every pending plugin whose services now all exist, until none is left. */
const reconcile = Effect.fnUntraced(function* (state: State) {
  const next = (): Entry | undefined =>
    state.entries
      .values()
      .find(
        (entry) =>
          entry.status === "pending" &&
          entry.activation === null &&
          missingOf(state, entry).length === 0,
      );
  yield* invalidateDependents(state);
  for (let ready = next(); ready !== undefined; ready = next()) {
    yield* activate(state, ready);
    yield* invalidateDependents(state);
  }
});

const unloadEntry = Effect.fnUntraced(function* (state: State, target: string | Entry) {
  const name = typeof target === "string" ? target : target.name;
  const entry = state.entries.get(name);
  if (typeof target !== "string" && entry !== target) return undefined;
  if (entry === undefined) return yield* refusal(name, "not-loaded", `no plugin named ${name}`);
  yield* deactivate(state, entry, entry.status);
  if (state.entries.get(name) === entry) state.entries.delete(name);
  changed(state);
  return undefined;
});

const unloadNamed = (state: State, name: string) =>
  unloadEntry(state, name).pipe(Effect.andThen(() => reconcile(state)));

/** Whether `key` is one a plugin may inject: a service's, or a contribution's to a point the host made. */
function isInjectKey(key: unknown): boolean {
  if (!Predicate.isObject(key) || !Predicate.isString(key.name)) return false;
  return key.kind === "service" || (key.kind === "contribution" && isPointKey(key.point));
}

/**
 * What is wrong with what a plugin says of itself, or null, for code no
 * compiler read: the kernel reads the keys it injects, and a host lists its
 * tags, for as long as it is loaded.
 */
function metadataIssue({
  inject = [],
  tags = [],
}: {
  readonly inject?: unknown;
  readonly tags?: unknown;
}): string | null {
  if (!Array.isArray(inject) || !inject.every(isInjectKey))
    return "inject must be a list of keys, each a service's or one contributionKey(…) makes";
  if (!Array.isArray(tags) || !tags.every(Predicate.isString)) return "tags must be a list of text";
  return null;
}

/** Resolve one immutable load's metadata before activation starts. */
function pluginEntry(plugin: Plugin, parent: Entry | null, name: string, host: KernelHost): Entry {
  const issue = metadataIssue(plugin);
  if (issue !== null) throw refusal(name, "apply-failed", issue);
  const authority: PluginAuthority = parent?.authority ??
    authorityOf(plugin) ?? {
      pointNamespace: plugin.namespace ?? plugin.name,
      source: "bundled",
      replacements: [],
      defaults: [],
    };
  const declared =
    parent === null
      ? (authority.uses
          ?.filter(
            (use) =>
              use.kernel === host &&
              localPointName(authority.pointNamespace, use.point) === undefined,
          )
          .map(({ point }) => point) ?? [])
      : [];
  const uses = [...new Set([...(plugin.uses ?? []), ...declared])];
  const unlisted = uses.find((point) => !pointUseAllowed(authority, point, host));
  if (unlisted !== undefined)
    throw refusal(
      name,
      "not-used",
      `${unlisted} is not declared in the manifest's uses for the ${host} kernel`,
    );
  return {
    name,
    namespace: plugin.namespace ?? parent?.namespace ?? plugin.name,
    tags: plugin.tags ?? parent?.tags ?? [],
    inject: [...(plugin.inject ?? [])],
    uses,
    authority,
    parent: parent?.name ?? null,
    plugin,
    apply: plugin.apply,
    status: "pending",
    error: null,
    activation: null,
  };
}

const loadEntry = Effect.fnUntraced(function* (
  state: State,
  plugin: Plugin,
  parent: Activation | null,
) {
  const name = parent === null ? plugin.name : `${parent.entry.name}/${plugin.name}`;
  const acquire = Effect.try({
    try: () => {
      if (parent !== null) assertActive(parent);
      if (state.entries.has(name))
        throw refusal(name, "name-taken", `a plugin named ${name} is loaded`);
      const entry = pluginEntry(plugin, parent?.entry ?? null, name, state.host);
      state.entries.set(name, entry);
      const handle: PluginHandle = {
        name,
        unload: asOneMove(
          state,
          unloadEntry(state, entry).pipe(
            Effect.catchTag("Kb/PluginError", () => Effect.void),
            Effect.andThen(() => reconcile(state)),
          ),
        ),
      };
      return { entry, handle };
    },
    catch: (cause) => pluginFailure(name, cause),
  });
  const held =
    parent === null
      ? yield* acquire
      : yield* Scope.provide(parent.scope)(
          Effect.acquireRelease(acquire, ({ entry }) =>
            unloadEntry(state, entry).pipe(Effect.catchTag("Kb/PluginError", () => Effect.void)),
          ),
        );
  changed(state);
  yield* reconcile(state);
  if (held.entry.status === "failed" && held.entry.error !== null) return yield* held.entry.error;
  return held.handle;
});

/** Unload every plugin, newest first. */
const unloadAll = (state: State) =>
  Effect.suspend(() =>
    Effect.forEach(
      [...state.entries.values()].filter((entry) => entry.parent === null).toReversed(),
      (entry) =>
        unloadEntry(state, entry.name).pipe(Effect.catchTag("Kb/PluginError", () => Effect.void)),
      { discard: true },
    ),
  );

/** The convergence {@link Kernel.sync} states. */
const converge = Effect.fnUntraced(function* (state: State, plugins: readonly Plugin[]) {
  const failures: SyncFailure[] = [];
  const wanted = new Map(plugins.map((plugin) => [plugin.name, plugin]));
  // A Map's iterator passes over what an unload takes with it.
  for (const entry of state.entries.values()) {
    if (entry.parent !== null || wanted.get(entry.name) === entry.plugin) continue;
    const exit = yield* Effect.exit(unloadNamed(state, entry.name));
    if (Exit.isFailure(exit))
      failures.push({ name: entry.name, verb: "unload", cause: exit.cause });
  }
  const held = new Set(state.entries.keys());
  for (const plugin of plugins) {
    if (held.has(plugin.name)) continue;
    const exit = yield* Effect.exit(loadEntry(state, plugin, null));
    if (Exit.isFailure(exit)) failures.push({ name: plugin.name, verb: "load", cause: exit.cause });
  }
  return failures;
});

const provideErased = Effect.fnUntraced(function* (
  state: State,
  active: Activation,
  key: AnyServiceKey,
  impl: unknown,
) {
  const scope = yield* scopeOf(active);
  const { entry } = active;
  if (key.spec !== undefined) yield* checkHost(entry.name, key.spec, state.host);
  yield* Scope.provide(scope)(
    Effect.acquireRelease(
      Effect.try({
        try: () => {
          assertActive(active);
          if (roleKeyAt(key.name, key, state.host) === false)
            throw refusal(entry.name, "key-mismatch", `service ${key.name} is a host-defined role`);
          const existing = state.services.get(key.name);
          claim(entry.name, existing?.key, key);
          const role = key.spec?.replaceable === true ? key.name : null;
          if (role !== null) {
            claim<"service" | "point">(entry.name, roleCell(state, role)?.key, key);
            if (roleKeyAt(role, key, state.host) !== true)
              throw refusal(entry.name, "invalid-point", `role ${role} needs its host definition`);
          }
          const candidate = registration(state, entry, role, impl, "service-conflict");
          canOccupy(existing?.cell, candidate, "service-conflict");
          const slot = existing ?? { key, cell: registrationCell(candidate, role) };
          if (existing !== undefined) addCandidate(slot.cell, candidate);
          state.services.set(key.name, slot);
          return { slot, candidate };
        },
        catch: (cause) => pluginFailure(entry.name, cause),
      }),
      ({ slot, candidate }) =>
        Effect.gen(function* () {
          removeCandidate(slot.cell, candidate);
          if (slot.cell.entries.length === 0 && state.services.get(key.name) === slot)
            state.services.delete(key.name);
          changed(state);
          yield* invalidateDependents(state);
        }),
    ),
  );
  changed(state);
});

const getErased = Effect.fnUntraced(function* (
  state: State,
  active: Activation,
  key: InjectKey<unknown>,
) {
  return yield* Effect.try({
    try: () => {
      const entry = assertActive(active);
      if (!entry.inject.includes(key))
        throw refusal(
          entry.name,
          "not-injected",
          `${entry.name} reads ${key.name} without declaring it in inject`,
        );
      const provider = injectedProvider(state, key);
      if (provider === undefined)
        throw refusal(entry.name, "not-loaded", `${key.kind} ${key.name} is not provided`);
      return provider.value;
    },
    catch: (cause) => pluginFailure(active.entry.name, cause),
  });
});

const namedPoint = Effect.fnUntraced(function* <C>(
  state: State,
  active: Activation,
  reference: string | PointName<C>,
) {
  return yield* Effect.try({
    try: () => {
      const entry = assertActive(active);
      const name = typeof reference === "string" ? reference : reference.name;
      const slot = state.points.get(name);
      if (!entry.uses.includes(name) && slot?.key.declarer !== entry.name)
        throw refusal(entry.name, "not-used", `${name} must be listed in uses`);
      if (slot === undefined || slot.key.declarer === null)
        throw refusal(entry.name, "not-loaded", `point ${name} is not declared`);
      return asPointKey<C>(slot.key);
    },
    catch: (cause) => pluginFailure(active.entry.name, cause),
  });
});

const declarePoint = Effect.fnUntraced(function* <C>(
  state: State,
  active: Activation,
  reference: string | PointName<C>,
  spec: PointSpec,
) {
  const scope = yield* scopeOf(active);
  const { entry } = active;
  const full =
    typeof reference === "string"
      ? namespaced(entry.authority.pointNamespace, reference)
      : reference.name;
  const local = localPointName(entry.authority.pointNamespace, full);
  if (local === undefined || entry.authority.pointNamespace === "")
    return yield* refusal(
      entry.name,
      "invalid-point",
      "declare requires one local identifier in the family's namespace",
    );
  if (spec.replaceable === true && entry.authority.source !== "bundled")
    return yield* refusal(
      entry.name,
      "invalid-point",
      "replaceable points require a bundled host role definition",
    );
  const key = pointKey<C>(full, spec, entry.name);
  yield* checkPointSpec(entry.name, key.spec, state.host);
  yield* Scope.provide(scope)(
    Effect.acquireRelease(
      Effect.try({
        try: () => {
          assertActive(active);
          if (state.points.has(full))
            throw refusal(entry.name, "point-conflict", `point ${full} is already registered`);
          state.points.set(full, pointSlot(key));
        },
        catch: (cause) => pluginFailure(entry.name, cause),
      }),
      () =>
        Effect.gen(function* () {
          if (state.points.get(full)?.key === key) state.points.delete(full);
          changed(state);
          yield* invalidateDependents(state);
        }),
    ),
  );
  changed(state);
  return key;
});

function contextFor(state: State, active: Activation): PluginContext {
  const { entry } = active;
  const context: PluginContext = {
    name: entry.name,
    namespace: entry.namespace,
    host: state.host,
    declare: (name, spec) => declarePoint(state, active, name, spec),
    point: (name) => namedPoint(state, active, name),
    contributions: (point) =>
      entry.activation === active && active.phase !== "closing"
        ? contributionsAt(state, point)
        : [],
    get: (key) => getErased(state, active, key).pipe(Effect.map((impl) => asKeyType(key, impl))),
    provide: (key, impl) => provideErased(state, active, key, impl),
    contribute: (point, item) =>
      contributeErased(state, active, point, item).pipe(
        Effect.map((contribution) => ({
          ...contribution,
          value: asKeyType(point, contribution.value),
        })),
      ),
    plugin: (child) => asOneMove(state, loadEntry(state, child, active)),
  };
  bindContextAuthority(context, () =>
    entry.activation === active && active.phase !== "closing" ? entry.authority : undefined,
  );
  return context;
}

/** The same whole-activation boundary governs registrations and their code origin. */
function provenanceOf(state: State, owner: string): PluginProvenance | undefined {
  const entry = state.entries.get(owner);
  if (entry === undefined || !visible(state, owner)) return undefined;
  let root = entry;
  while (root.parent !== null) {
    const parent = state.entries.get(root.parent);
    if (parent === undefined) return undefined;
    root = parent;
  }
  return {
    root: root.name,
    source: entry.authority.source,
    ...(entry.authority.digest === undefined ? {} : { digest: entry.authority.digest }),
  };
}

/**
 * The plugin kernel: one per host (the server session, the CLI, the browser).
 * State is plain maps mutated only inside the kernel's own effects, and read
 * synchronously, so a UI can render from it without running an Effect.
 */
export function makeKernel({
  host,
  roleSession,
  importedContribution,
}: {
  readonly host: KernelHost;
  readonly roleSession?: RoleSession;
  readonly importedContribution?: Kernel["lookup"];
}): Kernel {
  const state: State = {
    host,
    importedContribution,
    entries: new Map(),
    services: new Map(),
    points: new Map(),
    subscribers: new Set(),
    roleSelections: new Map(),
    roleSession: roleSession ?? newRoleSession(),
    version: 0,
    told: 0,
    moving: 0,
  };
  return {
    load: (plugin) => asOneMove(state, loadEntry(state, plugin, null)),
    unload: (name) => asOneMove(state, unloadNamed(state, name)),
    sync: (plugins) => asOneMove(state, converge(state, plugins)),
    shutdown: asOneMove(state, unloadAll(state)),
    provenance: (owner) => provenanceOf(state, owner),
    contributions: (point) => contributionsAt(state, point),
    lookup: (point, id) => contributionAt(state, point, id),
    contributionsOf: (owner) =>
      [...state.points.values()].flatMap((slot) =>
        cellEntries(slot.cells)
          .filter((item) => item.owner === owner || item.owner.startsWith(`${owner}/`))
          .filter((item) => visible(state, item.owner))
          .map(({ value, owner: by }) => ({
            point: slot.key.name,
            id: value.id,
            aliases: value.aliases,
            owner: by,
          })),
      ),
    points: () =>
      [...state.points.values()]
        .filter((slot) =>
          slot.key.declarer !== null
            ? visible(state, slot.key.declarer)
            : cellEntries(slot.cells).some((item) => visible(state, item.owner)),
        )
        .map(({ key }) => ({ key, owner: key.declarer ?? null })),
    service: (key) => {
      const slot = state.services.get(key.name);
      const provider = serviceProvider(state, slot);
      return slot?.key === key && provider !== undefined
        ? asKeyType(key, provider.value)
        : undefined;
    },
    role: (role) => readRole(state, role),
    roles: () => roleStates(state),
    replacementApproved: (owner, role) => replacementApproved(state, owner, role),
    configureRoles: (preferences) =>
      asOneMove(
        state,
        Effect.gen(function* () {
          configureRoles(state, preferences);
          yield* reconcile(state);
        }),
      ),
    fault: (role, provider, cause) =>
      asOneMove(
        state,
        Effect.gen(function* () {
          const faulted = faultRole(
            state,
            typeof role === "string" ? role : role.name,
            provider,
            cause,
          );
          if (faulted) yield* reconcile(state);
          return faulted;
        }),
      ),
    plugins: () =>
      [...state.entries.values()].map((entry) => ({
        name: entry.name,
        namespace: entry.namespace,
        tags: entry.tags,
        status: entry.status,
        parent: entry.parent,
        missing: missingOf(state, entry),
        requirements: requirementsOf(state, entry),
        provides: [...state.services.values()]
          .filter((slot) => slot.cell.entries.some((provider) => provider.owner === entry.name))
          .map((slot) => slot.key.name),
        applied: entry.activation?.phase === "active",
        error: entry.error,
      })),
    requirementsFor: (plugin) =>
      Effect.try({
        try: () => requirementsOf(state, pluginEntry(plugin, null, plugin.name, state.host)),
        catch: (cause) => pluginFailure(plugin.name, cause),
      }),
    dependencies: () =>
      [...state.entries.values()].flatMap((entry) =>
        requirementsOf(state, entry).flatMap(({ kind, name, from }) =>
          from === null ? [] : [{ from: entry.name, to: from, kind, name }],
        ),
      ),
    subscribe: (listener) => {
      state.subscribers.add(listener);
      return () => {
        state.subscribers.delete(listener);
      };
    },
    version: () => state.version,
  };
}
