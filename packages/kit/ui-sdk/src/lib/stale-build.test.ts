import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";
import { WIRE_PROTOCOL } from "@kb/contracts";
import { RetryableError } from "./kept-load";
import {
  type BuildEnv,
  type ReloadState,
  askForChunk,
  browserBuildEnv,
  followServerProtocol,
  isMissingChunk,
  missingChunk,
  onServerBack,
  reloadNow,
  watchForNewBuild,
} from "./stale-build.ts";

const missing = (url = "https://kb/static/composer-page-CSoHrcCV.js") =>
  new TypeError(`Failed to fetch dynamically imported module: ${url}`);

/** Vite's event for a dynamic import, or a stylesheet of one, that failed. */
const preloadError = (payload: unknown) =>
  Object.assign(new Event("vite:preloadError", { cancelable: true }), { payload });

/**
 * A tab: its build, its session storage (kept across its reloads), what it
 * did, in order, and the moment it becomes idle, which the test decides.
 */
function tab(build: string | null, storage = new Map<string, string>()) {
  const did: string[] = [];
  const announced: ReloadState[] = [];
  const idle = Promise.withResolvers<void>();
  /** Whether the server answers, and who hears that it is back. */
  const server = { up: true, back: new Set<() => void>() };
  const env: BuildEnv = {
    build,
    storage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => void storage.set(key, value),
    },
    reload: () => did.push("reload"),
    idle: () => idle.promise,
    away: () => !server.up,
    reachable: () => Promise.resolve(server.up),
    onReachable: (back) => {
      server.back.add(back);
      return () => void server.back.delete(back);
    },
    carry: () => did.push("carry"),
    announce: (state) => announced.push(state),
  };
  const stop = watchForNewBuild(new EventTarget(), env);
  /** The server goes away, or comes back and the page meets it. */
  const serve = (up: boolean): void => {
    server.up = up;
    if (up) for (const back of server.back) back();
  };
  return { env, storage, did, announced, becomeIdle: () => idle.resolve(), serve, stop };
}

