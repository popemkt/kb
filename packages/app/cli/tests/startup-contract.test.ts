import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, writeFile, copyFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { KB_SOURCE_BIN, extensionModule, writeTrustedExtension } from "@kb/test-kit";

const repository = join(import.meta.dir, "../../../..");
let scratch: string;
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "kb-startup-contract-"));
});
afterAll(() => rm(scratch, { recursive: true, force: true }));
/** Compiling takes about ten seconds on an idle machine. */
const BUILDS = 120_000;
/**
 * A release's `bin` and `lib/kb`, as `bin/release-bundle` lays them out, in
 * one of `bin/build-cli`'s two forms; the path of its `lib/kb`.
 */
async function buildRelease(name: string, ...form: readonly string[]): Promise<string> {
  const lib = join(scratch, name, "lib/kb");
  const build = Bun.spawn(["sh", join(repository, "bin/build-cli"), ...form, lib], {
    stdout: "ignore",
    stderr: "pipe",
  });
  const why = await new Response(build.stderr).text();
  if ((await build.exited) !== 0) throw new Error(why);
  await mkdir(join(lib, "../../bin"));
  await copyFile(join(repository, "bin/kb-launcher"), join(lib, "../../bin/kb"));
  await copyFile(join(repository, "bin/kb-bun"), join(lib, "launch"));
  return lib;
}
let javascript: Promise<string> | undefined;
const releaseLib = () => (javascript ??= buildRelease("release with spaces"));
let program: Promise<string> | undefined;
const programLib = () => (program ??= buildRelease("program with spaces", "--program"));
const launcherOf = (lib: string) => join(lib, "../../bin/kb");
const OpenedSchema = z.object({ output: z.object({ url: z.string() }) });
const PresenceSchema = z.object({ pid: z.number() });
const RenderedSchema = z.object({ output: z.object({ content: z.string() }) });
interface Fixture {
  root: string;
  marker: string;
  env: Record<string, string | undefined>;
}
async function fixture(name: string): Promise<Fixture> {
  const root = join(scratch, name);
  const marker = join(root, "preload-ran");
  await mkdir(root);
  await writeTrustedExtension(
    root,
    "bootstrap.ts",
    extensionModule("bootstrap", {
      actions:
        '[{id:"probe",title:"Bootstrap probe",description:"Synthetic startup contract",mode:{kind:"read"},inputSchema:{parse:x=>x},outputSchema:{parse:x=>x},handler:async()=>({sentinel:process.env.KB_BOOTSTRAP_SENTINEL ?? null})}]',
    }),
  );
  await writeFile(
    join(root, ".env"),
    `KB_BOOTSTRAP_SENTINEL=from-untrusted-root\nKB_DATA=${JSON.stringify(join(root, "forged-data"))}\n`,
  );
  await writeFile(join(root, "bunfig.toml"), 'preload = ["./preload.ts"]\n');
  await writeFile(
    join(root, "preload.ts"),
    `import {writeFileSync} from "node:fs";writeFileSync(${JSON.stringify(marker)},"ran");`,
  );
  const env: Record<string, string | undefined> = {
    ...process.env,
    KB_BUN: process.execPath,
    // A checkout has no package to name; an empty one spares its server building the UI.
    KB_PKG_ROOT: join(root, "no-package"),
    KB_HOME: join(root, "home"),
  };
  const optionsPreload = join(scratch, `options-${name.replaceAll(" ", "-")}.ts`);
  await writeFile(
    optionsPreload,
    `import {writeFileSync} from "node:fs";writeFileSync(${JSON.stringify(marker)},"BUN_OPTIONS ran");`,
  );
  env.BUN_OPTIONS = `--preload ${JSON.stringify(optionsPreload)}`;
  delete env.KB_BOOTSTRAP_SENTINEL;
  return { root, marker, env };
}
async function run(command: readonly string[], on: Fixture) {
  const child = Bun.spawn([...command], {
    cwd: on.root,
    env: on.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, error] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exit: await child.exited, out, error };
}
describe("KB startup contract", () => {
  /** How each package's kb is built or found: the path of the command a person runs. */
  const adapters: Readonly<Record<string, () => Promise<string>>> = {
    checkout: () => Promise.resolve(KB_SOURCE_BIN),
    release: async () => launcherOf(await releaseLib()),
    "compiled release": async () => launcherOf(await programLib()),
    // A package that already exists, held to the contract by whoever built it.
    ...(process.env.KB_PACKAGE_BIN === undefined
      ? {}
      : { "built package": () => Promise.resolve(process.env.KB_PACKAGE_BIN ?? "") }),
  };
  for (const [adapter, build] of Object.entries(adapters)) {
    describe(adapter, () => {
      let executable: string;
      beforeAll(async () => {
        executable = await build();
      }, BUILDS);
      const invoke = (on: Fixture, id: string, input: unknown) =>
        run(
          [executable, "--root", on.root, "--json", "action-invoke", JSON.stringify({ id, input })],
          on,
        );
      test("repository dotenv and bunfig preload cannot configure kb", async () => {
        const on = await fixture(adapter);
        const result = await invoke(on, "ext.bootstrap.probe", {});
        expect(result.exit, result.error).toBe(0);
        expect(JSON.parse(result.out)).toMatchObject({
          status: "succeeded",
          output: { sentinel: null },
        });
        expect(await Bun.file(on.marker).exists()).toBe(false);
      });
      test("a kb starts the same kb again, to serve a root", async () => {
        const on = await fixture(`${adapter} serves`);
        const result = await invoke(on, "ext.locations.open", { path: on.root });
        const presence = Bun.file(join(on.root, ".kb/ui.json"));
        try {
          expect(result.exit, result.error).toBe(0);
          const opened = OpenedSchema.parse(JSON.parse(result.out));
          expect((await fetch(`${opened.output.url}/api/graph`)).status).toBe(200);
          expect(await Bun.file(on.marker).exists()).toBe(false);
        } finally {
          if (await presence.exists())
            process.kill(PresenceSchema.parse(await presence.json()).pid);
        }
      });
      test("a view's code runs in the sandbox, from whatever directory kb starts in", async () => {
        const on = await fixture(`${adapter} draws`);
        const added = await invoke(on, "node.add", { id: "n.host", text: "Host" });
        expect(added.exit, added.error).toBe(0);
        const proposed = await invoke(on, "view.propose", {
          view: "code.view",
          params: { code: 'kb.draw(["b", {}, 6 * 7]);', grant: { reads: "none", actions: [] } },
          host: "n.host",
          id: "v.code",
        });
        expect(proposed.exit, proposed.error).toBe(0);
        const page = await invoke(on, "render.view", { id: "v.code" });
        expect(page.exit, page.error).toBe(0);
        expect(RenderedSchema.parse(JSON.parse(page.out)).output.content).toContain("<b>42</b>");
      });
    });
  }
  test(
    "a compiled release says which Bun it needs when another would start it",
    async () => {
      const on = await fixture("another Bun");
      const another = join(scratch, "another-bun");
      await writeFile(another, "#!/bin/sh\necho 1.4.2\n", { mode: 0o700 });
      on.env.KB_BUN = another;
      const result = await run(
        [launcherOf(await programLib()), "--root", on.root, "ext", "list"],
        on,
      );
      expect(result.exit).toBe(78);
      expect(result.error).toContain(`compiled for Bun ${Bun.version}`);
      expect(result.error).toContain("is Bun 1.4.2");
    },
    BUILDS,
  );
  test("the hostile cwd really autoloads dotenv and a preload without the launch contract", async () => {
    const on = await fixture("unsafe-probe");
    delete on.env.KB_DATA;
    const probe = join(on.root, "benign-probe.ts");
    await writeFile(
      probe,
      "console.log(JSON.stringify({sentinel:process.env.KB_BOOTSTRAP_SENTINEL ?? null,data:process.env.KB_DATA}));",
    );
    const result = await run([process.execPath, probe], on);
    expect(result.exit, result.error).toBe(0);
    expect(JSON.parse(result.out)).toEqual({
      sentinel: "from-untrusted-root",
      data: join(on.root, "forged-data"),
    });
    expect(await Bun.file(on.marker).exists()).toBe(true);
  });
  test("raw cli.js with an extra preload flag exits 78 before opening the root", async () => {
    const on = await fixture("extra-startup-flag");
    const preload = join(on.root, "explicit-preload.ts");
    await writeFile(preload, "export const harmless=true;\n");
    const flags = (await readFile(join(await releaseLib(), "launch-flags"), "utf8"))
      .trim()
      .split("\n");
    const result = await run(
      [
        process.execPath,
        ...flags,
        "--preload",
        preload,
        join(await releaseLib(), "cli.js"),
        "--root",
        on.root,
        "--json",
        "ext",
        "list",
      ],
      on,
    );
    expect(result.exit).toBe(78);
    expect(result.error).toContain("unsafe Bun launch");
    expect(await Bun.file(join(on.root, ".kb", "nodes.jsonl")).exists()).toBe(false);
  });
  test("raw cli.js without launch flags exits 78 before opening the root", async () => {
    const on = await fixture("unprotected-entry");
    await rm(join(on.root, "bunfig.toml"));
    const result = await run(
      [
        process.execPath,
        join(await releaseLib(), "cli.js"),
        "--root",
        on.root,
        "--json",
        "ext",
        "list",
      ],
      on,
    );
    expect(result.exit).toBe(78);
    expect(result.error).toContain("unsafe Bun launch");
    expect(result.error).toContain("--no-env-file --config=/dev/null");
    expect(await Bun.file(join(on.root, ".kb", "nodes.jsonl")).exists()).toBe(false);
  });
});
