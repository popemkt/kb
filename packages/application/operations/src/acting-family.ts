/**
 * Unforgeable, host-stamped execution frame carrying acting-family authority,
 * caller provenance, and operation-specific host bypass grants
 * (DESIGN.md → Data model → Locks).
 *
 * Private to `@kb/operations` — never exported to extensions or the SDK.
 * One mechanism governs authority, caller classification, and host bypasses:
 *
 * - Every host-managed scope mints an opaque frozen `FrameToken` stored in the
 *   module-private `LIVE_FRAMES` `WeakMap` and bound to Effect's
 *   `Context.Reference` (`CurrentFrame`). Structured children (`forkChild`,
 *   `forkScoped`, concurrent `Effect.all`) inherit the token automatically.
 * - Leaving a scope deletes its token from `LIVE_FRAMES` in
 *   `Effect.ensuring`, so detached fibers, unawaited promises, and captured
 *   `Context` values lose authority and grants immediately when the action exits.
 * - Every nested scope (another extension, read action, guard, interceptor,
 *   reaction, script) opens a fresh frame with `grant: null` without mutating
 *   enclosing frames, so sibling branches keep outer authority and nested
 *   listeners never inherit a host bypass grant.
 * - Legacy Promise handlers (`handler(ctx, input)`) bridge the live
 *   `FrameToken` across `await` via an `AsyncFrameCarrier` installed once by
 *   `@kb/runtime` (`AsyncLocalStorage`), keeping `@kb/operations` isomorphic.
 */
import { Context, Effect } from "effect";
import { invocationCaller, type ActionInvocation, type WriteActor } from "@kb/contracts";
import { actorKind, domainError, type DomainError, type LOCK_FIELDS } from "@kb/model";

const EXTENSION_SOURCE = "ext:";

/** The family that provides an action from its registered `source`, or null for core's. */
export function familyOfSource(source: string): string | null {
  return source.startsWith(EXTENSION_SOURCE) ? source.slice(EXTENSION_SOURCE.length) : null;
}

/** Named host-only operations that may bypass per-node lock checks at the commit gate. */
export type UpkeepOp = "store.restore" | "seed.reconcile" | "views.migrate";

/** Positive caller classification; absent or revoked frames are never `"direct"` or `"host"`. */
type CallerProvenance = "direct" | "host" | "unapproved" | "extension" | "automated";

export type LockWriteGrant =
  | (typeof LOCK_FIELDS)[number]
  | "all"
  | { readonly holder: string; readonly removes: ReadonlySet<string> };

interface FrameState {
  readonly via: string | null;
  readonly action: string | null;
  readonly holder: string | null;
  readonly insideExtension: boolean;
  readonly provenance: CallerProvenance;
  readonly grant: UpkeepOp | null;
  readonly lockWrite: LockWriteGrant | null;
  /** Nested core work may use the caller's rights only while that call is live. */
  readonly lender?: FrameToken;
}

export function writeActor(state: FrameState | null): WriteActor {
  const grant = state?.lockWrite;
  const person = state?.provenance;
  return {
    family: state?.holder ?? null,
    via: state?.via ?? null,
    action: state?.action ?? null,
    person: person === "direct" || person === "unapproved" ? person : "none",
    leaving: typeof grant === "object" ? (grant?.holder ?? null) : null,
  };
}

interface FrameToken {
  readonly brand: unique symbol;
}

const LIVE_FRAMES = new WeakMap<object, FrameState>();
const EXPECTED_BYPASS = Symbol("kb/internal/expectedHostBypass");

/** Attach the package-private expected bypass op to a persist options object. */
export function forHostBypass<const T extends object>(op: UpkeepOp, options: T): T {
  return Object.assign({}, options, { [EXPECTED_BYPASS]: op });
}

/** Read the expected bypass op tagged by {@link forHostBypass}, or null. */
export function expectedBypassOf(options: object): UpkeepOp | null {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- reading module-private symbol tag
  const raw = (options as Record<symbol, unknown>)[EXPECTED_BYPASS];
  return raw === "store.restore" || raw === "seed.reconcile" || raw === "views.migrate"
    ? raw
    : null;
}

