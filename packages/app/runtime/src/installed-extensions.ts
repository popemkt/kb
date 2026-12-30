import type { RootExtensionState, RootSelection } from "./extension-state.ts";
import { extensionTree } from "@kb/extension-source";
import { resolve } from "node:path";
import { lstat } from "node:fs/promises";
import { Effect, Layer, Result } from "effect";
import { FileSystem } from "effect/FileSystem";
import { BUNDLED_CAPABILITIES } from "@kb/bundled";
import {
  EXTENSION_SCOPES,
  ExtensionCompiler,
  ExtensionStorage,
  type ExtensionFailure,
} from "@kb/contracts";
import { extensionStorageLayer, currentData } from "@kb/workspace-fs";
import { domainError } from "@kb/model";
import { readClosures } from "./extension-loader.ts";
import { bunFileSystemLayer } from "./platform.ts";
import {
  installedExtensionFolder,
  type ExtensionFolder,
  type ExtensionCandidate,
} from "./extension-folder.ts";

/** One installed-name rule, shared by compilation and lock discovery. */
function installableName(name: string): boolean {
  return !BUNDLED_CAPABILITIES.extensions.includes(name);
}

export const extensionCompilerLayer = Layer.succeed(
  ExtensionCompiler,
  ExtensionCompiler.of({
    compile: Effect.fn("extensions.compile")(function* (dir: string, name: string) {
      if (!installableName(name))
        return yield* domainError("invalid_input", `${name} is a bundled extension`);
      const read = yield* readClosures([installedExtensionFolder(dir, "install")]).pipe(
        Effect.provide(bunFileSystemLayer),
      );
      const found = read.closures.find((entry) => entry.name === name);
      if (found === undefined || read.failures.length !== 0)
        return yield* domainError(
          "invalid_input",
          read.failures.map(({ error }) => error).join("; ") || `no extension ${name}`,
        );
      return { digest: found.closure.digest, manifest: found.closure.about };
    }),
  }),
);
const readSelection = Effect.fn("extensions.selection")(function* (root: string) {
  const storage = yield* ExtensionStorage;
  const data = yield* currentData;
  const links: ExtensionFolder[] = [];
  const installed: RootSelection["installed"][number][] = [];
  const failures: ExtensionFailure[] = [];
  for (const scope of EXTENSION_SCOPES) {
    const held = yield* storage.read(root, scope).pipe(Effect.result);
    if (Result.isFailure(held)) {
      failures.push({ file: `${scope} extensions lock`, error: held.failure.message });
      continue;
    }
    failures.push(...held.success.failures);
    for (const path of held.success.lock.links) {
      links.push({
        dir: resolve(scope === "user" ? data : root, path),
        origin: `${scope} link`,
        contained: false,
        provenance: { kind: "link", scope },
      });
    }
    for (const [name, entry] of Object.entries(held.success.lock.extensions)) {
      if (!installableName(name)) {
        failures.push({ file: name, error: "installed name is a bundled extension" });
        continue;
      }
      installed.push({ name, entry, scope });
    }
  }
  return { links, installed, failures };
});
/** The directory of the installed tree `files`, each of its files read and checked; null when it was never fetched. */
const checkedInstall = Effect.fn("extensions.checkedInstall")(function* (
  name: string,
  files: string,
) {
  const held = yield* (yield* ExtensionStorage).tree({ kind: "extension", name, files });
  if (held === null) return null;
  const source = yield* extensionTree(held.source).pipe(
    Effect.mapError((error) => domainError("invalid_input", error.message)),
  );
  if (source.name !== name || source.hash !== files)
    return yield* domainError("invalid_input", `invalid installed extension layout: ${name}`);
  return held.dir;
});
/** {@link checkedInstall}, whose finding holds while the tree's files stand where they did. */
const installedTree = Effect.fn("extensions.installedTree")(function* (
  { trees }: RootExtensionState,
  name: string,
  files: string,
) {
  const at = yield* (yield* ExtensionStorage).standing({ kind: "extension", name, files });
  const held = trees.get(files);
  if (at !== null && held?.at === at) return held.dir;
  trees.delete(files);
  const dir = yield* checkedInstall(name, files);
  if (at !== null && dir !== null) trees.set(files, { at, dir });
  return dir;
});
/** No installed/linked module is imported here, including for admission. */
export const installedFolders = Effect.fn("extensions.folders")(function* (
  state: RootExtensionState,
) {
  const { root } = state;
  let snapshot = state.selection;
  if (snapshot === undefined) {
    const fs = yield* FileSystem;
    snapshot = yield* Effect.cached(
      readSelection(root).pipe(
        Effect.provide(extensionStorageLayer),
        Effect.provideService(FileSystem, fs),
      ),
    );
    state.selection = snapshot;
  }
  const selected = yield* snapshot;
  const folders: ExtensionCandidate[] = [];
  const fallbacks: { candidate: string; folder: ExtensionFolder }[] = [];
  const failures = [...selected.failures];
  for (const scope of EXTENSION_SCOPES) {
    for (const link of selected.links.filter(
      ({ provenance }) => provenance?.kind === "link" && provenance.scope === scope,
    )) {
      const exists = yield* Effect.tryPromise({
        try: () => lstat(link.dir),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null));
      if (exists === null)
        failures.push({ file: link.dir, error: "linked extension folder is missing" });
      else folders.push(link);
    }
    for (const { name, entry, scope: entryScope } of selected.installed.filter(
      (item) => item.scope === scope,
    )) {
      const origin = `${entryScope} install`;
      const tree = yield* installedTree(state, name, entry.locked.files).pipe(Effect.result);
      const provenance = { kind: "install" as const, scope: entryScope, selection: entry };
      if (Result.isFailure(tree) || tree.success === null)
        folders.push({
          kind: "unavailable",
          name,
          origin: provenance,
          error: Result.isFailure(tree) ? tree.failure.message : "not fetched; run kb ext install",
        });
      else folders.push({ ...installedExtensionFolder(tree.success, origin), provenance });
      if (entry.previous !== undefined) {
        const previous = yield* installedTree(state, name, entry.previous.files).pipe(
          Effect.result,
        );
        if (Result.isSuccess(previous) && previous.success !== null)
          fallbacks.push({
            candidate:
              Result.isSuccess(tree) && tree.success !== null
                ? resolve(tree.success, `${name}.ts`)
                : name,
            folder: installedExtensionFolder(previous.success, origin),
          });
      }
    }
  }
  return { folders, failures, fallbacks };
});
/** Admission reads every lock afresh, checks present trees, and never follows links to execute code. */
export const validateInstallLocks = Effect.fn("extensions.validateLocks")(function* (root: string) {
  const selected = yield* readSelection(root);
  const failures = [...selected.failures];
  for (const { name, entry } of selected.installed) {
    const tree = yield* checkedInstall(name, entry.locked.files).pipe(Effect.result);
    if (Result.isFailure(tree)) failures.push({ file: name, error: tree.failure.message });
  }
  return failures;
});
