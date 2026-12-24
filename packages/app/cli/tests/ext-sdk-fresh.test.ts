import { NO_SWITCHES } from "@kb/contracts";
import { describe, expect, test, afterEach } from "bun:test";
import { EXAMPLE_EXTENSION, writeTrustedExtension } from "@kb/test-kit";
import { Effect } from "effect";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { KB_SDK_DTS, KB_SDK_PAGE_DTS, KB_SDK_VERSION } from "@kb/ext-sdk";
import { writeSdkDts } from "../src/sdk-files.ts";
import { openKb, invoke, registryFor, resetRegistryCache, bunFileSystemLayer } from "@kb/runtime";
import { main } from "../src/cli.ts";

let roots: string[] = [];

async function tempRoot(prefix = "kb-sdk-"): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
  roots = [];
  resetRegistryCache();
});

async function runCli(args: string[]): Promise<{ code: number; out: string }> {
  const chunks: string[] = [];
  const original = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk: unknown) => {
    chunks.push(String(chunk));
    return true;
  };
  try {
    const code = await main(["bun", "kb", ...args]);
    return { code, out: chunks.join("") };
  } finally {
    process.stdout.write = original;
    process.exitCode = 0;
  }
}

describe("extension SDK surface", () => {
  test("ActionMode + FailureCode from SDK match runtime contracts", () => {
    // Belt-and-braces over the emitted text; the type-level equality is
    // ext-sdk's surface-bridge test.
    expect(KB_SDK_DTS).toContain('kind: "write"');
    expect(KB_SDK_DTS).toContain('approval?: "required"');
    expect(KB_SDK_DTS).toContain('"approval_required"');
    expect(KB_SDK_DTS).toContain("export type ExtensionAction");
    expect(KB_SDK_DTS).toContain("export function definePlugin(plugin: Plugin): Plugin;");
    expect(KB_SDK_DTS).toContain('declare module "kb-ext-sdk"');
  });
});

describe("kb ext sdk", () => {
  test("prints embedded dts; --write emits .kb/sdk.d.ts ignored by loader", async () => {
    const root = await tempRoot();
    const printed = await runCli(["--root", root, "ext", "sdk"]);
    expect(printed.code).toBe(0);
    expect(printed.out).toBe(KB_SDK_DTS);

    const written = await runCli(["--root", root, "ext", "sdk", "--write"]);
    expect(written.code).toBe(0);
    expect(written.out).toContain(
      `wrote .kb/sdk.d.ts and .kb/sdk-page.d.ts (kb ${KB_SDK_VERSION})`,
    );

    const onDisk = await readFile(join(root, ".kb", "sdk.d.ts"), "utf8");
    expect(onDisk).toBe(KB_SDK_DTS);
    expect(await readFile(join(root, ".kb", "sdk-page.d.ts"), "utf8")).toBe(KB_SDK_PAGE_DTS);

    // The type files are no extension: the root composes the bundled families alone.
    resetRegistryCache();
    const composed = await Effect.runPromise(
      registryFor(root, NO_SWITCHES).pipe(Effect.provide(bunFileSystemLayer)),
    );
    expect(composed.families.filter(({ source }) => source !== "bundled")).toEqual([]);
    expect(composed.failures).toEqual([]);
  });
});