const CurrentFrame = Context.Reference<FrameToken | null>("kb/internal/ExecutionFrame", {
  defaultValue: () => null,
});

function mintFrameToken(): FrameToken {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- opaque nominal token checked only against LIVE_FRAMES
  return Object.freeze({}) as FrameToken;
}

/** Ambient async storage adapter installed once by `@kb/runtime` for legacy Promise handlers. */
export interface AsyncFrameCarrier {
  readonly run: <A>(value: unknown, fn: () => A) => A;
  readonly get: () => unknown;
}

let asyncCarrier: AsyncFrameCarrier | null = null;

/** Install the process's async-context carrier once (host-only: `@kb/runtime`). */
export function installAsyncFrameCarrier(carrier: AsyncFrameCarrier): void {
  if (asyncCarrier === null) asyncCarrier = carrier;
}

function liveFrameOf(token: unknown): FrameState | null {
  if (typeof token !== "object" || token === null) return null;
  const state = LIVE_FRAMES.get(token);
  if (!state || (state.lender && !liveFrameOf(state.lender))) return null;
  return state;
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

/**
 * Capture a live reader of the current execution frame: every call re-checks
 * `LIVE_FRAMES`, so an in-flight write loses its rights the moment its action
 * exits and revokes the frame.
 */
export const captureLiveFrame: Effect.Effect<() => FrameInspection> = Effect.map(
  inspectFrame,
  (inspected) => {
    if (inspected.kind !== "live") return () => inspected;
    const { token } = inspected;
    return () => {
      const state = liveFrameOf(token);
      return state !== null ? { kind: "live", token, state } : { kind: "revoked" };
    };
  },
);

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

/** Open a fresh host-stamped frame (defaulting to `grant: null`) and revoke it on exit. */
function withFrame<A, E, R>(
  spec: Pick<FrameState, "holder" | "insideExtension" | "provenance"> &
    Partial<Pick<FrameState, "via" | "action" | "grant" | "lockWrite" | "lender">>,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return Effect.gen(function* () {
    const token = mintFrameToken();
    const state: FrameState = {
      via: null,
      action: null,
      ...spec,
      grant: spec.grant ?? null,
      lockWrite: spec.lockWrite ?? null,
    };
    LIVE_FRAMES.set(token, state);
    return yield* effect.pipe(
      Effect.provideService(CurrentFrame, token),
      Effect.ensuring(
        Effect.sync(() => {
          LIVE_FRAMES.delete(token);
        }),
      ),
    );
  });
}

/** Run a family's migration with its owning family's lock authority (still subject to lock controls). */
export const withMigrationFamily = Effect.fnUntraced(function* <A, E, R>(
  family: string,
  effect: Effect.Effect<A, E, R>,
) {
  const ambient = yield* inspectFrame;
  const action = ambient.kind === "live" ? ambient.state.action : null;
  return yield* withFrame(
    { holder: family, insideExtension: false, provenance: "automated", action },
    effect,
  );
});

/**
 * Run `effect` with no lock authority, no host bypass grant, and non-direct
 * provenance (guards, interceptors, reactions, scripts, read scopes).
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
      { holder: null, insideExtension, provenance: insideExtension ? "extension" : "automated" },
      effect,
    );
  });
}

function isDirectInvocation(invocation: ActionInvocation): boolean {
  const caller = invocationCaller(invocation);
  if (caller === "capture-device" || caller === "capture-pairing") return false;
  const kind = actorKind(invocation.actor);
  return kind === "human" || kind === "cli" || (kind === "agent" && invocation.approved === true);
}

/** Stamp the execution frame for an action's handler dispatch. */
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
    const dispatch = { via: options.family, action: options.invocation.id };
    if (ambient.kind === "revoked") {
      return yield* withFrame(
        { ...dispatch, holder: null, insideExtension: true, provenance: "automated" },
        effect,
      );
    }
    const ambientExt = ambient.kind === "live" && ambient.state.insideExtension;
    if (!options.write) {
      const insideExtension = options.family !== null || ambientExt;
      return yield* withFrame(
        {
          ...dispatch,
          holder: null,
          insideExtension,
          provenance: insideExtension ? "extension" : "automated",
        },
        effect,
      );
    }
    if (options.family !== null) {
      return yield* withFrame(
        { ...dispatch, holder: options.family, insideExtension: true, provenance: "extension" },
        effect,
      );
    }
    if (options.enteringScript) {
      return yield* withFrame(
        { ...dispatch, holder: null, insideExtension: ambientExt, provenance: "automated" },
        effect,
      );
    }
    if (ambient.kind === "live") {
      // A nested core action keeps its caller's rights, never its grants or action id.
      const { holder, insideExtension, provenance } = ambient.state;
      return yield* withFrame(
        { ...dispatch, holder, insideExtension, provenance, lender: ambient.token },
        effect,
      );
    }
    const provenance = isDirectInvocation(options.invocation) ? "direct" : "unapproved";
    return yield* withFrame(
      { ...dispatch, holder: null, insideExtension: false, provenance },
      effect,
    );
  });
}

