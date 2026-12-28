/**
 * The app's own updates. Main's newest build of the app is published at a
 * fixed address, its feed (`bin/app-release`). This follows it: a newer
 * build is fetched, checked against the feed's digest and unpacked beside
 * the app before anyone is asked, so what is left for the moment the app is
 * replaced is a rename. Nothing is replaced while the app runs its stores;
 * `app.ts` decides when.
 *
 * What is waiting is read from the disk each time: a directory named by its
 * build, there only once it is whole. So a build fetched by one run of the
 * app is put in place by the next, and nothing else is remembered.
 */
import { Context, Effect, Layer, Option, Schema, Semaphore, Stream, type Duration } from "effect";
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { AppInstall } from "./services.ts";

/** The app as it is installed. */
export interface Installed {
  /**
   * The published build this is, and the address of its feed; null for an
   * app built on this machine, which follows no feed.
   */
  readonly release: { readonly build: number; readonly feed: string } | null;
  /** The app on disk: the `.app` on macOS, its directory on Linux. */
  readonly bundle: string;
}

/** What the feed answers (`bin/app-release publish`). `file` is beside the feed. */
const FeedSchema = Schema.Struct({
  version: Schema.String,
  build: Schema.Int,
  file: Schema.String,
  sha256: Schema.String,
});
const decodeFeed = Schema.decodeUnknownOption(FeedSchema);

/** Why the app could not be updated, in words a person reads. */
export class UpdateError extends Schema.TaggedError<UpdateError>()("kb.desktop/UpdateError", {
  message: Schema.String,
}) {}

/**
 * Where the app stands against its feed: `unpublished` follows none,
 * `unknown` has not heard from it yet, and `ready` has a newer build waiting
 * to be put in place.
 */
export type UpdateState = "unpublished" | "unknown" | "fetching" | "current" | "ready";

export interface Updates {
  readonly state: () => UpdateState;
  /** Hear each change of {@link state}. */
  readonly onState: (listener: () => void) => void;
  /** Ask the feed, and fetch a newer build when it has one. */
  readonly check: Effect.Effect<void, UpdateError>;
  /**
   * Put the waiting build in the app's place, if one waits and no newer one
   * is being fetched: this is asked while the app quits, which a download
   * never holds up. The app that was there is kept beside it until the next
   * start, and is put back when the new one cannot take its place.
   */
  readonly install: Effect.Effect<void, UpdateError>;
}

/** The app replaced by the last update, until the next start clears it. */
const REPLACED = "replaced";
/** What is being fetched, until it is whole. */
const PARTIAL = "partial";

/** An {@link UpdateError} saying `what` went wrong and why. */
const because = (what: string) => (err: unknown) =>
  new UpdateError({ message: `${what}: ${err instanceof Error ? err.message : String(err)}` });

const UNFETCHED = "kb's update could not be fetched";
const UNPACKED = "kb's update could not be unpacked";
const UNKEPT = "kb's update could not be kept";

/** Write the body at `url` to `file`, and answer its SHA-256. */
const download = Effect.fn("kb.desktop.updates.download")(function* (url: URL, file: string) {
  const res = yield* Effect.tryPromise({
    try: (signal) => fetch(url, { signal }),
    catch: because(UNFETCHED),
  });
  const { body } = res;
  if (!res.ok || body === null)
    return yield* new UpdateError({ message: `${UNFETCHED}: HTTP ${res.status}` });
  const hash = new Bun.CryptoHasher("sha256");
  const out = Bun.file(file).writer();
  yield* Stream.fromReadableStream({ evaluate: () => body, onError: because(UNFETCHED) }).pipe(
    Stream.runForEach((chunk) => {
      hash.update(chunk);
      return Effect.tryPromise({
        try: () => Promise.all([out.write(chunk), out.flush()]),
        catch: because(UNKEPT),
      });
    }),
    Effect.ensuring(Effect.promise(() => Promise.resolve(out.end())).pipe(Effect.ignoreCause)),
  );
  return hash.digest("hex");
});

/** Unpack `archive` into `dir` with the system's tar, which keeps modes and links as they were packed. */
const unpack = Effect.fn("kb.desktop.updates.unpack")(function* (archive: string, dir: string) {
  const [said, code] = yield* Effect.tryPromise({
    try: () => {
      const tar = Bun.spawn(["tar", "-xzf", archive, "-C", dir], {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "pipe",
      });
      return Promise.all([new Response(tar.stderr).text(), tar.exited]);
    },
    catch: because(UNPACKED),
  });
  yield* code === 0
    ? Effect.void
    : new UpdateError({ message: `${UNPACKED}: ${said.trim() || `tar ended ${code}`}` });
});

/** The names in `dir`; none when it is not there. */
const namesIn = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);

/**
 * What is kept beside the app at `bundle`, which is build `current`: a newer
 * build that waits, one being fetched, and the app the last update replaced.
 * It is in the app's own folder, so putting a build in place is a rename on
 * one volume, and a folder kb may not write to is found out while fetching,
 * not while replacing.
 */
