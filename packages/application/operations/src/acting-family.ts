/**
 * Unforgeable, host-stamped acting-family authority (DESIGN.md → Data model →
 * Locks).
 *
 * Private to `@kb/operations` — never re-exported from `@kb/operations/src/index.ts`,
 * `@kb/contracts`, or `kb-ext-sdk`. Nothing in a request, a public context
 * reference, or extension code can mint, copy, replay, or outlive a live frame:
 *
 * - Every frame mints a fresh opaque token held in a module-private `WeakMap`,
 *   bound to the fiber that minted it. A copied object or forged context value
 *   is absent from the map and resolves to `null`.
 * - Leaving a frame marks it dead and deletes it from the map in
 *   `Effect.ensuring`, so a captured `Context` cannot be replayed after the
 *   action exits.
 * - Entering another extension's action, a read action, a guard, an
 *   interceptor, a reaction, or a script suspends any enclosing token on the
 *   fiber until that inner scope exits, so a captured outer `Context` cannot be
 *   replayed inside it either.
 */
import { Context, Effect, Fiber } from "effect";

const EXTENSION_SOURCE = "ext:";

/** The family that provides an action from its registered `source`, or null for core's. */
export function familyOfSource(source: string): string | null {
  return source.startsWith(EXTENSION_SOURCE) ? source.slice(EXTENSION_SOURCE.length) : null;
}

interface AuthorityToken {
  readonly brand: unique symbol;
}

interface AuthorityState {
  readonly family: string;
  readonly fiber: Fiber.Fiber<unknown, unknown> | undefined;
  alive: boolean;
  suspended: number;
}

const LIVE = new WeakMap<object, AuthorityState>();
const EXTENSION_DEPTH = new WeakMap<object, number>();

const CurrentAuthority = Context.Reference<AuthorityToken | null>("kb/internal/ActingFamily", {
  defaultValue: () => null,
});

function mintToken(): AuthorityToken {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- opaque nominal token whose identity is checked only against the module-private LIVE WeakMap
  return Object.freeze({}) as AuthorityToken;
}

function liveStateOf(
  token: AuthorityToken | null,
  fiber: Fiber.Fiber<unknown, unknown> | undefined,
): AuthorityState | null {
  if (token === null) return null;
  const state = LIVE.get(token);
  if (state === undefined || !state.alive || state.fiber !== fiber) return null;
  return state;
}

/**
 * The acting family stamped on the currently executing live frame, or `null`
 * when no family's write action (or migration) is active on this fiber.
 */
export const currentActingFamily: Effect.Effect<string | null> = Effect.gen(function* () {
  const token = yield* CurrentAuthority;
  const state = liveStateOf(token, Fiber.getCurrent());
  return state !== null && state.suspended === 0 ? state.family : null;
});

/** Whether the current fiber is executing inside any live extension action frame. */
export const isInsideExtension: Effect.Effect<boolean> = Effect.sync(() => {
  const fiber = Fiber.getCurrent();
  return fiber !== undefined && (EXTENSION_DEPTH.get(fiber) ?? 0) > 0;
});

function adjustExtensionDepth(
  fiber: Fiber.Fiber<unknown, unknown> | undefined,
  delta: 1 | -1,
): void {
  if (fiber === undefined) return;
  const next = (EXTENSION_DEPTH.get(fiber) ?? 0) + delta;
  if (next <= 0) EXTENSION_DEPTH.delete(fiber);
  else EXTENSION_DEPTH.set(fiber, next);
}

/**
 * Run `effect` with host-stamped acting family `family`. Suspends any enclosing
 * family token on the current fiber until `effect` exits, and permanently
 * revokes the minted token on exit.
 */
export function withActingFamily<A, E, R>(
  family: string,
  effect: Effect.Effect<A, E, R>,
  options: { readonly extensionFrame?: boolean } = {},
): Effect.Effect<A, E, R> {
  const trackExtension = options.extensionFrame !== false;
  return Effect.gen(function* () {
    const fiber = Fiber.getCurrent();
    const outer = liveStateOf(yield* CurrentAuthority, fiber);
    const token = mintToken();
    const state: AuthorityState = { family, fiber, alive: true, suspended: 0 };
    if (outer !== null) outer.suspended += 1;
    if (trackExtension) adjustExtensionDepth(fiber, 1);
    LIVE.set(token, state);
    return yield* effect.pipe(
      Effect.provideService(CurrentAuthority, token),
      Effect.ensuring(
        Effect.sync(() => {
          state.alive = false;
          LIVE.delete(token);
          if (outer !== null) outer.suspended -= 1;
          if (trackExtension) adjustExtensionDepth(fiber, -1);
        }),
      ),
    );
  });
}

/**
 * Run `effect` with no acting family, suspending any enclosing family token on
 * the current fiber until `effect` exits. Used for guards, interceptors,
 * reactions, scripts, and read actions.
 */
export function withoutActingFamily<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options: { readonly extensionFrame?: boolean } = {},
): Effect.Effect<A, E, R> {
  const trackExtension = options.extensionFrame === true;
  return Effect.gen(function* () {
    const fiber = Fiber.getCurrent();
    const outer = liveStateOf(yield* CurrentAuthority, fiber);
    if (outer !== null) outer.suspended += 1;
    if (trackExtension) adjustExtensionDepth(fiber, 1);
    return yield* effect.pipe(
      Effect.provideService(CurrentAuthority, null),
      Effect.ensuring(
        Effect.sync(() => {
          if (outer !== null) outer.suspended -= 1;
          if (trackExtension) adjustExtensionDepth(fiber, -1);
        }),
      ),
    );
  });
}

/**
 * Apply the host-stamped acting-family scope for an action's handler dispatch:
 * read actions always run with none; extension write actions replace any outer
 * family with their own; entering a script strips any outer family; nested core
 * write actions inherit the enclosing family.
 */
export function stampHandler<A, E, R>(
  effect: Effect.Effect<A, E, R>,
  options: {
    readonly write: boolean;
    readonly family: string | null;
    readonly enteringScript: boolean;
  },
): Effect.Effect<A, E, R> {
  if (!options.write)
    return withoutActingFamily(effect, { extensionFrame: options.family !== null });
  if (options.family !== null) return withActingFamily(options.family, effect);
  return options.enteringScript ? withoutActingFamily(effect) : effect;
}
