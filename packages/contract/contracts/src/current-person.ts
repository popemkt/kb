/**
 * Who the running call is made for (DESIGN.md → Surfaces → Who the person
 * is): what `kb-ext-sdk` serves a repository extension as `currentPerson`,
 * read from the call the invoke core runs (`CurrentCall`), as a guard reads
 * it from the call it is asked about (`GuardCall.invocation.person`). The
 * person is the call's, stamped by the surface it arrived on (`onWire`) and
 * kept by every call made inside it (`callWithin`), so code cannot choose
 * whom it acts for.
 */
import { Effect } from "effect";
import { CurrentCall } from "./approval.ts";
import type { Person } from "./person.ts";

/**
 * The person the running call is made for, or null when nobody is known
 * behind it (the CLI, MCP, a reaction) or no call runs (at `apply`).
 */
export const currentPerson = Effect.fn("kb.ext.currentPerson")(
  function* (): Effect.fn.Return<Person | null> {
    const running = yield* CurrentCall;
    return running?.invocation.person ?? null;
  },
);
