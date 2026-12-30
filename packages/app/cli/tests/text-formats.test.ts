import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("a disabled family's text format reaches the CLI, settings and actions", () => {
  // Load a fresh module graph with the scratch home and data set by the test preload.
  const build = fileURLToPath(new URL("./verse-build.ts", import.meta.url));
  const child = Bun.spawnSync([process.execPath, build], { env: { ...process.env } });
  expect(child.exitCode, child.stderr.toString()).toBe(0);
});
