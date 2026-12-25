/**
 * Removing a directory tree kb wrote, whatever its folders' modes. A folder
 * its owner cannot write to keeps its files from being removed, and a tree
 * can have such folders: an installed extension is sealed against edits,
 * and a copy of a read-only package (the Nix store) keeps the modes it was
 * copied with. Links are removed as links, never followed.
 */
import { chmod, lstat, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import type { DomainError } from "@kb/model";
import { disk } from "./errors.ts";

/** Let the owner write to every folder of the tree at `path`; files keep their modes, and links their targets'. */
export const openTree = Effect.fn("kb.fs.openTree")(function* (
  path: string,
): Effect.fn.Return<void, DomainError> {
  const info = yield* disk(() => lstat(path));
  if (!info.isDirectory()) return;
  yield* disk(() => chmod(path, (info.mode & 0o777) | 0o700));
  for (const name of yield* disk(() => readdir(path))) yield* openTree(join(path, name));
});

/** Remove whatever stands at `path`, a tree whole; it fails with what could not be removed, and not when nothing is there. */
export const removeTree = Effect.fn("kb.fs.removeTree")(function* (path: string) {
  // What cannot be opened is not removed either, and removing it says why.
  yield* Effect.ignore(openTree(path));
  yield* disk(() => rm(path, { recursive: true, force: true }));
});
