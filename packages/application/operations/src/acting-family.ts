/**
 * Unforgeable, host-stamped execution provenance, acting-family authority, and
 * operation-specific host bypass grants (DESIGN.md → Data model → Locks).
 *
 * Private to `@kb/operations` — never re-exported to extensions or the SDK.
 * One mechanism governs both holder authority and caller classification:
 *
 * - Every host-managed scope mints an opaque frozen `FrameToken` registered in
 *   the module-private `LIVE_FRAMES` `WeakMap` and bound to Effect's
 *   `Context.Reference` (`CurrentFrame`). Structured children (`forkChild`,
 *   `forkScoped`, concurrent `Effect.all`) inherit the token automatically.
 * - Leaving a scope marks the frame dead and deletes it from `LIVE_FRAMES` in
 *   `Effect.ensuring`, so detached fibers, unawaited promises, and captured
 *   `Context` values lose authority immediately when the action exits.
 * - Nested scopes (another extension, read actions, guards, interceptors,
 *   reactions, scripts) bind a new token in `CurrentFrame` without mutating
 *   outer frames, so concurrent sibling branches of an outer action keep its
 *   authority while a nested call runs, and the outer branch regains it on
 *   return.
 * - Legacy Promise handlers (`handler(ctx, input)`) bridge the same live
 *   `FrameToken` across `await` via a one-shot `AsyncFrameCarrier` installed
 *   by `@kb/runtime` (`AsyncLocalStorage`), keeping `@kb/operations` isomorphic.
 * - Host-only lock bypasses (`store.restore`, `seed.reconcile`, `views.migrate`)
 *   require an opaque, operation-specific `HostBypassGrant` minted in
 *   `LIVE_GRANTS` by private host code for that one operation and revoked on
 *   exit. Missing or revoked provenance never grants anything.
 */
import { Context, Effect } from "effect";
import { invocationCaller, type ActionInvocation } from "@kb/contracts";
import { actorKind, domainError, type DomainError } from "@kb/model";

const EXTENSION_SOURCE = "ext:";

/** The family that provides an action from its registered `source`, or null for core's. */
export function familyOfSource(source: string): string | null {
  return source.startsWith(EXTENSION_SOURCE) ? source.slice(EXTENSION_SOURCE.length) : null;
}

/**
 * Positive classification of who is executing:
 * - `"direct"`: top-level call from a person surface (page, owner CLI, or an
 *   explicitly approved agent) outside any extension, script, reaction, or listener.
 * - `"host"`: host-owned lifecycle work (`seed.reconcile`).
 * - `"extension"`: code inside an extension action (read or write), including
 *   nested core calls, forked children, and awaited promises it runs.
 * - `"automated"`: unapproved agent, script, reaction, guard, interceptor,
 *   migration, or revoked/detached work.
 */
type CallerProvenance = "direct" | "host" | "extension" | "automated";

interface FrameState {
  /** Which extension family's locks this frame holds, or null for none. */
  readonly holder: string | null;
  /** Whether this frame is inside an extension (recorded independently of `holder`). */
  readonly insideExtension: boolean;
  /** Positive caller classification; absent or revoked frames are never `"direct"` or `"host"`. */
  readonly provenance: CallerProvenance;
  alive: boolean;
}

interface FrameToken {
  readonly brand: unique symbol;
}

const LIVE_FRAMES = new WeakMap<object, FrameState>();

const CurrentFrame = Context.Reference<FrameToken | null>("kb/internal/ExecutionFrame", {
  defaultValue: () => null,
});

function mintFrameToken(): FrameToken {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- opaque nominal token whose identity is checked only against the module-private LIVE_FRAMES WeakMap
  return Object.freeze({}) as FrameToken;
}

/** Ambient async storage adapter installed once by the Bun runtime for legacy Promise handlers. */
export interface AsyncFrameCarrier {
  readonly run: <A>(value: unknown, fn: () => A) => A;
  readonly get: () => unknown;
}

let asyncCarrier: AsyncFrameCarrier | null = null;

/** Install the process's async-context carrier once (used by `@kb/runtime` for `AsyncLocalStorage`). */
export function installAsyncFrameCarrier(carrier: AsyncFrameCarrier): void {
  if (asyncCarrier === null) asyncCarrier = carrier;
}

function liveFrameOf(token: unknown): FrameState | null {
  if (typeof token !== "object" || token === null) return null;
  const state = LIVE_FRAMES.get(token);
  return state !== undefined && state.alive ? state : null;
}

