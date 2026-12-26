/** Removing a tree whose folders are read-only, as a sealed extension's and a copied package's are. */
import { expect, test } from "bun:test";
import { chmod, lstat, mkdir, mkdtemp, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { openTree, removeTree } from "../src/tree.ts";

/** `at/tree`, sealed at every depth, holding a link to `at/outside`, which is sealed too. */
async function sealed(): Promise<string> {
  const at = await mkdtemp(join(tmpdir(), "kb-tree-"));
  for (const dir of [join(at, "outside"), join(at, "tree", "deep", "er")])
    await mkdir(dir, { recursive: true });
  await writeFile(join(at, "outside", "kept.js"), "kept");
  await writeFile(join(at, "tree", "deep", "er", "a.js"), "a", { mode: 0o444 });
  await symlink(join(at, "outside"), join(at, "tree", "deep", "link"));
  for (const dir of ["tree/deep/er", "tree/deep", "tree", "outside"])
    await chmod(join(at, dir), 0o555);
  return at;
}

const modeOf = async (path: string) => (await lstat(path)).mode & 0o777;

test("a sealed tree is removed whole, and what it links to is left alone", async () => {
  const at = await sealed();
  await Effect.runPromise(removeTree(join(at, "tree")));
  expect(await readdir(at)).toEqual(["outside"]);
  expect(await readdir(join(at, "outside"))).toEqual(["kept.js"]);
  expect(await modeOf(join(at, "outside"))).toBe(0o555);
});

test("opening a tree changes its folders' modes alone", async () => {
  const at = await sealed();
  await Effect.runPromise(openTree(join(at, "tree")));
  expect(await modeOf(join(at, "tree", "deep", "er"))).toBe(0o755);
  expect(await modeOf(join(at, "tree", "deep", "er", "a.js"))).toBe(0o444);
  expect(await modeOf(join(at, "outside"))).toBe(0o555);
});

test("a file, a link and nothing at all are removed too; a parent that refuses is said", async () => {
  const at = await sealed();
  await symlink(join(at, "outside"), join(at, "link"));
  await writeFile(join(at, "file"), "f");
  for (const name of ["link", "file", "gone"]) await Effect.runPromise(removeTree(join(at, name)));
  expect((await readdir(at)).toSorted()).toEqual(["outside", "tree"]);
  const refused = await Effect.runPromise(Effect.flip(removeTree(join(at, "outside", "kept.js"))));
  expect(refused.message).toContain(join(at, "outside", "kept.js"));
});
