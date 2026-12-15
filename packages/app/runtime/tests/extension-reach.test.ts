import { expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { extensionClosure } from "../src/extension-closure.ts";

// A review names each file an extension loads by its path from the
// extension's folder, however the folder is reached. Bun reports what it
// bundled by real path; a folder reached through a symlink (macOS's /var
// temporary directories are) must still name its files from the folder.
for (const contained of [false, true]) {
  test(`reach names files from a folder reached through a symlink (contained ${contained})`, async () => {
    const scratch = await realpath(await mkdtemp(join(tmpdir(), "kb-reach-")));
    try {
      const real = join(scratch, "real");
      await mkdir(join(real, "hello"), { recursive: true });
      await writeFile(join(real, "hello.ts"), 'export { answer } from "./hello/helper.ts";');
      await writeFile(join(real, "hello", "helper.ts"), "export const answer = 42;");
      const linked = join(scratch, "linked");
      await symlink(real, linked);
      const closure = await Effect.runPromise(
        extensionClosure(
          { dir: linked, origin: "fixture", contained },
          join(linked, "hello.ts"),
          null,
          null,
        ),
      );
      expect(closure.reach.files.map((file) => file.path)).toEqual([
        "hello.ts",
        join("hello", "helper.ts"),
      ]);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  });
}