function bypassRefusal(op: UpkeepOp): DomainError {
  return domainError(
    "forbidden",
    `${op} is a host-only operation and requires a direct caller outside any extension, script, or reaction`,
    { rule: "lock_bypass", exception: op },
  );
}

/**
 * Authorize a host-only direct operation (`store.restore` or `views.migrate`)
 * once and bind its operation-specific grant on a fresh frame revoked on exit.
 */
export function withDirectHostGrant<A, E, R>(
  op: "store.restore" | "views.migrate",
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | DomainError, R> {
  return Effect.gen(function* () {
    const frame = yield* inspectFrame;
    if (
      frame.kind !== "live" ||
      frame.state.provenance !== "direct" ||
      frame.state.insideExtension
    ) {
      return yield* bypassRefusal(op);
    }
    return yield* withFrame(
      { holder: null, insideExtension: false, provenance: "direct", grant: op },
      effect,
    );
  });
}

/**
 * Authorize `views.migrate`: a direct caller gets the host lock-bypass grant;
 * a top-level unapproved agent outside any extension, script, or reaction runs
 * without the grant (checked by the lock gate like any other write); extensions,
 * scripts, reactions, and missing/revoked frames are refused.
 */
export function withViewsMigrateGrant<A, E, R>(
  run: (granted: boolean) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | DomainError, R> {
  return Effect.gen(function* () {
    const frame = yield* inspectFrame;
    if (frame.kind !== "live" || frame.state.insideExtension) {
      return yield* bypassRefusal("views.migrate");
    }
    if (frame.state.provenance === "direct") {
      return yield* withFrame(
        { holder: null, insideExtension: false, provenance: "direct", grant: "views.migrate" },
        run(true),
      );
    }
    if (frame.state.provenance === "unapproved") {
      return yield* run(false);
    }
    return yield* bypassRefusal("views.migrate");
  });
}

/**
 * Authorize session-open seed reconciliation (`seed.reconcile`) on a fresh
 * host frame revoked on exit. Restricted to `@kb/runtime` via
 * `RESTRICTED_SYMBOLS`; refuses revoked ambient frames.
 */
export function withSeedReconcileGrant<A, E, R>(
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | DomainError, R> {
  return Effect.gen(function* () {
    const ambient = yield* inspectFrame;
    if (ambient.kind === "revoked") return yield* bypassRefusal("seed.reconcile");
    return yield* withFrame(
      {
        holder: null,
        insideExtension: false,
        provenance: "host",
        grant: "seed.reconcile",
        lockWrite: "all",
      },
      effect,
    );
  });
}

/** Run `effect` with a private lock-field write grant (kb's lock actions only). */
export function withLockWriteGrant<A, E, R>(
  lockWrite: Exclude<LockWriteGrant, "all">,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> {
  return Effect.gen(function* () {
    const ambient = yield* inspectFrame;
    if (ambient.kind !== "live")
      return yield* Effect.die("a lock write needs a live execution frame");
    const { state } = ambient;
    return yield* withFrame(
      {
        ...state,
        lender: ambient.token,
        lockWrite,
      },
      effect,
    );
  });
}