type FrameInspection =
  | { readonly kind: "absent" }
  | { readonly kind: "revoked" }
  | { readonly kind: "live"; readonly token: FrameToken; readonly state: FrameState };

/** Inspect the active host-stamped execution frame (Effect context first, then async carrier). */
export const inspectFrame: Effect.Effect<FrameInspection> = Effect.gen(function* () {
  const fromEffect = yield* CurrentFrame;
  if (fromEffect !== null) {
    const state = liveFrameOf(fromEffect);
    return state !== null ? { kind: "live", token: fromEffect, state } : { kind: "revoked" };
  }
  const fromAsync = asyncCarrier?.get();
  if (fromAsync === undefined) return { kind: "absent" };
  const state = liveFrameOf(fromAsync);
  if (state === null) return { kind: "revoked" };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- verified live member of LIVE_FRAMES
  return { kind: "live", token: fromAsync as FrameToken, state };
});

/** Run a legacy Promise handler with the currently live `FrameToken` carried across `await`. */
export const tryPromiseInCurrentAsyncFrame = <A, E>(
  fn: () => Promise<A>,
  onError: (cause: unknown) => E,
): Effect.Effect<A, E> =>
  Effect.gen(function* () {
    const inspected = yield* inspectFrame;
    const carrier = asyncCarrier;
    const invoke =
      carrier === null || inspected.kind !== "live" ? fn : () => carrier.run(inspected.token, fn);
    return yield* Effect.tryPromise({ try: invoke, catch: onError });
  });

/**
 * Run `effect` inside a fresh host-stamped frame, permanently revoking it on
 * exit without mutating any enclosing frame.
 */
function withFrame<A, E, R>(
  spec: Omit<FrameState, "alive">,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return Effect.gen(function* () {
    const token = mintFrameToken();
    const state: FrameState = { ...spec, alive: true };
    LIVE_FRAMES.set(token, state);
    return yield* effect.pipe(
      Effect.provideService(CurrentFrame, token),
      Effect.ensuring(
        Effect.sync(() => {
          state.alive = false;
          LIVE_FRAMES.delete(token);
        }),
      ),
    );
  });
}

/** Run a family's migration with its owning family's lock authority (still subject to lock controls). */
export function withMigrationFamily<A, E, R>(
  family: string,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return withFrame({ holder: family, insideExtension: false, provenance: "automated" }, effect);
}

/**
 * Run `effect` with no lock-holder authority and non-direct provenance (used
 * for guards, interceptors, reactions, scripts, and read scopes). Preserves
 * `insideExtension` when already inside an extension.
 */
export function withoutAuthority<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options: { readonly insideExtension?: boolean } = {},
): Effect.Effect<A, E, R> {
  return Effect.gen(function* () {
    const ambient = yield* inspectFrame;
    const insideExtension =
      options.insideExtension === true ||
      (ambient.kind === "live" && ambient.state.insideExtension) ||
      ambient.kind === "revoked";
    return yield* withFrame(
      {
        holder: null,
        insideExtension,
        provenance: insideExtension ? "extension" : "automated",
      },
      effect,
    );
  });
}

/** Whether a top-level invocation is positively known to come from a person or owner CLI. */
function isDirectInvocation(invocation: ActionInvocation): boolean {
  const caller = invocationCaller(invocation);
  if (caller === "capture-device" || caller === "capture-pairing") return false;
  const kind = actorKind(invocation.actor);
  if (kind === "human" || kind === "cli") return true;
  if (kind === "agent") return invocation.approved === true;
  return false;
}

/**
 * Apply the host-stamped execution frame for an action's handler dispatch:
 * - revoked/detached ambient frames never regain authority or direct privilege;
 * - read actions always run with no holder authority;
 * - extension write actions bind their own family without mutating outer frames;
 * - entering a script strips any outer holder authority;
 * - nested core write actions inherit the live enclosing frame (including across
 *   the async carrier from a legacy Promise handler);
 * - top-level core write actions are positively classified as `"direct"` or `"automated"`.
 */
