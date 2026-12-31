/**
 * A tab that outlived its build (DESIGN-UI.md → Delivery, "A tab outlives
 * its build"). A release replaces `ui/dist`, and the server keeps serving
 * the chunks of the builds before it, so a tab of an earlier build keeps
 * working. It reloads only when it cannot: the server speaks another wire
 * protocol, or a chunk it asks for is gone even so. This module alone
 * decides when the tab goes to the new build.
 *
 * - **The rule: the server says which protocol it speaks.** Every
 *   connection's `hello` names it ({@link followServerProtocol}). A tab of
 *   another protocol reloads.
 * - **The fallback: a chunk that did not arrive.** Vite's
 *   `vite:preloadError`, which every dynamic import of the bundle raises
 *   ({@link watchForNewBuild}), and a view's error boundary, which asks
 *   ({@link missingChunk}) before it shows a crash. It is a sign of a new
 *   build only when the server answers (`reachable`): while it does not,
 *   no chunk arrives, and the view waits for the server instead.
 *
 * Either way the reload waits until the page is idle — nothing it holds
 * would be lost, and the server is there to load it again — and the page
 * writes down what it comes back to (the route, where each pane is
 * scrolled, the caret) before it goes, saying so meanwhile (`announce`).
 * What idle, reachable, carrying and announcing mean is the shell's to say;
 * this module only orders them.
 *
 * Both reload through one guard: once per build. The app entry may come
 * after a shared runtime, so all module URLs in the page's `index.html`
 * identify the build together, in order. The tab's session
 * storage records the build it reloaded for, so a reload that lands on the
 * same build asks the person instead of reloading again (`stuck`). A reload
 * goes by itself only once that record is kept; storage that will not keep
 * it asks the person too. A page that is no build (the dev server's)
 * follows none.
 */
import { WIRE_PROTOCOL } from "@kb/contracts";

/**
 * Where a reload the page needs stands: none needed, `waiting` for the page
 * to be idle, `reloading`, or `stuck` — reloading again would land on this
 * same build, so the person is asked.
 */
export type ReloadState = "none" | "waiting" | "reloading" | "stuck";

/** What reloading for a new build reads and does; the page's, once the shell installs it. */
export interface BuildEnv {
  /** The build this page was served by; null for a page that is no build. */
  readonly build: string | null;
  readonly storage: Pick<Storage, "getItem" | "setItem">;
  readonly reload: () => void;
  /** Resolves once a reload would lose nothing the page holds and would land: the server answers. */
  readonly idle: () => Promise<void>;
  /** Whether the page has lost the server, as its live connection knows without asking. */
  readonly away: () => boolean;
  /** Whether the server answers the page now; an answer that is late is none. */
  readonly reachable: () => Promise<boolean>;
  /** Hear each time the page meets the server again; returns the unsubscribe. */
  readonly onReachable: (back: () => void) => () => void;
  /** Write down what the page comes back to after the reload. */
  readonly carry: () => void;
  /** Tell the person where a reload stands. */
  readonly announce: (state: ReloadState) => void;
}

const RELOADED_FOR = "kb.reloaded-for-build";

/**
 * What this page decided for its build, which every later need joins: to
 * reload once idle, or that the person is asked (`stuck`).
 */
let decided: { readonly build: string; readonly stuck: boolean } | null = null;

/** Each browser's words for a module, or a chunk's stylesheet, that did not arrive. */
const CHUNK_MISSING = [
  "Failed to fetch dynamically imported module", // Chromium
  "error loading dynamically imported module", // Firefox
  "Importing a module script failed", // WebKit
  "Unable to preload CSS", // Vite's preload of a chunk's stylesheet
];

/** A chunk that was not asked for, since the server is away ({@link askForChunk}). */
class ServerAway extends Error {
  constructor() {
    super("kb is not reachable");
    this.name = "ServerAway";
  }
}

/** Whether `error`, or anything it was caused by, is one of `found`. */
function causedBy(error: unknown, found: (at: Error) => boolean): boolean {
  for (let at = error, depth = 0; at instanceof Error && depth < 8; at = at.cause, depth++)
    if (found(at)) return true;
  return false;
}

/** Whether `error`, or anything it was caused by, is a chunk that did not arrive. */
export function isMissingChunk(error: unknown): boolean {
  return causedBy(
    error,
    (at) => at instanceof ServerAway || CHUNK_MISSING.some((words) => at.message.includes(words)),
  );
}

/** No built page (a test, the dev server's page): nothing to follow, nothing to reload. */
const NO_PAGE: BuildEnv = {
  build: null,
  storage: { getItem: () => null, setItem: () => {} },
  reload: () => {},
  idle: () => Promise.resolve(),
  away: () => false,
  reachable: () => Promise.resolve(true),
  onReachable: () => () => {},
  carry: () => {},
  announce: () => {},
};

// off-graph: fine — the tab's note of the build it last reloaded for, so a stale tab reloads once and not in a loop
/**
 * The page's own build as `index.html` names it,
 * reloaded at once with nothing carried: what the shell builds its own on.
 */
