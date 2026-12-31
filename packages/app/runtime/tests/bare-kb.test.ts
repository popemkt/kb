import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { Effect } from "effect";
import { KB_LAUNCH_FLAGS } from "@kb/child-process";
import { typeRefsOf } from "@kb/model";
import { bundledOwners } from "@kb/bundled";
import { coreExtension, graphRulesOf, kbManifestDef } from "@kb/operations";
import { foldSeed } from "@kb/seed";
import { KB_SOURCE_BIN, extensionModule, trustExtension, writeExtension } from "@kb/test-kit";
import { STORE_BACKENDS, storeSnapshot } from "../src/store-selection.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { saveAndQuery } from "./save-and-query.ts";

const scratch = await mkdtemp(join(tmpdir(), "kb-bare-"));
const app = resolve(import.meta.dir, "../..");
const bare = [process.execPath, ...KB_LAUNCH_FLAGS, join(scratch, "main.js")];

// Compile the real entry with the three hosts' lists empty. No command-line
// or environment setting on the shipped program can omit a family.
beforeAll(async () => {
  const result = await Bun.build({
    entrypoints: [join(app, "cli/src/main.ts")],
    target: "bun",
    splitting: true,
    outdir: scratch,
    metafile: true,
    files: {
      [join(app, "bundled/src/families.ts")]:
        'import { coreExtension } from "@kb/operations"; export const BUNDLED_DECLARATIONS=[coreExtension], familyPageActions=[], lockRecords=undefined;',
      [join(app, "runtime/src/plugins.ts")]:
        "export const plugins=[], hostedRegistryEntries=[], callerActions=[], callerGuards=[], registeredLocationPaths=()=>[];",
      [join(app, "cli/src/host-plugins.ts")]: `import { Effect } from "effect";
         export const hostExtensions = () => Effect.succeed([]), lockLifecycle = {},
           ontologyCommands = () => null, exampleOntologies = () => [];`,
      [join(app, "bundled/src/carriers.ts")]:
        'import { coreExtension } from "@kb/operations"; export const BUNDLED_CARRIERS=coreExtension.refCarriers;',
    },
  });
  if (!result.metafile) throw new Error("No bare build manifest");
  const extensions = resolve(app, "../extension") + sep;
  expect(
    Object.keys(result.metafile.inputs).filter((p) => resolve(p).startsWith(extensions)),
  ).toEqual([]);
});
afterAll(() => rm(scratch, { recursive: true, force: true }));

function command(root: string, executable: readonly string[], ...args: string[]) {
  const proc = Bun.spawnSync([...executable, "--root", root, "--json", ...args], {
    cwd: scratch,
    env: { ...process.env, KB_HOME: join(scratch, "home") },
  });
  const out = proc.stdout.toString();
  expect(out, proc.stderr.toString()).toBeTruthy();
  const receipt = JSON.parse(out);
  expect(proc.exitCode === 0, out).toBe(receipt.status === "succeeded");
  return receipt;
}
const snapshot = (root: string) =>
  Effect.runPromise(storeSnapshot(root).pipe(Effect.provide(bunFileSystemLayer)));

test("a build without plugins offers only the commands and examples it can use", () => {
  const root = join(scratch, "examples");
  const init = command(root, bare, "--governance", "off", "init");
  expect(init).toMatchObject({ status: "succeeded" });
  expect(init.output.exampleNodes).toBeGreaterThan(0);
  const help = Bun.spawnSync([...bare, "--root", root, "--help"], { cwd: scratch });
  expect(help.exitCode).toBe(0);
  expect(help.stdout.toString()).not.toContain("ontology");
});

test("the size probe saves and queries through the gate, outside the command line", async () => {
  const root = join(scratch, "probe");
  await mkdir(join(root, ".kb"), { recursive: true });
  const at = "2026-12-30T00:00:00.000Z";
  const tx = {
    upserts: [{ id: "a", text: "First", props: {}, children: [], createdAt: at, updatedAt: at }],
    deletes: [],
  };
  const query = '[:find ?t :where [?a :node/id "a"] [?a :node/text ?t]]';
  expect(
    await Effect.runPromise(saveAndQuery(root, graphRulesOf([coreExtension]), tx, query)),
  ).toEqual([["First"]]);
});

for (const backend of STORE_BACKENDS) {
  test(`${backend}: core alone seeds, checks, saves, reopens, queries and loads trusted actions`, async () => {
    const root = join(scratch, backend);
    const run = (...args: string[]) => command(root, bare, "--governance", "off", ...args);
    const kb = (...args: string[]) => {
      const receipt = run(...args);
      expect(receipt, JSON.stringify(receipt)).toMatchObject({ status: "succeeded" });
      return receipt.output;
    };
    expect(kb("init", "--bare", "--store", backend)).toMatchObject({
      exampleNodes: 0,
      store: backend,
    });
    const owners = bundledOwners();
    const seeded = await snapshot(root);
    expect(seeded.map((n) => n.id).toSorted()).toEqual(
      foldSeed([coreExtension])
        .nodes.map((n) => n.id)
        .toSorted(),
    );
    const field = kb("field", "define", "knows").id;
    kb("field", "type", "knows", "ref");
    const first = kb("add", "First").id;
    kb("add", "Second", "--prop", `knows=${first}`);
    expect(
      kb(
        "query",
        `[:find ?t :where [?b :node/text "Second"] [?b :f/${field} ?a] [?a :node/text ?t]]`,
      ).rows,
    ).toEqual([["First"]]);
    const saved = await snapshot(root);
    const foreign = (id: string) => owners.has(id) && owners.get(id) !== "core";
    expect(saved.filter((n) => foreign(n.id) || typeRefsOf(n).some(foreign))).toEqual([]);
    expect(run("add", "Wrong", "--prop", "knows=absent")).toMatchObject({
      code: "invalid_input",
      message: expect.stringContaining("absent"),
    });
    expect(await snapshot(root)).toEqual(saved);
    const actions = () =>
      kbManifestDef.outputSchema
        .parse(kb("action-invoke", JSON.stringify({ id: "kb.manifest", input: {} })))
        .actions.map((a) => a.id)
        .toSorted();
    const before = actions();
    const name = "hello" + backend;
    await writeExtension(
      root,
      name + ".ts",
      extensionModule(name, {
        prelude: 'import { z } from "zod";',
        actions:
          '[{id:"greet",title:"Greet",description:"Greeting",mode:{kind:"read"},inputSchema:z.object({}),outputSchema:z.string(),handler:async()=>"Hello"}]',
      }),
    );
    expect(actions()).toEqual(before);
    await trustExtension(root, name + ".ts");
    const id = `ext.${name}.greet`;
    expect(actions()).toEqual([...before, id].toSorted());
    expect(kb("action-invoke", JSON.stringify({ id, input: {} }))).toBe("Hello");
  }, 60000);
  test(`${backend}: a store marked by full kb permits only reads in the bare build`, async () => {
    const root = join(scratch, "marked-" + backend);
    expect(command(root, [KB_SOURCE_BIN], "init", "--bare", "--store", backend).status).toBe(
      "succeeded",
    );
    const saved = await snapshot(root);
    const run = (...args: string[]) => command(root, bare, "--governance", "off", ...args);
    expect(run("get", "sys.extension.locks")).toMatchObject({ status: "succeeded" });
    expect(run("add", "No")).toMatchObject({
      code: "forbidden",
      message: expect.stringContaining("needs the locks family"),
    });
    expect(await snapshot(root)).toEqual(saved);
  });
}
