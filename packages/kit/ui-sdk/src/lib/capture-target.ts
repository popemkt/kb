/**
 * Where a node made with no chosen place goes (DESIGN.md → Provider roles):
 * the page role `ui.capture-target`, whose provider answers the parent's
 * id, or null for the top level. Core owns the role, and its default,
 * {@link topLevelCapture}, answers the top level; a family that replaces
 * it (days, with today's node) is elected over it as any replacement is.
 */
import { Effect } from "effect";
import { CAPTURE_TARGET_ROLE, type CapturePlanner } from "@kb/contracts";
import { domainError, trashRootOf } from "@kb/model";
import { Role, Service } from "@kb/plugin";
import { callPageRole, Refused } from "./plugins.ts";
import { toast, wordsOf } from "./toast.ts";

/** The parent a capture goes under, or null for the top level. */
export type PageCaptureTarget = () => Promise<string | null>;

/** The page kernel's key of `ui.capture-target`; the registry's is `CapturePlannerService` in `@kb/contracts`. */
export const CaptureTargetService = Service<PageCaptureTarget>()(CAPTURE_TARGET_ROLE.role, {
  ...CAPTURE_TARGET_ROLE.spec,
  kernel: "page",
});

const CaptureTargetRole = Role(CaptureTargetService);

/** Core's answer, the role's default: a capture goes to the top level. */
export const topLevelCapture: PageCaptureTarget = () => Promise.resolve(null);

/** How long the elected provider may take before the next candidate answers. */
const CAPTURE_BUDGET_MS = 5_000;

/**
 * The parent a node made with no chosen place goes under now; null is the
 * top level. A refused provider leaves this one capture where core's default
 * puts it, so nothing written is lost to it, and the person is told where it
 * went and why. Rejects when no candidate answered, which only a missing or
 * failing default can cause.
 */
async function captureTarget(): Promise<string | null> {
  try {
    return await callPageRole(CaptureTargetRole, (target) => target(), CAPTURE_BUDGET_MS);
  } catch (cause) {
    if (!(cause instanceof Refused)) throw cause;
    toast(`Added at the top level, as its usual place did not open: ${cause.message}`);
    return topLevelCapture();
  }
}

/**
 * The place a person's capture goes, as {@link captureTarget} answers it, or
 * null when nothing answered, which the person is told here: what they asked
 * for is not written.
 */
export async function capturePlace(): Promise<{ readonly parent: string | null } | null> {
  try {
    return { parent: await captureTarget() };
  } catch {
    toast("Nothing answered where a new node goes, so nothing was written");
    return null;
  }
}

/**
 * The page's capture target as an action handler on this page asks it
 * (`CaptureTarget`): a `node.add` with no parent, run in the tab, lands
 * where the page's own captures do, in the page's day. Nothing is left to
 * make, as a page provider makes its place before it answers. The server is
 * given the place as one the call names, and takes it as named, so a place in
 * Trash is not answered: the node goes to the top level.
 * GAP [[01MAW5WW1X3MZA0XBHC9WVSQGX]] It should bring the place out of Trash.
 */
export const pageCapturePlanner: CapturePlanner = (stored) =>
  Effect.tryPromise({
    try: captureTarget,
    catch: (cause) => domainError("internal", `no capture target answered: ${wordsOf(cause)}`),
  }).pipe(
    Effect.map((parent) => {
      const inTrash = parent !== null && trashRootOf(stored, parent) !== undefined;
      return { parent: inTrash ? null : parent, upserts: [] };
    }),
  );
