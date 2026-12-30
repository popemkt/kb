import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("a disabled family's text format reaches the CLI, settings and actions", () => {
  // Load the test build in a fresh module graph, even when running the suite serially.
  const child = Bun.spawnSync([
    process.execPath,
    fileURLToPath(new URL("./verse-build.ts", import.meta.url)),
  ]);
  expect(child.exitCode, child.stderr.toString()).toBe(0);
});
