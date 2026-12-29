/**
 * Where a node made with no chosen place goes (DESIGN.md → Provider roles):
 * the page role `ui.capture-target`, whose provider answers the parent's
 * id, or null for the top level. Core owns the role, and its default,
 * {@link topLevelCapture}, answers the top level; a family that replaces
 * it (days, with today's node) is elected over it as any replacement is.
 */
import { Effect } from "effect";
import { CAPTURE_TARGET_ROLE, type CapturePlanner } from "@kb/contracts";
import { domainError } from "@kb/model";
import { Role, Service } from "@kb/plugin";
import { browserHost } from "../host";
import { refNameIn } from "./contextual-ref";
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

/** What `target` answers, refused where that is in Trash: a place kb chooses never is (DESIGN.md → Removal). */
async function askedOf(target: PageCaptureTarget): Promise<string | null> {
  const parent = await target();
  const schema = browserHost().schema();
  if (parent !== null && schema.trashRootOf(parent) !== undefined)
    throw new Refused(`${refNameIn(schema, parent)} is in Trash`);
  return parent;
}

/**
 * The parent a node made with no chosen place goes under now; null is the
 * top level. A refused provider leaves this one capture where core's default
 * puts it, so nothing written is lost to it, and the person is told where it
 * went and why. Rejects when no candidate answered, which only a missing or
 * failing default can cause.
 */
async function captureTarget(): Promise<string | null> {
  try {
    return await callPageRole(CaptureTargetRole, askedOf, CAPTURE_BUDGET_MS);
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
 * make or to bring out of Trash, as a page provider makes its place ready
 * before it answers; the server is given the place as one the call names.
 */
export const pageCapturePlanner: CapturePlanner = () =>
  Effect.tryPromise({
    try: captureTarget,
    catch: (cause) => domainError("internal", `no capture target answered: ${wordsOf(cause)}`),
  }).pipe(Effect.map((parent) => ({ parent, upserts: [] })));
