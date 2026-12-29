import { Clock, Duration, Effect, Option } from "effect";
import { WriteLockDeadline, WriteLockTaken } from "./write-lock-deadline.ts";

/** How long a caller with no deadline waits for a lock. */
export const WRITE_LOCK_WAIT = Duration.seconds(15);

/** How long a waiter sleeps between tries. */
export const WRITE_LOCK_RETRY = Duration.millis(25);

/**
 * When the lock wait of a call that begins now ends: {@link WRITE_LOCK_WAIT}
 * from now, or {@link WriteLockDeadline} if that comes first.
 */
export const writeLockEnd: Effect.Effect<number> = Effect.gen(function* () {
  return Math.min(
    (yield* WriteLockDeadline) ?? Number.POSITIVE_INFINITY,
    (yield* Clock.currentTimeMillis) + Duration.toMillis(WRITE_LOCK_WAIT),
  );
});

/**
 * Try without blocking, sleeping up to {@link WRITE_LOCK_RETRY} between tries
 * until {@link writeLockEnd} expires.
 * No attempt starts at or past the deadline, even on a subsequent call.
 *
 * `attempt` tries once, given the clock's time: `Some` once it got through,
 * `None` while another holds the lock. `timedOut` is the adapter's own
 * failure, which names the holder when it can. A read that meets a lock waits
 * so; a write takes the lock by {@link takeWriteLock}.
 *
 * Only a store adapter waits for a lock, so the calls that build these are
 * marked pure: a bundle that never waits for one, the page's, drops them.
 */
export const waitForLock = /* @__PURE__ */ Effect.fn("kb.waitForLock")(function* <A, E, E2>(
  attempt: (nowMs: number) => Effect.Effect<Option.Option<A>, E>,
  timedOut: Effect.Effect<never, E2>,
): Effect.fn.Return<A, E | E2> {
  const deadline = yield* writeLockEnd;
  for (;;) {
    const now = yield* Clock.currentTimeMillis;
    if (now >= deadline) return yield* timedOut;
    const got = yield* attempt(now);
    if (Option.isSome(got)) return got.value;
    const remaining = deadline - (yield* Clock.currentTimeMillis);
    if (remaining > 0)
      yield* Effect.sleep(Math.min(remaining, Duration.toMillis(WRITE_LOCK_RETRY)));
  }
});

/** {@link waitForLock} for the write lock, which `attempt` then holds: taking it tells {@link WriteLockTaken}. */
export const takeWriteLock = /* @__PURE__ */ Effect.fn("kb.takeWriteLock")(function* <A, E, E2>(
  attempt: (nowMs: number) => Effect.Effect<Option.Option<A>, E>,
  timedOut: Effect.Effect<never, E2>,
): Effect.fn.Return<A, E | E2> {
  const taken = yield* waitForLock(attempt, timedOut);
  (yield* WriteLockTaken)();
  return taken;
});