/** Let the idle promise's continuation run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the protocol the server says it speaks", () => {
  it("is followed as it is when it is this page's, whatever build the server serves now", async () => {
    const t = tab("/static/index-h1.js");
    followServerProtocol(WIRE_PROTOCOL, t.env);
    t.becomeIdle();
    await settle();
    expect(t.did).toEqual([]);
    expect(t.announced).toEqual([]);
    t.stop();
  });

  it.each([WIRE_PROTOCOL - 1, WIRE_PROTOCOL + 1])(
    "reloads into protocol %i when idle, carrying the page state",
    async (served) => {
      const t = tab("/static/index-h2.js");
      followServerProtocol(served, t.env);
      expect(t.announced).toEqual(["waiting"]);
      await settle();
      expect(t.did).toEqual([]);

      t.becomeIdle();
      await settle();
      expect(t.did).toEqual(["carry", "reload"]);
      expect(t.announced).toEqual(["waiting", "reloading"]);
      t.stop();
    },
  );

  it("reloads forward and back when the runtime is shared but the app entry changes", async () => {
    const dom = new Window();
    vi.stubGlobal("document", dom.document);
    vi.stubGlobal("sessionStorage", dom.sessionStorage);
    const storage = new Map<string, string>();
    try {
      for (const [app, protocol] of [
        ["old", WIRE_PROTOCOL + 1],
        ["new", WIRE_PROTOCOL - 1],
      ] as const) {
        document.head.innerHTML = `
          <script type="module" src="/static/rolldown-runtime-shared.js"></script>
          <script type="module" src="/static/libraries-shared.js"></script>
          <script type="module" src="/static/kb-${app}.js"></script>`;
        const t = tab(browserBuildEnv().build, storage);
        followServerProtocol(protocol, t.env);
        t.becomeIdle();
        await settle();
        t.stop();
        expect(t.did).toEqual(["carry", "reload"]);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("asks the person instead when a reload landed on this same build", async () => {
    const old = tab("/static/index-h3.js");
    followServerProtocol(WIRE_PROTOCOL + 1, old.env);
    old.becomeIdle();
    await settle();
    old.stop();

    // The reload came back to the same page (a cache, a proxy): asked, not looped.
    vi.resetModules();
    const reloaded = await import("./stale-build");
    const again = tab("/static/index-h3.js", old.storage);
    reloaded.watchForNewBuild(new EventTarget(), again.env);
    reloaded.followServerProtocol(WIRE_PROTOCOL + 1, again.env);
    again.becomeIdle();
    await settle();
    expect(again.did).toEqual([]);
    expect(again.announced).toEqual(["stuck"]);
    // The person's own reload goes, as asked.
    reloaded.reloadNow(again.env);
    expect(again.did).toEqual(["carry", "reload"]);
  });

  it("asks nothing when the server names none, or on the dev server", async () => {
    const t = tab("/static/index-h5.js");
    followServerProtocol(undefined, t.env);
    const dev = tab(null);
    followServerProtocol(WIRE_PROTOCOL + 1, dev.env);
    expect(await missingChunk(missing(), dev.env)).toBe("failed");
    t.becomeIdle();
    dev.becomeIdle();
    await settle();
    expect([...t.did, ...dev.did, ...t.announced, ...dev.announced]).toEqual([]);
  });
});

describe("a chunk that did not arrive", () => {
  it("is known in each browser's words, through a retryable load's cause", () => {
    expect(isMissingChunk(missing())).toBe(true);
    expect(isMissingChunk(new TypeError("error loading dynamically imported module: x"))).toBe(
      true,
    );
    expect(isMissingChunk(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isMissingChunk(new Error("Unable to preload CSS for /static/a.css"))).toBe(true);
    expect(isMissingChunk(new RetryableError(missing(), () => {}))).toBe(true);
    expect(isMissingChunk(new Error("webgl kaboom"))).toBe(false);
    expect(isMissingChunk("Failed to fetch dynamically imported module")).toBe(false);
  });

  it("reloads once the page is idle, and shares one reload with the protocol and every other failure", async () => {
    const t = tab("/static/index-h6.js");
    expect(await missingChunk(missing(), t.env)).toBe("updating");
    expect(await missingChunk(missing("https://kb/static/graph-page-x.js"), t.env)).toBe(
      "updating",
    );
    followServerProtocol(WIRE_PROTOCOL + 1, t.env);
    expect(t.announced).toEqual(["waiting"]);
    t.becomeIdle();
    await settle();
    expect(t.did).toEqual(["carry", "reload"]);
    t.stop();
  });

  it("leaves any other failure alone", async () => {
    const t = tab("/static/index-a.js");
    expect(await missingChunk(new Error("webgl kaboom"), t.env)).toBe("failed");
    expect(t.announced).toEqual([]);
    t.stop();
  });

  it("asks the person when storage refuses, since a reload it cannot record could loop", async () => {
    const t = tab("/static/index-b.js");
    const refusing: BuildEnv = {
      ...t.env,
      storage: {
        getItem: () => {
          throw new Error("SecurityError");
        },
        setItem: () => {},
      },
    };
    watchForNewBuild(new EventTarget(), refusing);
    expect(await missingChunk(missing(), refusing)).toBe("failed");
    expect(t.announced).toEqual(["stuck"]);
  });

  it("asks the person when storage reads but will not keep the record, once", async () => {
    const t = tab("/static/index-f.js");
    const full: BuildEnv = {
      ...t.env,
      storage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      },
    };
    watchForNewBuild(new EventTarget(), full);
    expect(await missingChunk(missing(), full)).toBe("updating");
    t.becomeIdle();
    await settle();
    expect(t.did).toEqual([]);
    expect(t.announced).toEqual(["waiting", "stuck"]);
    // Asked once: a later need neither reloads nor asks again.
    followServerProtocol(WIRE_PROTOCOL + 1, full);
    expect(await missingChunk(missing(), full)).toBe("failed");
    await settle();
    expect(t.did).toEqual([]);
    expect(t.announced).toEqual(["waiting", "stuck"]);
  });

  it("is heard from Vite's failed preload, until unsubscribed", async () => {
    const target = new EventTarget();
    const t = tab("/static/index-c.js");
    const stop = watchForNewBuild(target, t.env);
    t.becomeIdle();

    target.dispatchEvent(preloadError(new Error("webgl kaboom")));
    await settle();
    expect(t.did).toEqual([]);
    const event = preloadError(missing());
    target.dispatchEvent(event);
    await settle();
    expect(t.did).toEqual(["carry", "reload"]);
    // The failure still reaches its import, which the boundary shows as an update.
    expect(event.defaultPrevented).toBe(false);

    stop();
    const unwatched = tab("/static/index-d.js");
    unwatched.stop();
    unwatched.becomeIdle();
    target.dispatchEvent(preloadError(missing()));
    await settle();
    expect(unwatched.did).toEqual([]);
  });
});

describe("a chunk asked of a server that is away", () => {
  it("says so, and neither announces an update nor reloads, however long the page is idle", async () => {
    const t = tab("/static/index-g.js");
    t.serve(false);
    t.becomeIdle();
    expect(await missingChunk(missing(), t.env)).toBe("unreachable");
    await settle();
    expect(t.did).toEqual([]);
    expect(t.announced).toEqual([]);
    expect(t.storage.size).toBe(0);

    // Back, with the chunk still missing: now it is of an older build.
    t.serve(true);
    expect(await missingChunk(missing(), t.env)).toBe("updating");
    expect(t.announced[0]).toBe("waiting");
    t.stop();
  });

  it("tells whoever waits each time the server is back, until they stop", () => {
    const t = tab("/static/index-i.js");
    let told = 0;
    const stop = onServerBack(() => void told++);
    t.serve(false);
    expect(told).toBe(0);
    t.serve(true);
    expect(told).toBe(1);
    stop();
    t.serve(true);
    expect(told).toBe(1);
    t.stop();
  });

  it("does not ask an away server for a chunk, since the browser would keep the failure", async () => {
    const t = tab("/static/index-j.js");
    let asked = 0;
    const load = () => {
      asked += 1;
      return Promise.resolve("chunk");
    };
    await expect(askForChunk(load)).resolves.toBe("chunk");
    t.serve(false);
    const failure = await askForChunk(load).catch((error: unknown) => error);
    expect(asked).toBe(1);
    // The view it was for waits, however soon the server answers again.
    t.serve(true);
    expect(isMissingChunk(failure)).toBe(true);
    expect(await missingChunk(new RetryableError(failure, () => {}), t.env)).toBe("unreachable");
    await expect(askForChunk(load)).resolves.toBe("chunk");
    expect(t.announced).toEqual([]);
    t.stop();
  });
});

describe("reloading now", () => {
  it("records the build it leaves, so landing on it again asks the person", () => {
    const t = tab("/static/index-e.js");
    reloadNow(t.env);
    expect(t.storage.get("kb.reloaded-for-build")).toBe("/static/index-e.js");
    t.stop();
  });
});