describe("scratch external extension against shipped SDK", () => {
  test("tsc --noEmit succeeds with zero repo-relative imports; extension loads", async () => {
    const root = await tempRoot("kb-sdk-author-");
    await Effect.runPromise(writeSdkDts(root).pipe(Effect.provide(bunFileSystemLayer)));

    const extDir = join(root, ".kb", "extensions");
    await mkdir(extDir, { recursive: true });

    // Hand-rolled schema — no zod / no kb src imports (sanctioned runtime surface).
    const greet = `/// <reference path="../sdk.d.ts" />
import { ActionPoint, Effect, defineExtension, definePlugin, extensionNamespace, provideAction, type ExtensionAction } from "kb-ext-sdk";

const inputSchema = {
  parse(input: unknown) {
    const o = (input ?? {}) as { name?: unknown };
    return { name: typeof o.name === "string" ? o.name : "world" };
  },
};
const outputSchema = {
  parse(input: unknown) {
    return input;
  },
};

const greet: ExtensionAction = {
  id: "greet",
  title: "Greet",
  description: "scratch SDK author fixture",
  mode: { kind: "read" },
  inputSchema,
  outputSchema,
  handler: async (_ctx, input) => {
    const name = (input as { name: string }).name;
    return { message: \`hello \${name}\` };
  },
};

export const declaration = defineExtension({ name: "greet", label: "Greet" });

export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) => Effect.asVoid(ctx.contribute(ActionPoint, provideAction(greet))),
});
`;
    // The plugin model's types are effect's: the author's repository has it as a dev dependency.
    await mkdir(join(root, "node_modules"), { recursive: true });
    await symlink(
      dirname(Bun.resolveSync("effect/package.json", import.meta.dir)),
      join(root, "node_modules", "effect"),
    );
    await writeTrustedExtension(root, "greet.ts", greet);

    // Bad mode must fail typecheck against the ambient SDK.
    const bad = greet.replace('kind: "read"', 'kind: "reed"');
    await writeTrustedExtension(root, "bad-mode.ts", bad);

    const tsc = join(import.meta.dir, "../../../../node_modules/.bin/tsc");
    const tscArgs = [
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--moduleResolution",
      "bundler",
      "--module",
      "ESNext",
      "--target",
      "ESNext",
    ];
    const goodCheck = spawnSync(tsc, [...tscArgs, join(extDir, "greet.ts")], { encoding: "utf8" });
    expect(goodCheck.status).toBe(0);

    const badCheck = spawnSync(tsc, [...tscArgs, join(extDir, "bad-mode.ts")], {
      encoding: "utf8",
    });
    expect(badCheck.status).not.toBe(0);
    expect(`${badCheck.stdout}\n${badCheck.stderr}`).toMatch(/reed/);

    // Only keep the good extension for runtime load.
    await rm(join(extDir, "bad-mode.ts"), { force: true });

    const ctx = await openKb(root);
    const receipt = await invoke(ctx, {
      id: "ext.greet.greet",
      input: { name: "sdk" },
    });
    expect(receipt.status).toBe("succeeded");
    if (receipt.status === "succeeded") {
      expect(receipt.output).toEqual({ message: "hello sdk" });
    }
    const registry = await Effect.runPromise(
      registryFor(root, NO_SWITCHES).pipe(Effect.provide(bunFileSystemLayer)),
    );
    expect(registry.failures).toEqual([]);
  });

  test("an extension that reads the graph, calls actions and reads a declared secret type-checks, both halves", async () => {
    const root = await tempRoot("kb-sdk-host-calls-");
    await Effect.runPromise(writeSdkDts(root).pipe(Effect.provide(bunFileSystemLayer)));
    const extDir = join(root, ".kb", "extensions");
    await mkdir(extDir, { recursive: true });
    // The server half: an action that drafts with the agent where a host
    // offers it, and falls back where none does, and reads its rates key.
    const server = `/// <reference path="../sdk.d.ts" />
import { ActionPoint, Effect, actionAvailable, defineExtension, definePlugin, extensionNamespace, invokeAction, provideAction, readSecret } from "kb-ext-sdk";

const any = { parse: (value: unknown) => value };
export const declaration = defineExtension({ name: "ledger", label: "Ledger" });

export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) =>
    ctx.contribute(
      ActionPoint,
      provideAction({
        id: "draft",
        title: "Draft",
        description: "Drafts an expense from a sentence",
        mode: { kind: "read" },
        inputSchema: any,
        outputSchema: any,
        effect: (input: { readonly text: string }) =>
          Effect.gen(function* () {
            // Yielded as is: a key that cannot be read fails the action, coded.
            const key = yield* readSecret(ctx, "fx");
            const fallback = yield* readSecret(ctx, "fx").pipe(Effect.orElseSucceed(() => null));
            if (!(yield* actionAvailable("ext.agent.complete"))) {
              return { text: input.text, by: "rules", rates: key.length > 0, fallback };
            }
            const receipt = yield* invokeAction("ext.agent.complete", { message: input.text });
            return receipt.status === "succeeded"
              ? { text: input.text, by: "agent", answer: receipt.output }
              : { text: input.text, by: "rules", refused: receipt.message };
          }),
      }),
    ),
});
`;
    // The page half: a dock that reads a group and its query, and calls the draft.
    const page = `import { Effect, definePlugin } from "kb-ext-sdk";
import { DockPoint, invokeAction, useActionAvailable, useNode, useQuery } from "kb-ext-sdk/page";

const GROUPS = '[:find ?id :where [?t :node/id "ext.ledger.group"] [?n :f/sys.f.type ?t] [?n :node/id ?id]]';

function Ledger() {
  const group = useNode("ext.ledger.trip");
  const { rows, error } = useQuery(GROUPS);
  const agent = useActionAvailable("ext.agent.complete");
  const draft = () => invokeAction("ext.ledger.draft", { text: "pizza 30" }).then((receipt) => receipt.status);
  return (
    <section onClick={() => void draft()}>
      {group?.text ?? "no group"} {error ?? String(rows?.length ?? 0)} {agent === null ? "…" : agent ? "AI on" : "AI off"}
    </section>
  );
}

const icon = (() => null) as never;
export default definePlugin({
  name: "ledger",
  apply: (ctx) =>
    Effect.asVoid(ctx.contribute(DockPoint, { id: "ledger", value: { order: 50, label: "Ledger", icon, Component: () => <Ledger /> } })),
});
`;
    await writeFile(join(extDir, "ledger.ts"), server);
    await writeFile(join(extDir, "ledger.page.tsx"), page);
    const sdk = dirname(dirname(Bun.resolveSync("@kb/ext-sdk", import.meta.dir)));
    await mkdir(join(root, "node_modules", "@types"), { recursive: true });
    for (const pkg of ["effect", "@types/react"]) {
      await symlink(
        dirname(Bun.resolveSync(`${pkg}/package.json`, sdk)),
        join(root, "node_modules", pkg),
      );
    }
    const tsc = join(import.meta.dir, "../../../../node_modules/.bin/tsc");
    const checked = spawnSync(
      tsc,
      [
        "--ignoreConfig",
        "--noEmit",
        "--strict",
        "--moduleResolution",
        "bundler",
        "--module",
        "ESNext",
        "--target",
        "ESNext",
        "--jsx",
        "react-jsx",
        join(root, ".kb", "sdk.d.ts"),
        join(root, ".kb", "sdk-page.d.ts"),
        join(extDir, "ledger.ts"),
        join(extDir, "ledger.page.tsx"),
      ],
      { encoding: "utf8" },
    );
    expect(`${checked.stdout}${checked.stderr}`).toBe("");
    expect(checked.status).toBe(0);
  });

  test("the example extension type-checks against the shipped SDK, both halves", async () => {
    const root = await tempRoot("kb-sdk-example-");
    await Effect.runPromise(writeSdkDts(root).pipe(Effect.provide(bunFileSystemLayer)));
    const extDir = join(root, ".kb", "extensions");
    for (const [file, source] of Object.entries(EXAMPLE_EXTENSION)) {
      await mkdir(dirname(join(extDir, file)), { recursive: true });
      await writeFile(join(extDir, file), source);
    }
    // Its types are effect's and React's: dev dependencies of the author's
    // repository, here the ones the SDK's own surfaces are emitted against.
    const sdk = dirname(dirname(Bun.resolveSync("@kb/ext-sdk", import.meta.dir)));
    await mkdir(join(root, "node_modules", "@types"), { recursive: true });
    for (const pkg of ["effect", "@types/react"]) {
      await symlink(
        dirname(Bun.resolveSync(`${pkg}/package.json`, sdk)),
        join(root, "node_modules", pkg),
      );
    }
    const tsc = join(import.meta.dir, "../../../../node_modules/.bin/tsc");
    const checked = spawnSync(
      tsc,
      [
        "--ignoreConfig",
        "--noEmit",
        "--strict",
        "--moduleResolution",
        "bundler",
        "--module",
        "ESNext",
        "--target",
        "ESNext",
        "--jsx",
        "react-jsx",
        "--allowImportingTsExtensions",
        join(root, ".kb", "sdk-page.d.ts"),
        ...Object.keys(EXAMPLE_EXTENSION).map((file) => join(extDir, file)),
      ],
      { encoding: "utf8" },
    );
    expect(`${checked.stdout}${checked.stderr}`).toBe("");
    expect(checked.status).toBe(0);
  });
});
