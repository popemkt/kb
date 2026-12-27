/**
 * Where a page that loads at the root opens (DESIGN.md → Provider roles;
 * DESIGN-UI.md → Days): the page role `ui.landing`, whose provider answers
 * the node to open, or null to stay home. Core owns it and stays home
 * ({@link stayHome}); a family that replaces it (days, with today) is
 * elected over it, and an extension's page half joins the election through
 * {@link provideLanding}. The shell watches a page from the start of its
 * load and asks once ({@link landOnce}), before it first draws the
 * workspace, waiting at most its budget, so a page that opens elsewhere
 * never shows the root on the way; a person who leaves while it loads, a
 * family switched on later, or a plugin reloaded, is never moved by it.
 */
import { LANDING_ROLE } from "@kb/contracts";
import { Role, Service, type PluginContext } from "@kb/plugin";
import { nodePath } from "@kb/views";
import { callPageRole } from "./plugins.ts";
import { getPath, replacePath, subscribePath } from "./router";
import { toast, wordsOf } from "./toast";

/** The node a page that loads at the root opens on, or null to stay home. */
export type Landing = () => Promise<string | null>;

export const LandingService = Service<Landing>()(LANDING_ROLE.role, LANDING_ROLE.spec);

const LandingRole = Role(LandingService);

/** Core's answer, the role's default: the page stays home. */
export const stayHome: Landing = () => Promise.resolve(null);

/**
 * Answer where a page that loads at the root opens, as a candidate for the
 * `ui.landing` role. A family's page half calls it in its `apply`; the one
 * elected among the candidates (its manifest's `replaces` claim and
 * priority, DESIGN.md → Provider roles) is the one the shell asks.
 */
export function provideLanding(ctx: PluginContext, landing: Landing) {
  return ctx.provide(LandingService, landing);
}

/**
 * How long the page waits for where it opens, all told: long enough for
 * days to make today's node and for the live connection to bring it, and
 * short enough that a landing which never answers (a connection that never
 * delivers) cannot hold the workspace. It is one deadline over the whole
 * election, not a budget per candidate: the role runner retries the next
 * candidate after a fault, and a fresh budget each would let two stalled
 * candidates hold the first paint twice as long.
 */
const LANDING_BUDGET_MS = 4000;

/** Whether the page stands at the root with nothing in its URL. */
function atRoot(): boolean {
  return getPath() === "/" && (typeof window === "undefined" || window.location.search === "");
}

/** Settles once the page has opened where it lands. */
type Land = () => Promise<void>;

/**
 * Watch a page from the start of its load, and answer what lands it. Called,
 * that asks the landing role where the page opens and goes there, if the
 * page loaded at the root and has not left it since: Home, pressed while a
 * page still loads somewhere else, opens Home. It settles at the answer, at
 * the deadline ({@link LANDING_BUDGET_MS} from the asking), or as soon as
 * the page moves: a person who leaves while it is asked stays where they
 * went, and a shell that waits on it to draw stops waiting. Leaving ends the
 * wait, not the deadline, which still bounds the call left behind. The
 * landing's own move replaces the root's history entry, so Back leaves the
 * page rather than returning to a root that would land again. A provider
 * that fails, or has not answered by the deadline, fails its call: the role
 * faults it (for this role only, so its family's other roles stand), the
 * page stays home, and the person is told why, since they expected to land
 * elsewhere. It asks once, however often it is called: a second caller (a
 * load retried, a render run twice) settles with the first asking, and never
 * draws early.
 */
export function watchLanding(): Land {
  const left = Promise.withResolvers<"left">();
  let standing = true;
  const look = () => {
    if (getPath() === "/") return;
    standing = false;
    left.resolve("left");
  };
  look();
  const stop = subscribePath(look);
  const settle = async () => {
    if (standing && atRoot()) await land(left.promise);
    stop();
  };
  let settled: Promise<void> | null = null;
  return () => (settled ??= settle());
}

async function land(left: Promise<"left">): Promise<void> {
  const late = Promise.withResolvers<never>();
  // Raced, never awaited alone: no candidate may leave it unheard.
  late.promise.catch(() => undefined);
  const deadline = setTimeout(
    () => late.reject(new Error("the landing did not answer in time")),
    LANDING_BUDGET_MS,
  );
  const failures: unknown[] = [];
  // Every candidate the election asks races the one deadline.
  const ask = (landing: Landing) =>
    Promise.race([landing(), late.promise]).catch((cause: unknown) => {
      failures.push(cause);
      throw cause;
    });
  const answer = callPageRole(LandingRole, ask, NO_CANDIDATE_BUDGET)
    .catch(() => null)
    .finally(() => clearTimeout(deadline));
  const id = await Promise.race([answer, left]);
  if (id === "left" || !atRoot()) return;
  if (id !== null) replacePath(nodePath(id));
  else if (failures.length > 0) toast(`Stayed home: ${wordsOf(failures[0])}`);
}

/** The role runner's budget per candidate: none, since the one deadline bounds them all. */
const NO_CANDIDATE_BUDGET = Number.POSITIVE_INFINITY;

/** What lands this page load, once it has started. */
let ofThisLoad: Land | null = null;

/** {@link watchLanding}, of this page's one load: the shell calls it as the load starts, or is tried again. */
export function landOnce(): Land {
  ofThisLoad ??= watchLanding();
  return ofThisLoad;
}
