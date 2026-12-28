/**
 * What a build of the app carries from the machine that built it
 * (`electrobun.config.ts`). The config is loaded as Electrobun loads it, by
 * a Bun child whose argv holds the build's `--env`, from a copy placed in a
 * scratch checkout, so the paths it could stamp are the scratch's own and
 * a stable build's kb release can be put there or left out.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CONFIG = join(import.meta.dir, "..", "electrobun.config.ts");
const VERSION = "9.9.9";

let scratch = "";
afterEach(() => {
  if (scratch !== "") rmSync(scratch, { recursive: true, force: true });
  scratch = "";
});

/** A scratch checkout holding the config, and a kb release when `release` is set. */
function checkout(release: boolean): string {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "kb-desktop-build-")));
  const desktop = join(scratch, "packages", "app", "desktop");
  mkdirSync(desktop, { recursive: true });
  copyFileSync(CONFIG, join(desktop, "electrobun.config.ts"));
  writeFileSync(join(scratch, "package.json"), JSON.stringify({ version: VERSION }));
  if (release) mkdirSync(join(scratch, "out", `kb-${VERSION}`, "bin"), { recursive: true });
  return desktop;
}

/** The config a build with `args` reads, or why it refused. */
function load(
  desktop: string,
  args: readonly string[],
  release?: string,
): { config?: unknown; error?: string } {
  const loader = join(desktop, "load.ts");
  writeFileSync(
    loader,
    `console.log(JSON.stringify((await import("./electrobun.config.ts")).default));\n`,
  );
  const child = Bun.spawnSync([process.execPath, loader, ...args], {
    cwd: desktop,
    env: { ...process.env, KB_DESKTOP_RELEASE: release },
  });
  return child.exitCode === 0
    ? { config: JSON.parse(child.stdout.toString()) }
    : { error: child.stderr.toString() };
}

interface Build {
  app: { version: string };
  build: {
    bun: { define: Record<string, string> };
    bunVersion?: string;
    copy: Record<string, string>;
  };
}

/** Where each thing in the app is copied from, as Electrobun finds it: joined onto the directory it builds in. */
const copied = (desktop: string, build: Build["build"]) =>
  Object.fromEntries(Object.entries(build.copy).map(([from, to]) => [to, join(desktop, from)]));

describe("electrobun.config.ts", () => {
  test("a stable build carries its kb release and no path of the machine it was built on", () => {
    const desktop = checkout(true);
    const { config } = load(desktop, ["--env=stable"]);
    const { build } = config as Build;
    expect(copied(desktop, build)).toEqual({ kb: join(scratch, "out", `kb-${VERSION}`) });
    expect(JSON.stringify(build.bun.define)).not.toContain(scratch);
    expect(JSON.stringify(build.bun.define)).not.toContain(process.execPath);
    // Electrobun's own Bun: its native calls break on another.
    expect(build.bunVersion).toBeUndefined();
  });

  test("a published build is told its version, its build number and its feed", () => {
    const desktop = checkout(true);
    mkdirSync(join(scratch, "out", "kb-9.9.10-nightly.1", "bin"), { recursive: true });
    const { config } = load(
      desktop,
      ["--env=stable"],
      JSON.stringify({ version: "9.9.10-nightly.1", build: 7, feed: "https://feed.test/a.json" }),
    );
    const { app, build } = config as Build;
    expect(app.version).toBe("9.9.10-nightly.1");
    expect(copied(desktop, build)).toEqual({ kb: join(scratch, "out", "kb-9.9.10-nightly.1") });
    expect(JSON.parse(build.bun.define.KB_DESKTOP_RELEASE ?? "")).toEqual({
      build: 7,
      feed: "https://feed.test/a.json",
    });
  });

  test("a stable build without a kb release refuses, and says how to make one", () => {
    const desktop = checkout(false);
    expect(load(desktop, ["--env=canary"]).error).toContain("bin/release-bundle");
  });

  test("a dev build runs beside its checkout, whose kb it records", () => {
    const desktop = checkout(false);
    const { build } = load(desktop, []).config as Build;
    expect(build.bun.define).toEqual({
      KB_DESKTOP_CHECKOUT_KB: JSON.stringify(join(scratch, "bin", "kb")),
      // Built by hand, so it follows no feed.
      KB_DESKTOP_RELEASE: "null",
    });
    expect(build.copy).toEqual({});
    // Electrobun's own Bun: its native calls break on another.
    expect(build.bunVersion).toBeUndefined();
  });
});
