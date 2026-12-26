import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, writeFile, copyFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { KB_SOURCE_BIN, extensionModule, writeTrustedExtension } from "@kb/test-kit";

const repository = join(import.meta.dir, "../../../..");
let scratch: string;
let release: string;
/** The Nix package's `lib/kb`: the compiled program. */
let program: string;
beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "kb-startup-contract-"));
  release = join(scratch, "release with spaces");
  program = join(scratch, "program with spaces");
  const lib = join(release, "lib/kb");
  await mkdir(lib, { recursive: true });
  await mkdir(join(release, "bin"));
  // The packages' own builds: the release's JavaScript and the Nix package's program.
  await Promise.all(
    [[lib], ["--program", program]].map(async (args) => {
      const build = Bun.spawn(["sh", join(repository, "bin/build-cli"), ...args], {
        stdout: "ignore",
        stderr: "pipe",
      });
      const why = await new Response(build.stderr).text();
      if ((await build.exited) !== 0) throw new Error(why);
    }),
  );
  await copyFile(join(repository, "bin/kb-bun"), join(lib, "launch"));
  await copyFile(
    join(repository, "packages/infrastructure/child-process/src/kb-launch-flags.txt"),
    join(lib, "launch-flags"),
  );
  const source = await readFile(join(repository, "bin/release-bundle"), "utf8");
  const launcher = source.split("<<'LAUNCHER'\n")[1]?.split("\nLAUNCHER")[0];
  if (launcher === undefined) throw new Error("release launcher template missing");
  await writeFile(join(release, "bin/kb"), launcher + "\n", { mode: 0o700 });
  await writeFile(
    join(scratch, "nix-kb"),
    '#!/bin/sh\nset -eu\nKB_PKG_ROOT="$KB_FIXTURE_PROGRAM_ROOT"\nexport KB_PKG_ROOT\nunset BUN_OPTIONS\nexec "$KB_BUN" --aot-program-file "$KB_PKG_ROOT/kb.aot" "$@"\n',
    { mode: 0o700 },
  );
  // Compiling takes about ten seconds on an idle machine.
}, 120_000);
afterAll(() => rm(scratch, { recursive: true, force: true }));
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
    KB_FIXTURE_PROGRAM_ROOT: program,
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
  const adapters: Readonly<Record<string, () => string>> = {
    checkout: () => KB_SOURCE_BIN,
    release: () => join(release, "bin/kb"),
    nix: () => join(scratch, "nix-kb"),
    ...(process.env.KB_NIX_TEST_BIN === undefined
      ? {}
      : { "built nix artifact": () => process.env.KB_NIX_TEST_BIN ?? "" }),
  };
  for (const [adapter, executable] of Object.entries(adapters)) {
    const invoke = (on: Fixture, id: string, input: unknown) =>
      run(
        [executable(), "--root", on.root, "--json", "action-invoke", JSON.stringify({ id, input })],
        on,
      );
    test(`${adapter}: repository dotenv and bunfig preload cannot configure kb`, async () => {
      const on = await fixture(adapter);
      const result = await invoke(on, "ext.bootstrap.probe", {});
      expect(result.exit, result.error).toBe(0);
      expect(JSON.parse(result.out)).toMatchObject({
        status: "succeeded",
        output: { sentinel: null },
      });
      expect(await Bun.file(on.marker).exists()).toBe(false);
    });
    test(`${adapter}: a kb starts the same kb again, to serve a root`, async () => {
      const on = await fixture(`${adapter} serves`);
      const result = await invoke(on, "ext.locations.open", { path: on.root });
      const presence = Bun.file(join(on.root, ".kb/ui.json"));
      try {
        expect(result.exit, result.error).toBe(0);
        const opened = OpenedSchema.parse(JSON.parse(result.out));
        expect((await fetch(`${opened.output.url}/api/graph`)).status).toBe(200);
        expect(await Bun.file(on.marker).exists()).toBe(false);
      } finally {
        if (await presence.exists()) process.kill(PresenceSchema.parse(await presence.json()).pid);
      }
    });
    test(`${adapter}: a view's code runs in the sandbox, from whatever directory kb starts in`, async () => {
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
  }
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
    const flags = (await readFile(join(release, "lib/kb/launch-flags"), "utf8")).trim().split("\n");
    const result = await run(
      [
        process.execPath,
        ...flags,
        "--preload",
        preload,
        join(release, "lib/kb/cli.js"),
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
        join(release, "lib/kb/cli.js"),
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