function besideApp(bundle: string, current: number) {
  const app = basename(bundle);
  const dir = join(dirname(bundle), `.${app}.update`);

  /** The newest build that waits, if one does. */
  const waiting = () => {
    const builds = namesIn(dir)
      .filter((name) => /^\d+$/.test(name))
      .map(Number);
    const newest = Math.max(current, ...builds);
    return newest > current ? newest : null;
  };

  /** Drop everything but the build `keep`; what cannot go now goes next time. */
  const clear = (keep: number | null) =>
    Effect.sync(() => {
      for (const name of namesIn(dir))
        if (name !== String(keep)) rmSync(join(dir, name), { recursive: true, force: true });
    }).pipe(Effect.ignoreCause);

  /** Fetch the archive of `build` at `url`; it waits under its own number once it is whole. */
  const fetchBuild = Effect.fn("kb.desktop.updates.fetch")(function* (
    build: number,
    url: URL,
    sha256: string,
  ) {
    const partial = join(dir, PARTIAL);
    const archive = join(partial, "app.tar.gz");
    yield* Effect.try({
      try: () => {
        accessSync(bundle, constants.W_OK);
        rmSync(partial, { recursive: true, force: true });
        mkdirSync(partial, { recursive: true });
      },
      catch: because(
        `kb cannot replace itself in ${dirname(bundle)}, so move ${app} to a folder you own`,
      ),
    });
    const digest = yield* download(url, archive);
    yield* digest === sha256
      ? unpack(archive, partial)
      : new UpdateError({
          message: "kb's update did not arrive as it was published; try again later",
        });
    yield* Effect.try({
      try: () => {
        rmSync(archive);
        accessSync(join(partial, app));
        renameSync(partial, join(dir, String(build)));
      },
      catch: because(UNKEPT),
    });
    yield* clear(build);
  });

  /** Put the build that waits in the app's place, or leave the app there. */
  const replace = () => {
    const build = waiting();
    if (build === null) return;
    const next = join(dir, String(build));
    const replaced = join(dir, REPLACED);
    rmSync(replaced, { recursive: true, force: true });
    renameSync(bundle, replaced);
    try {
      renameSync(join(next, app), bundle);
    } catch (err) {
      renameSync(replaced, bundle);
      throw err;
    }
    rmSync(next, { recursive: true, force: true });
  };

  return { waiting, clear, fetchBuild, replace };
}

/** The feed at `address`, as it answers now. */
const readFeed = Effect.fn("kb.desktop.updates.feed")(function* (address: string) {
  const res = yield* Effect.tryPromise({
    try: (signal) => fetch(address, { signal, cache: "no-store" }),
    catch: because("kb's updates could not be reached"),
  });
  const body: unknown = yield* Effect.promise(() => res.json().catch(() => null));
  const feed = Option.getOrUndefined(decodeFeed(body));
  if (!res.ok || feed === undefined)
    return yield* new UpdateError({
      message: `kb's updates answered HTTP ${res.status}, and no build`,
    });
  return feed;
});

/** Fail as `message` says when it takes longer than `duration`. */
const within = (duration: Duration.Input, message: string) =>
  Effect.timeoutOrElse({
    duration,
    orElse: () => Effect.fail(new UpdateError({ message })),
  });

/** The updates of the app `installed` describes. */
export const updatesOf = Effect.fn("kb.desktop.updates")(function* (
  installed: Installed,
): Effect.fn.Return<Updates> {
  const { release, bundle } = installed;
  if (release === null)
    return {
      state: () => "unpublished",
      onState: () => undefined,
      check: Effect.void,
      install: Effect.void,
    };
  const beside = besideApp(bundle, release.build);
  yield* beside.clear(beside.waiting());

  /** `ready` when a build waits, else `idle`. */
  const standing = (idle: UpdateState) => (beside.waiting() === null ? idle : "ready");
  const listeners: (() => void)[] = [];
  let state = standing("unknown");
  const become = (next: UpdateState) => {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };

  const one = Semaphore.makeUnsafe(1);
  const check = Effect.gen(function* () {
    const feed = yield* readFeed(release.feed).pipe(
      within("30 seconds", "kb's updates did not answer"),
    );
    if (feed.build > (beside.waiting() ?? release.build)) {
      become("fetching");
      yield* beside
        .fetchBuild(feed.build, new URL(feed.file, release.feed), feed.sha256)
        .pipe(within("15 minutes", "kb's update took too long to fetch"));
    }
    become(standing("current"));
  }).pipe(
    Effect.tapError(() => Effect.sync(() => become(standing("unknown")))),
    one.withPermits(1),
  );
  const install = Effect.try({
    try: beside.replace,
    catch: because("kb's update could not be put in place"),
  }).pipe(one.withPermitsIfAvailable(1), Effect.asVoid);

  return {
    state: () => state,
    onState: (listener) => void listeners.push(listener),
    check,
    install,
  };
});

/** The updates of the installed app the composition root names. */
export class AppUpdates extends Context.Service<AppUpdates, Updates>()("@kb/desktop/AppUpdates") {
  static readonly layer = Layer.effect(
    AppUpdates,
    Effect.gen(function* () {
      return yield* updatesOf(yield* AppInstall);
    }),
  );
}
