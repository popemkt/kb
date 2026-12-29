/**
 * The app's updates against a real feed, a real archive and a real directory
 * standing in for the app: what is fetched, what is refused, and what is on
 * disk after the app is replaced or cannot be.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { updatesOf, type Updates } from "../src/index.ts";

let scratch = "";
let bundle = "";
/** What the feed serves, by path; a missing one is a 404. */
let served = new Map<string, Blob | Uint8Array<ArrayBuffer> | ReadableStream | string>();
let requests: string[] = [];
let feed: ReturnType<typeof Bun.serve>;

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "kb-desktop-updates-"));
  bundle = join(scratch, "Applications", "kb.app");
  app(bundle, "old");
  served = new Map();
  requests = [];
  feed = Bun.serve({
    port: 0,
    fetch(req) {
      const { pathname } = new URL(req.url);
      requests.push(pathname);
      const body = served.get(pathname);
      return body === undefined ? new Response("none", { status: 404 }) : new Response(body);
    },
  });
});
afterEach(async () => {
  await feed.stop(true);
  rmSync(scratch, { recursive: true, force: true });
});

/** An app at `at` that says it is `which`, with an executable and a link as a real one has. */
function app(at: string, which: string): void {
  mkdirSync(join(at, "Contents"), { recursive: true });
  writeFileSync(join(at, "Contents", "which"), which);
  writeFileSync(join(at, "Contents", "launcher"), "#!/bin/sh\n");
  chmodSync(join(at, "Contents", "launcher"), 0o755);
  symlinkSync("which", join(at, "Contents", "current"));
}

const which = () => readFileSync(join(bundle, "Contents", "which"), "utf8");
const beside = () => join(scratch, "Applications", ".kb.app.update");

/** Publish build `build` of an app that says it is `v<build>`. */
function publish(build: number, change: { sha256?: string; name?: string } = {}): void {
  const from = mkdtempSync(join(scratch, "publish-"));
  const name = change.name ?? "kb.app";
  app(join(from, name), `v${build}`);
  const archive = join(from, "app.tar.gz");
  expect(Bun.spawnSync(["tar", "-czf", archive, "-C", from, name]).exitCode).toBe(0);
  const bytes = readFileSync(archive);
  const sha256 = change.sha256 ?? new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  served.set("/apps/app.tar.gz", bytes);
  served.set(
    "/apps/desktop.json",
    JSON.stringify({ version: `0.0.${build}`, build, file: "app.tar.gz", sha256 }),
  );
}

/** The updates of the installed app, as a start of build `build` finds them. */
const start = (build = 1): Promise<Updates> =>
  Effect.runPromise(
    updatesOf({ release: { build, feed: `${feed.url.origin}/apps/desktop.json` }, bundle }),
  );
const run = <E>(effect: Effect.Effect<void, E>) => Effect.runPromise(effect);
const refusal = <E extends { readonly message: string }>(effect: Effect.Effect<void, E>) =>
  Effect.runPromise(Effect.flip(effect)).then((err) => err.message);

describe("the app's updates", () => {
  test("a newer build waits beside the app, and replaces it only when asked", async () => {
    publish(2);
    const updates = await start();
    const seen: string[] = [];
    updates.onState(() => seen.push(updates.state()));
    expect(updates.state()).toBe("unknown");
    await run(updates.check);
    expect(seen).toEqual(["fetching", "ready"]);
    expect(which()).toBe("old");

    await run(updates.install);
    expect(which()).toBe("v2");
    expect(statSync(join(bundle, "Contents", "launcher")).mode & 0o111).toBe(0o111);
    expect(readFileSync(join(bundle, "Contents", "current"), "utf8")).toBe("v2");
    // The replaced app is gone once the new one has started.
    expect(readdirSync(beside())).toEqual(["replaced"]);
    expect((await start(2)).state()).toBe("unknown");
    expect(readdirSync(beside())).toEqual([]);
  });

  test("a build fetched by one run is ready in the next, and is not fetched again", async () => {
    publish(2);
    await run((await start()).check);
    requests = [];
    const updates = await start();
    expect(updates.state()).toBe("ready");
    await run(updates.check);
    expect(requests).toEqual(["/apps/desktop.json"]);
    publish(3);
    await run(updates.check);
    expect(readdirSync(beside())).toEqual(["3"]);
    await run(updates.install);
    expect(which()).toBe("v3");
  });

  test("the same build, or an older one, is not an update", async () => {
    for (const build of [5, 4]) {
      publish(build);
      const updates = await start(5);
      await run(updates.check);
      expect(updates.state()).toBe("current");
      await run(updates.install);
      expect(which()).toBe("old");
    }
    expect(requests).toEqual(["/apps/desktop.json", "/apps/desktop.json"]);
  });

  test("a download that is not what the feed names is refused, and nothing of it is kept", async () => {
    publish(2, { sha256: "0".repeat(64) });
    const updates = await start();
    expect(await refusal(updates.check)).toContain("did not arrive as it was published");
    expect(updates.state()).toBe("unknown");
    await run(updates.install);
    expect(which()).toBe("old");
    // An archive that holds something else than this app is no update either.
    publish(3, { name: "other.app" });
    expect(await refusal(updates.check)).toContain("could not be kept");
    expect((await start()).state()).toBe("unknown");
    expect(readdirSync(beside())).toEqual([]);
  });

  test("a newer build that cannot be fetched leaves the one that waits", async () => {
    publish(2);
    const updates = await start();
    await run(updates.check);
    publish(3, { sha256: "0".repeat(64) });
    await refusal(updates.check);
    expect(updates.state()).toBe("ready");
    await run(updates.install);
    expect(which()).toBe("v2");
  });

  test("a feed that is missing or is not a feed is said, and asked again next time", async () => {
    const updates = await start();
    expect(await refusal(updates.check)).toContain("HTTP 404");
    served.set("/apps/desktop.json", "<html>");
    expect(await refusal(updates.check)).toContain("no build");
    publish(2);
    await run(updates.check);
    expect(updates.state()).toBe("ready");
  });

  test("an app that cannot take the new one's place stays where it was", async () => {
    publish(2);
    const updates = await start();
    await run(updates.check);
    rmSync(join(beside(), "2", "kb.app"), { recursive: true });
    expect(await refusal(updates.install)).toContain("could not be put in place");
    expect(which()).toBe("old");
  });

  test("quitting does not wait for a download", async () => {
    publish(2);
    const held = Promise.withResolvers<void>();
    served.set(
      "/apps/app.tar.gz",
      new ReadableStream({
        async start(controller) {
          controller.enqueue(new Uint8Array(8));
          await held.promise;
          controller.close();
        },
      }),
    );
    const updates = await start();
    const checking = refusal(updates.check);
    while (updates.state() !== "fetching") await Bun.sleep(5);
    await run(updates.install);
    expect(which()).toBe("old");
    held.resolve();
    await checking;
  });

  test("a build nobody published asks no feed and touches nothing", async () => {
    const updates = await Effect.runPromise(updatesOf({ release: null, bundle }));
    expect(updates.state()).toBe("unpublished");
    await run(updates.check);
    await run(updates.install);
    expect(requests).toEqual([]);
    expect(existsSync(beside())).toBe(false);
  });
});