export function browserBuildEnv(): BuildEnv {
  const modules = Array.from(
    document.querySelectorAll<HTMLScriptElement>('script[type="module"][src]'),
    (script) => script.getAttribute("src"),
  );
  return {
    ...NO_PAGE,
    build: modules.length === 0 ? null : JSON.stringify(modules),
    storage: sessionStorage,
    reload: () => location.reload(),
  };
}

/** The page whose build is followed: none until the shell of a built page installs it. */
let page: BuildEnv = NO_PAGE;

/**
 * Record in the tab's session storage that it reloads for `build`; true only
 * when storage kept it, read back. Without the record, a reload that lands
 * on the same build would reload again.
 */
function recordReload(env: BuildEnv, build: string): boolean {
  try {
    env.storage.setItem(RELOADED_FOR, build);
    return env.storage.getItem(RELOADED_FOR) === build;
  } catch {
    return false;
  }
}

function go(env: BuildEnv): void {
  env.announce("reloading");
  env.carry();
  env.reload();
}

/** Go now, as the person asked: recorded when storage allows, gone either way. */
export function reloadNow(env: BuildEnv = page): void {
  if (env.build !== null) recordReload(env, env.build);
  go(env);
}

/** Leave the reload to the person: reloading by itself could loop. */
function askPerson(env: BuildEnv, build: string): void {
  decided = { build, stuck: true };
  env.announce("stuck");
}

/**
 * The one guard: reload once the page is idle, unless this build was
 * reloaded for already, or storage cannot record that it is — then the
 * person is asked. True while a reload is under way.
 */
function reloadWhenIdle(env: BuildEnv): boolean {
  const { build } = env;
  if (build === null) return false;
  if (decided?.build === build) return !decided.stuck;
  let reloadedFor: string | null = null;
  try {
    reloadedFor = env.storage.getItem(RELOADED_FOR);
  } catch {
    // Storage refused (private mode): unrecorded, a reload could loop.
    askPerson(env, build);
    return false;
  }
  if (reloadedFor === build) {
    askPerson(env, build);
    return false;
  }
  decided = { build, stuck: false };
  env.announce("waiting");
  void env.idle().then(() => {
    if (decided?.build !== build || decided.stuck || page !== env) return;
    if (recordReload(env, build)) go(env);
    else askPerson(env, build);
  });
  return true;
}

/**
 * What the tab does about the protocol a connection's `hello` names: a
 * server of this page's protocol, whatever its build, is followed as it is;
 * one of another protocol is reloaded into once the page is idle.
 */
export function followServerProtocol(served: number | undefined, env: BuildEnv = page): void {
  if (served === undefined || env.build === null || served === WIRE_PROTOCOL) return;
  reloadWhenIdle(env);
}

/**
 * What a chunk that did not arrive says: the server does not answer
 * (`unreachable`), so the view opens once it does; its build is gone
 * (`updating`), so the page reloads into the new one; or neither
 * (`failed`), so the failure is shown as one.
 */
export type MissingChunk = "unreachable" | "updating" | "failed";

/**
 * Reads the failure `error` when it is a missing chunk, and reloads the
 * page once it is idle when the server answers and this build has not been
 * reloaded for yet.
 */
export async function missingChunk(error: unknown, env: BuildEnv = page): Promise<MissingChunk> {
  if (!isMissingChunk(error)) return "failed";
  const away = causedBy(error, (at) => at instanceof ServerAway);
  if (away || !(await env.reachable())) return "unreachable";
  return reloadWhenIdle(env) ? "updating" : "failed";
}

/**
 * Load a chunk with `load`, its dynamic import, unless the page has lost the
 * server: then it fails without asking. A browser may keep a module that did
 * not arrive as failed for as long as the page lives (Chromium does), so one
 * asked of a server that is away could not be had by asking again.
 */
export async function askForChunk<T>(load: () => Promise<T>): Promise<T> {
  if (page.away() && !(await page.reachable())) throw new ServerAway();
  return load();
}

/** Hear each time the page meets the server again (`BuildEnv.onReachable`); returns the unsubscribe. */
export function onServerBack(back: () => void): () => void {
  return page.onReachable(back);
}

/**
 * Follow this page's build: what the shell of a built page installs, once.
 * From then on a hello and a view's boundary decide for `env`, and Vite's
 * failed preloads on `target` reload for it. Returns the uninstall. A
 * preload's failure still reaches its import: a page waiting on it sees why
 * it did not arrive, and its boundary says what comes next.
 */
export function watchForNewBuild(
  target: Pick<Window, "addEventListener" | "removeEventListener"> = window,
  env: BuildEnv = browserBuildEnv(),
): () => void {
  page = env;
  decided = null;
  const onPreloadError = (event: Event): void => {
    void missingChunk((event as Event & { payload?: unknown }).payload, env);
  };
  target.addEventListener("vite:preloadError", onPreloadError);
  return () => {
    target.removeEventListener("vite:preloadError", onPreloadError);
    if (page === env) page = NO_PAGE;
  };
}
