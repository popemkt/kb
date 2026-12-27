import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "../src/workspace.ts";

const cwd = mkdtempSync(join(tmpdir(), "kb-ci-scope-"));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

const git = (...args: string[]) => {
  const result = Bun.spawnSync(["git", ...args], { cwd });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return result.stdout.toString().trim();
};

/** `bin/ci-scope`'s answer, as the gate → selected map Validate reads. */
const scope = (...range: string[]) => scopeWith({}, ...range);

/** `bin/ci-scope`'s answer with `env` set, e.g. the gates already passed. */
const scopeWith = (env: Record<string, string>, ...range: string[]) => {
  const result = Bun.spawnSync([join(WORKSPACE_ROOT, "bin/ci-scope"), ...range], {
    cwd,
    env: { ...process.env, ...env },
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return Object.fromEntries(
    result.stdout
      .toString()
      .trim()
      .split("\n")
      .map((line) => {
        const [gate, selected] = line.split("=");
        return [gate, selected === "true"];
      }),
  );
};

git("init", "-q");
git("config", "user.email", "ci@example.test");
git("config", "user.name", "CI scope test");
mkdirSync(join(cwd, "packages"));
mkdirSync(join(cwd, "docs"));
writeFileSync(join(cwd, "packages/x.ts"), "export const value = 1;\n");
git("add", ".");
git("commit", "-qm", "base");

/** Commit a change on top of HEAD and return the base it was made on. */
const change = (message: string, make: () => void) => {
  const base = git("rev-parse", "HEAD");
  make();
  git("add", "-A");
  git("commit", "-qm", message);
  return base;
};

test("CI scope retains runtime gates for a rename into docs", () => {
  const renamed = change("rename into prose", () => git("mv", "packages/x.ts", "docs/x.md"));
  expect(scope(renamed, "HEAD").runtime).toBe(true);
  const prose = change("edit prose", () => writeFileSync(join(cwd, "docs/x.md"), "Prose alone.\n"));
  expect(scope(prose, "HEAD").runtime).toBe(false);
});

test("a push, which names no range, selects every gate", () => {
  const gates = scope();
  expect(Object.keys(gates).length).toBeGreaterThan(0);
  expect(Object.values(gates).every(Boolean)).toBe(true);
});

/** Commit a touch of `path` alone and return what the change selects. */
const touch = (path: string) => {
  const base = change(`touch ${path}`, () => {
    mkdirSync(join(cwd, path, ".."), { recursive: true });
    writeFileSync(join(cwd, path), `${Math.random()}\n`);
  });
  return scope(base, "HEAD");
};

test("the Android gate is selected by what the Gradle build reads, and only by that", () => {
  const gradle = readFileSync(join(WORKSPACE_ROOT, "apps/android/app/build.gradle.kts"), "utf8");
  // Every file the build reads from outside apps/android, named relative to it.
  const outside = [...gradle.matchAll(/"\.\.\/\.\.\/([^"]+)"/g)].map((m) => m[1] as string);
  expect(outside).toContain("packages/app/ui/src/design-system.css");
  for (const path of [
    "apps/android/app/src/main/assets/public/shell.js",
    "apps/android/gradle/libs.versions.toml",
    "nix/android-shell.nix",
    "flake.lock",
    // What Nightly publishes the app with.
    "bin/release-android",
    "bin/app-release",
    ".github/actions/setup-android/action.yml",
    ...outside,
  ]) {
    expect(touch(path).android, path).toBe(true);
  }
  expect(touch("packages/x.ts").android).toBe(false);
  expect(touch("docs/y.md").android).toBe(false);
});

test("the Android gate's inputs keep their name until one of them changes", () => {
  const inputs = () => {
    const result = Bun.spawnSync([join(WORKSPACE_ROOT, "bin/ci-scope"), "--inputs"], { cwd });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    return result.stdout.toString().trim();
  };
  const before = inputs();
  expect(before).toMatch(/^android-[0-9a-f]{40}$/);
  touch("packages/x.ts");
  expect(inputs()).toBe(before);
  touch("apps/android/app/src/main/assets/public/shell.js");
  expect(inputs()).not.toBe(before);
});

test("every change selects verify, prose alone included", () => {
  expect(touch("docs/z.md").verify).toBe(true);
  expect(touch("packages/z.ts").verify).toBe(true);
});

test("a gate a green run already passed on this tree is not selected again", () => {
  const gates = scopeWith({ PASSED: "verify runtime" });
  expect(gates).toEqual({ verify: false, runtime: false, android: true });
  // A name is a whole word: "run" passes nothing.
  expect(Object.values(scopeWith({ PASSED: "run" })).every(Boolean)).toBe(true);
});
