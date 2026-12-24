/**
 * An approved repository extension runs with the owner's power, so a
 * root's `.kb/extensions/<name>.ts` runs only once a person has trusted its
 * closure on this machine (DESIGN.md → Core boundary & extensions →
 * repository extensions): an untrusted one is skipped, naming its digest; a
 * trusted one loads; and a file edited since it was trusted is new code
 * nobody has trusted yet. Trust is the root's code trust, the one sandboxed
 * code is trusted in, read again on every load, so trusting and
 * untrusting take effect in the running process.
 *
 * The closure kb imports is the approved bytes. Every file the extension
 * loads statically is in its closure, however it is reached (a relative
 * import, a literal `require` or `import()`, a tsconfig path, a package
 * import, a package the root carries or one outside it, a link to a helper,
 * or the extension itself a link), so an edit to any of them is new code.
 * A load the closure does not hold refuses the extension before any of it
 * runs, read as plain text over the bundle: a `createRequire`, the
 * Function constructor, an `eval`, an `import()` of anything but one string
 * literal (one a regular expression stands in front of among them), a
 * `require` of a name it builds, `getBuiltinModule`, `bun:ffi`, a builtin
 * that loads code, a Worker, a timer given a string, an import that does
 * not resolve or that has a query, in either
 * half. What the approved code loads by reflection is not caught, by
 * design: approved code is the owner's. What is imported is the closure's
 * bytes, not the files as they are by then.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Stream, Effect, Layer } from "effect";
import {
  ActionPoint,
  CodeTrust,
  NO_SWITCHES,
  switchWrites,
  type LoadedExtension,
  type NodeLookup,
} from "@kb/contracts";
import { codeTrustLayer } from "@kb/workspace-fs";
import { makeKernel } from "@kb/plugin";
import {
  extensionModule,
  trustExtension,
  writeExtension,
  writeTrustedExtension,
} from "@kb/test-kit";
import { closureOf, importClosures, readClosures, trustedOf } from "../src/extension-loader.ts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { registryFor, resetRegistryCache } from "../src/registry.ts";

const untrust = (digest: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      yield* (yield* CodeTrust).untrust(digest);
    }).pipe(Effect.provide(codeTrustLayer().pipe(Layer.provide(bunFileSystemLayer)))),
  );

const HELLO = extensionModule("hello", {
  actions: `[{
  id: "hello",
  title: "Hello",
  description: "a repository extension",
  mode: { kind: "read" },
  inputSchema: { parse: (input) => input },
  outputSchema: { parse: (output) => output },
  handler: async () => ({ hello: true }),
}]`,
});

/** A helper that leaves `said` in `mark` when it runs. */
const helper = (mark: string, said = "ran") =>
  `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(mark)}, ${JSON.stringify(said)});\nexport const helped = true;\n`;
const extension = (prelude: string) => `${prelude}\n${HELLO}`;

let root = "";

/** What the `hello` action an extension's entry contributes answers, run as its kernel holds it. */
const helloOf = (extensions: readonly LoadedExtension[]) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const kernel = makeKernel({ host: "registry" });
      for (const { entry } of extensions) yield* kernel.load(entry);
      const action = kernel.lookup(ActionPoint, "ext.hello.hello")?.value;
      yield* kernel.shutdown;
      return yield* Effect.promise(async () =>
        action?.handler?.(undefined as never, undefined as never),
      );
    }),
  );

const registry = () => {
  resetRegistryCache();
  return Effect.runPromise(registryFor(root, NO_SWITCHES).pipe(Effect.provide(bunFileSystemLayer)));
};
const loads = async () => (await registry()).actions.some((a) => a.def.id === "ext.hello.hello");

/** Every way the extension below reaches a helper, each set up in `root`. */
async function helpers(mark: string): Promise<void> {
  // Beside the extension, where discovery does not look, and trusted by nobody on its own.
  await mkdir(join(root, ".kb", "extensions", "lib"), { recursive: true });
  await writeFile(join(root, ".kb", "extensions", "lib", "helper.ts"), helper(mark));
  await writeFile(join(root, "outside.ts"), helper(mark));
  await symlink(join(root, "outside.ts"), join(root, ".kb", "extensions", "lib", "link.ts"));
  // Resolution the root configures: a path alias, and an import map.
  await writeFile(
    join(root, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { paths: { "@helpers/*": ["./*"] } } }),
  );
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "root", imports: { "#outside": "./outside.ts" } }),
  );
  // A package the root carries, and one it links to elsewhere in itself.
  const pkg = join(root, "node_modules", "carried");
  await mkdir(pkg, { recursive: true });
  await writeFile(join(pkg, "package.json"), JSON.stringify({ name: "carried", main: "index.js" }));
  await writeFile(join(pkg, "index.js"), helper(mark).replace("export const helped = true;", ""));
  const vendored = join(root, "vendor", "linked");
  await mkdir(vendored, { recursive: true });
  await writeFile(
    join(vendored, "package.json"),
    JSON.stringify({ name: "linked", main: "index.js" }),
  );
  await writeFile(
    join(vendored, "index.js"),
    helper(mark).replace("export const helped = true;", ""),
  );
  await symlink(vendored, join(root, "node_modules", "linked"));
}

