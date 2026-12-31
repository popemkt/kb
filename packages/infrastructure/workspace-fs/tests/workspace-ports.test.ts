import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, Result } from "effect";
import * as BunFileSystem from "@effect/platform-bun/BunFileSystem";
import { SavedQueries, Assets, isValidWorkspaceName } from "@kb/contracts";
import { assetsLayer, savedQueriesLayer } from "../src/index.ts";
import { resolveSavedQueryFile } from "../src/paths.ts";

/**
 * The adapter half of the two workspace ports: a name is an id, a bad name
 * never becomes a path, and the ports behave the way the use cases assume.
 *
 * Red case: drop the `rel !== \`${name}${ext}\`` check in `resolveInDir` and
 * `foo/../bar` resolves to a real file again.
 */

function run<A, E>(effect: Effect.Effect<A, E, SavedQueries | Assets>, root: string) {
  const layer = Layer.mergeAll(savedQueriesLayer(root), assetsLayer(root)).pipe(
    Layer.provide(BunFileSystem.layer),
  );
  return Effect.runPromise(effect.pipe(Effect.provide(layer)));
}

const BAD_NAMES = [
  "",
  ".",
  "..",
  "../x",
  "a/b",
  "a\\b",
  "has space",
  "-leading",
  ".dot",
  "a\nb",
  "a\0b",
  "foo/../bar",
];

describe("workspace name resolution", () => {
  test("accepts the compatibility names kb run and views have always taken", () => {
    for (const name of ["all-text", "todos", "a", "foo.bar", "X_1-2"]) {
      expect(isValidWorkspaceName(name)).toBe(true);
      expect(resolveSavedQueryFile("/tmp/kb-root", name)).toBe(
        join("/tmp/kb-root", ".kb", "queries", `${name}.edn`),
      );
    }
  });

  test("rejects traversal, control, ambiguous, and empty names", () => {
    for (const name of BAD_NAMES) {
      expect(isValidWorkspaceName(name)).toBe(false);
      expect(resolveSavedQueryFile("/tmp/kb-root", name)).toBeNull();
    }
  });
});

describe("SavedQueries port", () => {
  test("read stays under .kb/queries; a bad name never resolves", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-sq-io-"));
    await mkdir(join(root, ".kb", "queries"), { recursive: true });
    await writeFile(join(root, ".kb", "queries", "ok-name.edn"), "[:find ?x]");

    const escaped = await run(
      Effect.gen(function* () {
        const queries = yield* SavedQueries;
        return yield* queries.read("../escape").pipe(Effect.result);
      }),
      root,
    );
    expect(Result.isFailure(escaped)).toBe(true);

    const edn = await run(
      Effect.gen(function* () {
        const queries = yield* SavedQueries;
        return yield* queries.read("ok-name");
      }),
      root,
    );
    expect(edn).toBe("[:find ?x]");

    const missing = await run(
      Effect.gen(function* () {
        const queries = yield* SavedQueries;
        return yield* queries.read("not-there");
      }),
      root,
    );
    expect(missing).toBeNull();
  });

  test("list skips stems the port could never address", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-sq-list-"));
    await mkdir(join(root, ".kb", "queries", "dir.edn"), { recursive: true });
    await writeFile(join(root, ".kb", "queries", "good.edn"), "[:find ?g]");
    await writeFile(join(root, ".kb", "queries", "has space.edn"), "[:find ?b]");
    await writeFile(join(root, ".kb", "queries", "-bad.edn"), "[:find ?b]");
    await writeFile(join(root, ".kb", "queries", ".dot.edn"), "[:find ?d]");

    const listed = await run(
      Effect.gen(function* () {
        const queries = yield* SavedQueries;
        return yield* queries.list;
      }),
      root,
    );
    expect(listed.map((q) => q.name)).toEqual(["good"]);
  });
});

describe("Assets port", () => {
  test("write returns the markdown path and puts the bytes under .kb/assets", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-assets-"));
    const path = await run(
      Effect.gen(function* () {
        const assets = yield* Assets;
        return yield* assets.write("01ABC", "png", new Uint8Array([1, 2, 3]));
      }),
      root,
    );
    expect(path).toBe("assets/01ABC.png");
    expect(await readFile(join(root, ".kb", "assets", "01ABC.png"))).toEqual(
      Buffer.from([1, 2, 3]),
    );
  });

  test("an id that would escape the assets dir is refused", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-assets-esc-"));
    const result = await run(
      Effect.gen(function* () {
        const assets = yield* Assets;
        return yield* assets.write("../escape", "png", new Uint8Array([1])).pipe(Effect.result);
      }),
      root,
    );
    expect(Result.isFailure(result)).toBe(true);
  });

  /** What `read` answers for `path` in `root`: its bytes, or the code it failed with. */
  function readIn(root: string, path: string, maxBytes = 10) {
    return run(
      Effect.gen(function* () {
        const assets = yield* Assets;
        return yield* assets.read(path, maxBytes).pipe(
          Effect.map((bytes) => [...bytes]),
          Effect.catch((error) => Effect.succeed(error.code)),
        );
      }),
      root,
    );
  }

  test("read hands back what write stored, by the path write answered", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-assets-read-"));
    const path = await run(
      Effect.gen(function* () {
        const assets = yield* Assets;
        return yield* assets.write("01ABC", "png", new Uint8Array([1, 2, 3]));
      }),
      root,
    );
    expect(await readIn(root, path)).toEqual([1, 2, 3]);
  });

  test("read refuses what is missing, larger than its bound, or outside the assets", async () => {
    const root = await mkdtemp(join(tmpdir(), "kb-assets-read-bounds-"));
    await mkdir(join(root, ".kb", "assets"), { recursive: true });
    await writeFile(join(root, ".kb", "assets", "big.png"), new Uint8Array(11));
    await writeFile(join(root, "secret.png"), new Uint8Array([9]));
    await symlink(join(root, "secret.png"), join(root, ".kb", "assets", "out.png"));
    expect(await readIn(root, "assets/none.png")).toBe("not_found");
    expect(await readIn(root, "assets/big.png")).toBe("invalid_input");
    expect(await readIn(root, "assets/../secret.png")).toBe("forbidden");
    expect(await readIn(root, "notes/secret.png")).toBe("forbidden");
    // A link inside the assets that points out of them is not followed out.
    expect(await readIn(root, "assets/out.png")).toBe("forbidden");
  });
});
