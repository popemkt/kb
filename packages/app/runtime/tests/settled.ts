import { Effect } from "effect";
import { TestClock } from "effect/testing";

/**
 * Run `effect` far enough on that every file the test wrote has stood still
 * long enough for kb to know it by where it stands, so what is under test is
 * what a session keeps, not what it reads again.
 */
export const settled = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    TestClock.setTime(new Date("2100-01-01").getTime()).pipe(
      Effect.andThen(effect),
      Effect.provide(TestClock.layer()),
    ),
  );