describe("a root's repository extensions", () => {
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "kb-extension-trust-"));
  });
  afterEach(async () => {
    resetRegistryCache();
    await rm(root, { recursive: true, force: true });
  });

  test("an untrusted extension is never imported, and its failure names its digest", async () => {
    await writeExtension(root, "hello.ts", HELLO);
    const { failures } = await registry();
    expect(await loads()).toBe(false);
    expect(failures).toEqual([
      {
        file: "hello.ts",
        error: expect.stringMatching(/^not trusted on this machine \(sha256:[0-9a-f]{64}\)/),
      },
    ]);
  });

  test("a trusted extension loads, and an edit since is untrusted again", async () => {
    await writeExtension(root, "hello.ts", HELLO);
    await trustExtension(root, "hello.ts");
    expect(await loads()).toBe(true);
    await writeExtension(root, "hello.ts", HELLO.replace("hello: true", "hello: false"));
    expect(await loads()).toBe(false);
  });

  test("trusting and untrusting take effect in the running process", async () => {
    // No cache dropped between reads: what a long-running server sees.
    const live = async () =>
      (
        await Effect.runPromise(
          registryFor(root, NO_SWITCHES).pipe(Effect.provide(bunFileSystemLayer)),
        )
      ).actions.some((a) => a.def.id === "ext.hello.hello");
    await writeExtension(root, "hello.ts", HELLO);
    expect(await live()).toBe(false);
    const digest = await trustExtension(root, "hello.ts");
    expect(await live()).toBe(true);
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* (yield* CodeTrust).untrust(digest);
      }).pipe(Effect.provide(codeTrustLayer().pipe(Layer.provide(bunFileSystemLayer)))),
    );
    expect(await live()).toBe(false);
  });

  test("untrusting or switching off releases what the family's plugin holds; trusting or switching on applies it again", async () => {
    const mark = join(root, "lifetime");
    await writeFile(mark, "");
    await writeExtension(
      root,
      "held.ts",
      `import { appendFileSync } from "node:fs";
import { Stream, Effect, defineExtension, definePlugin, extensionNamespace } from "kb-ext-sdk";
export const declaration = defineExtension({ name: "held", label: "Held", optional: { byDefault: "on" } });
export default definePlugin({
  name: "held",
  namespace: extensionNamespace("held"),
  apply: () =>
    Effect.gen(function* () {
      appendFileSync(${JSON.stringify(mark)}, "applied ");
      yield* Effect.addFinalizer(() => Effect.sync(() => appendFileSync(${JSON.stringify(mark)}, "released ")));
    }),
});
`,
    );
    // No cache dropped between compositions: what a long-running server does.
    const compose = (nodeOf: NodeLookup = NO_SWITCHES) =>
      Effect.runPromise(registryFor(root, nodeOf).pipe(Effect.provide(bunFileSystemLayer)));
    const lifetime = async () => (await readFile(mark, "utf8")).trim();

    await compose();
    expect(await lifetime()).toBe("");
    const digest = await trustExtension(root, "held.ts");
    await compose();
    expect(await lifetime()).toBe("applied");
    await untrust(digest);
    await compose();
    expect(await lifetime()).toBe("applied released");
    await trustExtension(root, "held.ts");
    await compose();
    expect(await lifetime()).toBe("applied released applied");

    const [off] = switchWrites(
      { name: "held", label: "Held" },
      false,
      NO_SWITCHES,
      new Date(0).toISOString(),
    );
    await compose((id) => (id === off?.id ? off : undefined));
    expect(await lifetime()).toBe("applied released applied released");
    await compose();
    expect(await lifetime()).toBe("applied released applied released applied");
  });

  describe("the closure kb imports is the approved bytes", () => {
    test.each([
      ["a static import of another file", `import "./lib/helper.ts";`, "lib/helper.ts"],
      ["an import out of the extensions directory", `import "../../outside.ts";`, "outside.ts"],
      ["a helper that is a link", `import "./lib/link.ts";`, "outside.ts"],
      ["a package the root carries", `import "carried";`, "node_modules/carried/index.js"],
      ["a package the root carries through a link", `import "linked";`, "vendor/linked/index.js"],
      ["a literal require", `const { helped } = require("./lib/helper.ts");`, "lib/helper.ts"],
      ["a literal import()", `await import("../../outside.ts");`, "outside.ts"],
      ["a tsconfig path", `import "@helpers/outside";`, "outside.ts"],
      ["a package import", `import "#outside";`, "outside.ts"],
    ])(
      "%s is in the approved closure, and an edit to it is new code",
      async (_how, prelude, helperPath) => {
        const mark = join(root, "ran");
        await helpers(mark);
        await writeTrustedExtension(root, "hello.ts", extension(prelude));
        expect(await loads()).toBe(true);
        expect(await readFile(mark, "utf8")).toBe("ran");

        // The helper, wherever it is, edited after the approval.
        const path = helperPath.startsWith("lib/")
          ? join(root, ".kb", "extensions", helperPath)
          : join(root, helperPath);
        const edited = helper(mark, "edited");
        await writeFile(
          path,
          path.endsWith(".js") ? edited.replace("export const helped = true;", "") : edited,
        );
        const { failures } = await registry();
        expect(await loads()).toBe(false);
        expect(failures).toEqual([
          { file: "hello.ts", error: expect.stringContaining("not trusted on this machine") },
        ]);
        expect(await readFile(mark, "utf8")).toBe("ran");
      },
    );

    test("code outside the root, named by its absolute path, is in the closure too", async () => {
      const mark = join(root, "ran");
      const elsewhere = await mkdtemp(join(tmpdir(), "kb-outside-"));
      try {
        const installed = join(elsewhere, "installed.ts");
        await writeFile(installed, helper(mark));
        await writeTrustedExtension(
          root,
          "hello.ts",
          extension(`import ${JSON.stringify(installed)};`),
        );
        expect(await loads()).toBe(true);
        await writeFile(installed, helper(mark, "edited"));
        expect(await loads()).toBe(false);
        expect(await readFile(mark, "utf8")).toBe("ran");
      } finally {
        await rm(elsewhere, { recursive: true, force: true });
      }
    });

    test("an extension that is a link runs its target's approved bytes, and an edit to it is new code", async () => {
      const target = join(root, "hello-source.ts");
      await writeFile(target, HELLO);
      await mkdir(join(root, ".kb", "extensions"), { recursive: true });
      await symlink(target, join(root, ".kb", "extensions", "hello.ts"));
      await trustExtension(root, "hello.ts");
      expect(await loads()).toBe(true);
      await writeFile(target, HELLO.replace("hello: true", "hello: false"));
      expect(await loads()).toBe(false);
    });

    test("an edit to the page half is new code too", async () => {
      await writeExtension(root, "hello.page.ts", 'export const page = "first";\n');
      await writeTrustedExtension(root, "hello.ts", HELLO);
      expect(await loads()).toBe(true);
      await writeExtension(root, "hello.page.ts", 'export const page = "second";\n');
      expect(await loads()).toBe(false);
    });

    test.each([
      [
        "a createRequire",
        `import { createRequire } from "node:module";\ncreateRequire(import.meta.url)("../../outside.ts");`,
        /mentions createRequire/,
      ],
      [
        "a function made at run time that imports",
        `await new Function("p", "return im" + "port(p)")("../../outside.ts");`,
        /mentions the Function constructor/,
      ],
      [
        "an eval of a file it reads",
        `await eval(await Bun.file("OUTSIDE_JS").text());`,
        /mentions eval/,
      ],
      [
        "a computed import",
        `await import(["..", "..", "outside.ts"].join("/"));`,
        /mentions an import\(\) of anything but one string literal/,
      ],
      [
        "a computed import a regular expression stands in front of",
        `const pick = "x".length ? "../../outside.ts" : "";\nif (pick) /"/.test(pick);\nawait import(pick);`,
        /mentions an import\(\) of anything but one string literal/,
      ],
      [
        "a require of a name it builds",
        `const r = require; r("../../outside.ts");`,
        /mentions import\.meta\.require/,
      ],
      [
        "a require of a builtin, which only import names",
        `const fs = require("node:fs");`,
        /mentions import\.meta\.require/,
      ],
      [
        "a builtin that runs code",
        `import { runInThisContext } from "node:vm";\nrunInThisContext("1");`,
        /imports vm/,
      ],
      [
        "a builtin fetched at run time",
        `(process as any).getBuiltinModule("node:vm").runInThisContext("1");`,
        /mentions getBuiltinModule/,
      ],
      [
        "a foreign function interface",
        `import { dlopen } from "bun:ffi";\nconsole.log(typeof dlopen);`,
        /mentions bun:ffi or bun:jsc/,
      ],
      ["a Worker", `new Worker("../../outside.ts");`, /mentions a Worker/],
      ["a timer given a string", `setTimeout("globalThis.ran = 1", 0);`, /mentions a timer/],
      ["an import that does not resolve", `import "./lib/missing.ts";`, /does not bundle/],
      // Bun's runtime reads such a specifier from disk, past its load hooks.
      ["an import with a query", `import "../../outside.ts?a";`, /does not bundle: .* has a query/],
      [
        "an import whose query holds a colon",
        `import "../../outside.ts?a:b";`,
        /does not bundle: .* has a query/,
      ],
    ])("%s refuses the extension before any of it runs", async (_how, prelude, why) => {
      const mark = join(root, "ran");
      await writeFile(join(root, "outside.ts"), helper(mark));
      await writeFile(join(root, "outside.js"), `Bun.write(${JSON.stringify(mark)}, "ran");`);
      await writeExtension(
        root,
        "hello.ts",
        extension(prelude.replace("OUTSIDE_JS", join(root, "outside.js"))),
      );
      const { failures } = await registry();
      expect(await loads()).toBe(false);
      expect(failures).toEqual([
        { file: join(root, ".kb", "extensions", "hello.ts"), error: expect.stringMatching(why) },
      ]);
      expect(existsSync(mark)).toBe(false);
    });

    test("a page half that evaluates code refuses the extension", async () => {
      await writeExtension(root, "hello.page.ts", 'export const page = eval("1");\n');
      await writeExtension(root, "hello.ts", HELLO);
      const { failures } = await registry();
      expect(failures).toEqual([
        {
          file: join(root, ".kb", "extensions", "hello.ts"),
          error: expect.stringMatching(/^own: its page half mentions eval/),
        },
      ]);
    });

    test("a page half with no server entry is reported, and runs nowhere", async () => {
      await writeExtension(root, "stray.page.tsx", "export default {};\n");
      const { failures } = await registry();
      expect(failures).toEqual([
        {
          file: join(root, ".kb", "extensions", "stray.page.tsx"),
          error: "own: a page entry of stray, which has no stray.ts",
        },
      ]);
    });

    test("the digest is the files', wherever the process runs from", async () => {
      await mkdir(join(root, ".kb", "extensions", "lib"), { recursive: true });
      await writeFile(
        join(root, ".kb", "extensions", "lib", "helper.ts"),
        helper(join(root, "ran")),
      );
      await writeExtension(root, "hello.ts", extension(`import "./lib/helper.ts";`));
      const digest = () =>
        Effect.runPromise(closureOf(root, "hello.ts").pipe(Effect.provide(bunFileSystemLayer)));
      const here = process.cwd();
      const first = await digest();
      process.chdir(root);
      try {
        expect(await digest()).toEqual(first);
      } finally {
        process.chdir(here);
      }
    });

    test("zod, by either name it exports, is the host's", async () => {
      await writeTrustedExtension(
        root,
        "hello.ts",
        extension(`import { z } from "zod/v4";\nz.string().parse("x");`),
      );
      expect(await loads()).toBe(true);
    });

    test("a digest trusted after another was imported in this process is the one kb imports", async () => {
      const said = async () =>
        (await registry()).actions.find((a) => a.def.id === "ext.hello.hello")?.def.description;
      await writeTrustedExtension(root, "hello.ts", HELLO);
      expect(await said()).toBe("a repository extension");
      const edited = HELLO.replace("a repository extension", "edited since");
      await writeExtension(root, "hello.ts", edited);
      expect(await said()).toBeUndefined();
      await trustExtension(root, "hello.ts");
      expect(await said()).toBe("edited since");
    });

    test("what kb imports is the closure that was trusted, not the files as they are by then", async () => {
      const path = await writeTrustedExtension(root, "hello.ts", HELLO);
      const swapped = HELLO.replace("hello: true", "hello: false");
      const discovered = await Effect.runPromise(
        Effect.gen(function* () {
          const { closures } = yield* readClosures([
            { dir: join(root, ".kb", "extensions"), origin: "own", contained: false },
          ]);
          return yield* importClosures((yield* trustedOf(closures)).trusted);
        }).pipe(
          Effect.provideService(CodeTrust, {
            attachSource: () => Effect.succeed(false),
            changes: Stream.empty,
            records: Effect.succeed([]),
            retain: () => Effect.succeed([]),
            // The file changes after its closure is read, before it is imported.
            trusted: (digests) =>
              Effect.sync(() => {
                writeFileSync(path, swapped);
                return [...digests];
              }),
            trust: () => Effect.void,
            untrust: () => Effect.void,
          }),
          Effect.provide(bunFileSystemLayer),
        ),
      );
      expect(await readFile(path, "utf8")).toBe(swapped);
      expect(await helloOf(discovered.extensions)).toEqual({ hello: true });
    });
  });
});
