/** POST /api/action — the receipt and, on success, the rev it committed at (protocol.ts). */

import {
  ActionResponseSchema,
  envelopeOf,
  type ActionReceipt,
  type ActionRequest,
  type ActionResponse,
} from "@kb/contracts";
import { MAY_BE_DONE, reach, Unreached } from "@/api/reach";
import { inTabSession } from "@/api/tab-session";

export type { ActionRequest, ActionResponse };

export type PostActionFn = (invocation: ActionRequest) => Promise<ActionResponse>;

let postActionImpl: PostActionFn = defaultPostAction;

/**
 * A receipt cut short on its way is no answer ({@link Unreached}), as none
 * at all is: the server ran the call, and what became of it did not arrive.
 */
async function defaultPostAction(invocation: ActionRequest): Promise<ActionResponse> {
  const res = await reach("/api/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(envelopeOf(invocation)),
  });
  const json: unknown = await res.json().catch((cause: unknown) => {
    if (res.ok) throw new Unreached(cause, MAY_BE_DONE);
    return null;
  });
  const parsed = ActionResponseSchema.safeParse(json);
  if (parsed.success) return parsed.data;
  return {
    status: "failed",
    id: invocation.id,
    code: "internal",
    message: `POST /api/action → ${res.status}`,
  };
}

/** Inject a mock for tests. */
export function setPostAction(fn: PostActionFn | null): void {
  postActionImpl = fn ?? defaultPostAction;
}

/**
 * Send one invocation's envelope to the server, which says who makes it
 * from the request it arrives on (DESIGN.md → Surfaces → Who the person is),
 * made in this tab's session unless it names another.
 */
export function postAction(invocation: ActionRequest): Promise<ActionResponse> {
  return postActionImpl(inTabSession(invocation));
}

/** Best-effort diagnostics for a write refused before it reached the server. */
export function reportLocalFailure(
  invocation: ActionRequest,
  receipt: Extract<ActionReceipt, { status: "failed" }>,
): void {
  void Promise.resolve()
    .then(() =>
      fetch("/api/client-failure", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invocation: envelopeOf(inTabSession(invocation)), receipt }),
      }),
    )
    .catch(() => undefined);
}