export function stampHandler<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options: {
    readonly write: boolean;
    readonly family: string | null;
    readonly invocation: ActionInvocation;
    readonly enteringScript: boolean;
  },
): Effect.Effect<A, E, R> {
  return Effect.gen(function* () {
    const ambient = yield* inspectFrame;
    if (ambient.kind === "revoked") {
      return yield* withFrame(
        { holder: null, insideExtension: true, provenance: "automated" },
        effect,
      );
    }
    const ambientExt = ambient.kind === "live" && ambient.state.insideExtension;
    if (!options.write) {
      const insideExtension = options.family !== null || ambientExt;
      return yield* withFrame(
        {
          holder: null,
          insideExtension,
          provenance: insideExtension ? "extension" : "automated",
        },
        effect,
      );
    }
    if (options.family !== null) {
      return yield* withFrame(
        { holder: options.family, insideExtension: true, provenance: "extension" },
        effect,
      );
    }
    if (options.enteringScript) {
      return yield* withFrame(
        { holder: null, insideExtension: ambientExt, provenance: "automated" },
        effect,
      );
    }
    if (ambient.kind === "live") {
      // Carry the live ambient token into Effect context so structured children
      // inside a core action invoked from a legacy Promise handler see it too.
      return yield* effect.pipe(Effect.provideService(CurrentFrame, ambient.token));
    }
    const provenance: CallerProvenance = isDirectInvocation(options.invocation)
      ? "direct"
      : "automated";
    return yield* withFrame({ holder: null, insideExtension: false, provenance }, effect);
  });
}

/**
 * The short, named, host-only operations that may bypass per-node lock checks
 * at the single commit gate (DESIGN.md → Data model → Locks).
 */
type LockBypassOp = "store.restore" | "seed.reconcile" | "views.migrate";

interface HostBypassGrant {
  readonly brand: unique symbol;
}

interface GrantState {
  readonly op: LockBypassOp;
  alive: boolean;
}

const LIVE_GRANTS = new WeakMap<object, GrantState>();

const CurrentHostGrant = Context.Reference<HostBypassGrant | null>("kb/internal/HostBypassGrant", {
  defaultValue: () => null,
});

function mintGrantToken(): HostBypassGrant {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- opaque nominal token validated only against the private LIVE_GRANTS WeakMap
  return Object.freeze({}) as HostBypassGrant;
}

/** Positive check that the caller is a live direct surface outside any extension/script/reaction. */
export const requireDirectBypass = Effect.fnUntraced(function* (
  op: "store.restore" | "views.migrate",
): Effect.fn.Return<void, DomainError> {
  const frame = yield* inspectFrame;
  if (
    frame.kind === "live" &&
    frame.state.provenance === "direct" &&
    !frame.state.insideExtension
  ) {
    return undefined;
  }
  return yield* domainError(
    "forbidden",
    `${op} is a host-only operation and requires a direct caller outside any extension, script, or reaction`,
    { rule: "lock_bypass", exception: op },
  );
});

/**
 * Mint an operation-specific host bypass grant for a verified direct surface
 * call (`store.restore` or `views.migrate`) and revoke it on exit.
 */
export function withDirectHostGrant<A, E, R>(
  op: "store.restore" | "views.migrate",
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | DomainError, R> {
  return Effect.gen(function* () {
    yield* requireDirectBypass(op);
    const grant = mintGrantToken();
    const state: GrantState = { op, alive: true };
    LIVE_GRANTS.set(grant, state);
    return yield* effect.pipe(
      Effect.provideService(CurrentHostGrant, grant),
      Effect.ensuring(
        Effect.sync(() => {
          state.alive = false;
          LIVE_GRANTS.delete(grant);
        }),
      ),
    );
  });
}

/**
 * Mint a host-only grant for deterministic session-open seed reconciliation
 * (`reconcileSeedEffect`), running under `"host"` provenance and revoking on exit.
 */
export function withSeedReconcileGrant<A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return withFrame(
    { holder: null, insideExtension: false, provenance: "host" },
    Effect.gen(function* () {
      const grant = mintGrantToken();
      const state: GrantState = { op: "seed.reconcile", alive: true };
      LIVE_GRANTS.set(grant, state);
      return yield* effect.pipe(
        Effect.provideService(CurrentHostGrant, grant),
        Effect.ensuring(
          Effect.sync(() => {
            state.alive = false;
            LIVE_GRANTS.delete(grant);
          }),
        ),
      );
    }),
  );
}

/** Whether the current execution holds a live host-minted bypass grant. */
export const hasLiveHostGrant: Effect.Effect<boolean> = Effect.gen(function* () {
  const grant = yield* CurrentHostGrant;
  if (grant === null) return false;
  const state = LIVE_GRANTS.get(grant);
  return state !== undefined && state.alive;
});
