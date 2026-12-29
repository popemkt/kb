/**
 * `bin/newest-nightly`: what a workflow that starts after Nightly works on.
 * GitHub is a stub `gh` that lists the releases of each case.
 */
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "../src/workspace.ts";

const dir = mkdtempSync(join(tmpdir(), "kb-newest-nightly-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const OLD = { tagName: "v0.9.1-nightly.20261228040000", publishedAt: "2026-12-28T04:50:32Z" };
const NEW = { tagName: "v0.9.1-nightly.20261228050000", publishedAt: "2026-12-28T05:31:16Z" };
const STABLE = { tagName: "v0.9.0", publishedAt: "2026-12-28T06:00:00Z" };
const APPS = { tagName: "apps", publishedAt: "2026-12-28T06:30:00Z" };

const gh = join(dir, "gh");
writeFileSync(gh, `#!/bin/sh\ncat "${dir}/releases.json"\n`);
chmodSync(gh, 0o755);

function newest(releases: readonly object[] | undefined, ...since: string[]) {
  rmSync(join(dir, "releases.json"), { force: true });
  if (releases) writeFileSync(join(dir, "releases.json"), JSON.stringify(releases));
  const result = Bun.spawnSync([join(WORKSPACE_ROOT, "bin/newest-nightly"), ...since], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
  });
  return { ok: result.exitCode === 0, tag: result.stdout.toString().trim() };
}

test("is the newest nightly, whatever else was released after it", () => {
  expect(newest([OLD, NEW, STABLE, APPS])).toEqual({ ok: true, tag: NEW.tagName });
});

test("is none when the run that ended published none", () => {
  expect(newest([OLD, NEW, APPS], "2026-12-28T05:28:13Z")).toEqual({ ok: true, tag: NEW.tagName });
  expect(newest([OLD, NEW, APPS], "2026-12-28T05:40:00Z")).toEqual({ ok: true, tag: "" });
  expect(newest([APPS])).toEqual({ ok: true, tag: "" });
});

test("fails when GitHub gives no list", () => {
  expect(newest(undefined).ok).toBe(false);
});
