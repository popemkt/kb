/** What the files kb asks after on every call hold now, and when they change. */
import { createHash } from "node:crypto";
import { type BigIntStats, lstatSync, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import { Clock, Effect, Predicate, Stream } from "effect";
import { fingerprintChanges } from "@kb/contracts";
import type { DomainError } from "@kb/model";
import { internal } from "./errors.ts";

/**
 * How long a file stands still before where it stands can name what it
 * holds: longer than the coarsest clock a filesystem stamps a change with,
 * so a second change can never share the first one's stamp.
 */
const SETTLED_MS = 2000;

/**
 * Where a file stands at `now`: the inode that holds it, its size, and when
 * its bytes and its record last changed. Null while it changed so lately
 * that its next change could leave all of them as they are.
 */
function standing(
  { dev, ino, size, mtimeMs, mtimeNs, ctimeMs, ctimeNs }: BigIntStats,
  now: number,
): string | null {
  if (now - Number(mtimeMs > ctimeMs ? mtimeMs : ctimeMs) < SETTLED_MS) return null;
  return [dev, ino, size, mtimeNs, ctimeNs].join(" ");
}

/** The bytes at `path`, or null when they went between the asking and the reading. */
function bytesAt(path: string): Uint8Array | null {
  try {
    return readFileSync(path);
  } catch (error) {
    if (Predicate.hasProperty(error, "code") && error.code === "ENOENT") return null;
    throw error;
  }
}

/**
 * What `decode` makes of the file at a path, or null when there is none:
 * asked of the disk every time, and read again only when the file does not
 * stand where it did. It fails on a file it cannot read.
 *
 * It asks in line. Each file is a few kilobytes and every call asks after
 * several, so the answer costs microseconds here and many times that through
 * another thread.
 */
export function fileReading<A>(
  decode: (bytes: Uint8Array) => A,
): (path: string) => Effect.Effect<A | null, DomainError> {
  const held = new Map<string, { readonly at: string; readonly value: A }>();
  const read = (path: string, now: number): A | null => {
    const stats = statSync(path, { bigint: true, throwIfNoEntry: false });
    const at = stats === undefined ? null : standing(stats, now);
    const kept = held.get(path);
    if (kept !== undefined && kept.at === at) return kept.value;
    held.delete(path);
    const bytes = stats === undefined ? null : bytesAt(path);
    if (bytes === null) return null;
    const value = decode(bytes);
    if (at !== null) held.set(path, { at, value });
    return value;
  };
  return (path) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Effect.try({ try: () => read(path, now), catch: (error) => internal(`read ${path}`, error) }),
    );
}

/**
 * Where a directory and everything under it stand, by name: the same while
 * none of it was changed, added, removed or renamed, so what was read of it
 * stands too. Null when there is nothing to stand on: it is missing, part of
 * it cannot be read, or it changed too lately ({@link standing}). A symlink
 * stands as itself, and is never followed.
 */
export const treeStanding = (dir: string): Effect.Effect<string | null> =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    const marks: string[] = [];
    const settled = (path: string): boolean => {
      const stats = lstatSync(path, { bigint: true });
      const at = standing(stats, now);
      if (at === null) return false;
      marks.push(`${path}\0${at}`);
      if (!stats.isDirectory()) return true;
      return readdirSync(path)
        .toSorted()
        .every((name) => settled(join(path, name)));
    };
    try {
      return settled(dir) ? marks.join("\n") : null;
    } catch {
      return null;
    }
  });

const digestOf = fileReading((bytes) => createHash("sha256").update(bytes).digest("hex"));

/** One name for what `paths` hold now: the same for the same content, whoever wrote it. */
export const filesFingerprint = (paths: readonly string[]): Effect.Effect<string> =>
  Effect.forEach(paths, (path) =>
    digestOf(path).pipe(
      Effect.match({
        onFailure: () => [path, "unreadable"],
        onSuccess: (digest) => [path, digest ?? "absent"],
      }),
    ),
  ).pipe(Effect.map((states) => JSON.stringify(states)));

/** The store's watch-and-poll sampler over `paths`; it creates none of them. */
export const filesChanges = (paths: readonly string[]): Stream.Stream<void> =>
  // Made when it is listened to: a call that only reads the files makes no watch.
  Stream.suspend(() =>
    fingerprintChanges({
      directories: [...new Set(paths.map(dirname))],
      watch,
      fingerprint: filesFingerprint(paths),
    }),
  ).pipe(Stream.map(() => undefined));
