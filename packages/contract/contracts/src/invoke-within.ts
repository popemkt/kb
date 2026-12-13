/**
 * Calls a family's server code makes while one of its own calls runs
 * (DESIGN.md → Core boundary & extensions → Extension SDK): what
 * `kb-ext-sdk` serves a repository extension as `invokeAction` and
 * `actionAvailable`, over the same invoke core a bundled family reaches
 * through `CoreInvoke`. Neither takes a scope or a caller from its author:
 * the call is made as the running call's caller (`callWithin`), and at the
 * running call's scope (`RunningCall.scope`): a read action reaches only
 * reads, and so does a guard or interceptor deciding about any call, since
 * the call it decides about is not yet allowed. A call needing approval has
 * it only when the running call does.
 */
import { Effect } from "effect";
import { CoreInvoke, failed, type ActionReceipt } from "./actions.ts";
import { CurrentCall, availableIn, decidedActions } from "./approval.ts";

/**
 * Invoke the action `id` with `input` as a call made inside the running
 * one: its caller's, at its scope. Its receipt says how it went; a
 * refusal is a failed receipt, never an error. Outside a running call (at
 * `apply`, in a reaction, which has `kb.invoke` of its own), or on a host
 * with no invoke core under the running code, it fails, naming why.
 */
export const invokeAction = Effect.fn("kb.ext.invokeAction")(function* (
  id: string,
  input: Readonly<Record<string, unknown>>,
): Effect.fn.Return<ActionReceipt> {
  const running = yield* CurrentCall;
  if (running === null) {
    return failed(id, "forbidden", `${id} is invoked while no call runs: invoke it from an action`);
  }
  const core = yield* CoreInvoke;
  if (core === null) {
    return failed(id, "internal", `${id}: this host has no invoke core under the running call`);
  }
  return yield* core({ id, input }, running.scope);
});

/**
 * Whether `id` is available to the running call (`availableIn`): what
 * `kb.manifest` lists for its caller, asked as a read inside it, at the
 * scope `invokeAction` would call it at. False outside a running call, or
 * when the manifest cannot be read.
 */
export const actionAvailable = Effect.fn("kb.ext.actionAvailable")(function* (
  id: string,
): Effect.fn.Return<boolean> {
  const running = yield* CurrentCall;
  if (running === null) return false;
  const core = yield* CoreInvoke;
  if (core === null) return false;
  const manifest = yield* core({ id: "kb.manifest", input: {} }, "read");
  return availableIn(decidedActions(manifest), id, running.invocation, running.scope);
});
