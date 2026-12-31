import { NO_SWITCHES } from "@kb/contracts";
import type { FootprintRow } from "@kb/contracts";
import { describe, expect, test, afterEach } from "bun:test";
import { Effect } from "effect";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { openKb, invoke, registryFor, resetRegistryCache, bunFileSystemLayer } from "@kb/runtime";
import { BUNDLED_FAMILIES } from "@kb/bundled";
import { kbManifestDef } from "@kb/operations";
import { main } from "../src/cli.ts";
import { removalLines, removalQuestion } from "../src/commands/extensions.ts";
import {
  extensionModule,
  writeExtension as writeUntrustedExtension,
  writeTrustedExtension,
} from "@kb/test-kit";

// Roots live under tests/ (not os tmpdir) so fixture extensions resolve
// "zod" through the workspace's node_modules.
let roots: string[] = [];

async function tempRoot(): Promise<string> {
  const root = await mkdtemp(join(import.meta.dir, "kb-ext-"));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
  roots = [];
  resetRegistryCache();
});

const HELLO_EXT = extensionModule("hello", {
  prelude: `import { z } from "zod";`,
  actions: `[
  {
    id: "greet",
    title: "Greet",
    description: "test extension action",
    mode: { kind: "read" },
    inputSchema: z.object({ name: z.string().default("world") }),
    outputSchema: z.object({ message: z.string() }),
    handler: async (_ctx, input) => ({ message: \`hello \${input.name}\` }),
  },
]`,
});

/** A repository extension its owner wrote and trusted. */
async function writeExtension(root: string, file: string, content: string): Promise<void> {
  await writeTrustedExtension(root, file, content);
}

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

describe("extension loading", () => {
  test("repo extension registers under ext.<file>.<action> and invokes", async () => {
    const root = await tempRoot();
    await writeExtension(root, "hello.ts", HELLO_EXT);
    const ctx = await openKb(root);

    const receipt = await invoke(ctx, {
      id: "ext.hello.greet",
      input: { name: "kb" },
    });
    expect(receipt.status).toBe("succeeded");
    if (receipt.status === "succeeded") {
      expect(receipt.output).toEqual({ message: "hello kb" });
    }

    const registry = await Effect.runPromise(
      registryFor(root, NO_SWITCHES).pipe(Effect.provide(bunFileSystemLayer)),
    );
    const ids = registry.manifestEntries().map((e) => e.id);
    expect(ids).toContain("ext.hello.greet");
    const hello = registry.extensions.find((e) => e.name === "hello");
    expect(hello?.actions.map((a) => a.def.id)).toEqual(["ext.hello.greet"]);
  });

  test("kb.manifest reports every bundled family, then a repository extension by its file", async () => {
    const root = await tempRoot();
    await writeExtension(root, "hello.ts", HELLO_EXT);
    const ctx = await openKb(root);

    const receipt = await invoke(ctx, { id: "kb.manifest", input: {} });
    expect(receipt.status).toBe("succeeded");
    const { extensions } = kbManifestDef.outputSchema.parse(
      receipt.status === "succeeded" ? receipt.output : null,
    );
    expect(extensions.map(({ name, source }) => `${name} (${source})`)).toEqual([
      ...BUNDLED_FAMILIES.map(({ name }) => `${name} (bundled)`),
      `hello (${join(root, ".kb", "extensions", "hello.ts")})`,
    ]);
    const hello = extensions.find(({ name }) => name === "hello");
    expect(hello).toMatchObject({ label: "hello", enabled: true, origin: { kind: "own" } });
    expect(hello?.required).toBeUndefined();
    expect(extensions.find(({ name }) => name === "docs")).toMatchObject({
      origin: { kind: "bundled" },
      required: expect.stringContaining("templates"),
    });
  });

  test("a repository extension that declares no switch can still be switched off, and back on", async () => {
    const root = await tempRoot();
    await writeExtension(root, "hello.ts", HELLO_EXT);
    const ctx = await openKb(root);
    const listed = async () => {
      const receipt = await invoke(ctx, { id: "kb.manifest", input: {} });
      const { extensions } = kbManifestDef.outputSchema.parse(
        receipt.status === "succeeded" ? receipt.output : null,
      );
      const manifest = receipt.status === "succeeded" ? receipt.output : null;
      return {
        enabled: extensions.find(({ name }) => name === "hello")?.enabled,
        greets: JSON.stringify(manifest).includes("ext.hello.greet"),
      };
    };
    expect(await listed()).toEqual({ enabled: true, greets: true });
    expect(
      await invoke(ctx, { id: "extension.switch", input: { name: "hello", on: false } }),
    ).toMatchObject({ status: "succeeded" });
    expect(await listed()).toEqual({ enabled: false, greets: false });
    expect(
      await invoke(ctx, { id: "extension.switch", input: { name: "hello", on: true } }),
    ).toMatchObject({ status: "succeeded" });
    expect(await listed()).toEqual({ enabled: true, greets: true });
  });

  test("a repository extension kb has not loaded yet has its node, so its switch is written like any other, and holds once it is trusted", async () => {
    const root = await tempRoot();
    await writeUntrustedExtension(root, "hello.ts", HELLO_EXT);
    const ctx = await openKb(root);
    // Untrusted, its code never ran, but kb selects it, so its node is under sys.extensions.
    expect(ctx.index.getNode("sys.extensions")?.children).toContain("sys.extension.hello");
    expect(
      await invoke(ctx, { id: "extension.switch", input: { name: "hello", on: false } }),
    ).toMatchObject({ status: "succeeded", output: { name: "hello", on: false } });

    await writeExtension(root, "hello.ts", HELLO_EXT);
    resetRegistryCache();
    const receipt = await invoke(ctx, { id: "kb.manifest", input: {} });
    const { extensions } = kbManifestDef.outputSchema.parse(
      receipt.status === "succeeded" ? receipt.output : null,
    );
    expect(extensions.find(({ name }) => name === "hello")).toMatchObject({ enabled: false });
    expect(JSON.stringify(receipt)).not.toContain("ext.hello.greet");
  });

  test("broken extension warns + skips; core and other extensions survive", async () => {
    const root = await tempRoot();
    await writeExtension(root, "broken.ts", 'throw new Error("boom");\n');
    await writeExtension(root, "shapeless.ts", "export default { not: 'a plugin' };\n");
    await writeExtension(root, "hello.ts", HELLO_EXT);
    const ctx = await openKb(root);

    const registry = await Effect.runPromise(
      registryFor(root, NO_SWITCHES).pipe(Effect.provide(bunFileSystemLayer)),
    );
    expect(registry.failures.map((f) => f.file).toSorted()).toEqual(["broken.ts", "shapeless.ts"]);

    const greet = await invoke(ctx, { id: "ext.hello.greet", input: {} });
    expect(greet.status).toBe("succeeded");

    const add = await invoke(ctx, {
      id: "node.add",
      input: { text: "core still works" },
    });
    expect(add.status).toBe("succeeded");
  });

  test("unknown ids still fail with unknown_action", async () => {
    const root = await tempRoot();
    const ctx = await openKb(root);
    const receipt = await invoke(ctx, { id: "ext.nope.missing", input: {} });
    expect(receipt.status).toBe("failed");
    if (receipt.status === "failed") {
      expect(receipt.code).toBe("unknown_action");
    }
  });
});

describe("bundled docs extension", () => {
  test("legacy ids and ext.docs.* both invoke the bundled path", async () => {
    const root = await tempRoot();
    const ctx = await openKb(root);

    for (const id of ["docs.check", "ext.docs.check"]) {
      const receipt = await invoke(ctx, { id, input: {} });
      expect(receipt.status).toBe("succeeded");
      if (receipt.status === "succeeded") {
        expect(receipt.output).toEqual({ clean: true, views: [], warnings: [] });
      }
    }

    const materialize = await invoke(ctx, {
      id: "docs.materialize",
      input: {},
    });
    expect(materialize.status).toBe("succeeded");

    const registry = await Effect.runPromise(
      registryFor(root, NO_SWITCHES).pipe(Effect.provide(bunFileSystemLayer)),
    );
    const alias = registry.manifestEntries().find((e) => e.id === "docs.check");
    expect(alias?.aliasOf).toBe("ext.docs.check");
  });
});

describe("kb ext list", () => {
  test("previews a switch in text and JSON without writing it", async () => {
    const root = await tempRoot();
    const args = ["--root", root];
    const human = await runCli([...args, "ext", "impact", "code"]);
    expect(human.code).toBe(0);
    expect(human.out).toContain("Pauses canvas/scripts (registry)");
    const machine = await runCli([...args, "--json", "ext", "impact", "code", "--on"]);
    expect(machine.code).toBe(0);
    expect(JSON.parse(machine.out)).toMatchObject({
      status: "succeeded",
      id: "extension.impact",
      output: { on: true, resumes: [], degrades: [], pauses: [] },
    });
  });

  test("lists bundled + repo extensions, human and JSON", async () => {
    const root = await tempRoot();
    await writeExtension(root, "hello.ts", HELLO_EXT);
    await writeExtension(root, "broken.ts", 'throw new Error("boom");\n');

    const human = await runCli(["--root", root, "ext", "list"]);
    expect(human.code).toBe(0);
    expect(human.out).toContain("docs (bundled)");
    expect(human.out).toContain("locks (bundled)");
    expect(human.out).toContain("tags (bundled)");
    expect(human.out).toContain("canvas (bundled)");
    expect(human.out).toContain("ext.docs.materialize (alias: docs.materialize)");
    expect(human.out).toContain("ext.canvas.tx.apply");
    expect(human.out).toContain("ext.hello.greet");
    expect(human.out).toContain("! broken.ts");
    // An optional family the store has not switched on is listed, as off.
    expect(human.out).toContain("lab (bundled, off)");

    resetRegistryCache();
    const json = await runCli(["--root", root, "--json", "ext", "list"]);
    expect(json.code).toBe(0);
    const parsed = JSON.parse(json.out) as {
      status: string;
      output: {
        extensions: { name: string; actions: { id: string }[] }[];
        failures: { file: string }[];
      };
    };
    expect(parsed.status).toBe("succeeded");
    const names = parsed.output.extensions.map((e) => e.name).toSorted();
    expect(names).toEqual([
      "atlas",
      "backdrops",
      "broken",
      "canvas",
      "chart",
      "check",
      "code",
      "collections",
      "days",
      "docs",
      "gallery",
      "governance",
      "graph",
      "hello",
      "lab",
      "locations",
      "locks",
      "ontologies",
      "outline",
      "tags",
      "themes",
      "transistor",
      "yorha",
      "zzz",
    ]);
    expect(parsed.output.failures.map((f) => f.file)).toEqual(["broken.ts"]);
    expect(parsed.output.extensions.find((row) => row.name === "broken")).toMatchObject({
      enabled: false,
      trusted: true,
      origin: { kind: "own" },
      actions: [],
    });
  });

  test("shows each family's tags and each interception point's listeners in order", async () => {
    const root = await tempRoot();
    await writeExtension(root, "hello.ts", HELLO_EXT);
    await mkdir(join(root, ".kb", "extensions"), { recursive: true });
    await writeFile(join(root, ".kb", "extensions", "stranger.ts"), HELLO_EXT);
    const json = await runCli(["--root", root, "--json", "ext", "list"]);
    expect(json.code).toBe(0);
    const { output } = JSON.parse(json.out) as {
      output: {
        extensions: {
          name: string;
          source: string;
          digest?: string;
          tags: string[];
          declares: [];
          uses: [];
          injects: unknown[];
          provides: string[];
        }[];
        points: { point: string; listeners: { owner: string; id: string; match: string }[] }[];
        checks: { family: string; kind: string }[];
        failures: { file: string; error: string }[];
      };
    };
    // A repository extension is listed with the digest it was trusted at; one not trusted, as refused.
    const hello = output.extensions.find((e) => e.name === "hello");
    expect(hello?.digest).toMatch(/^sha256:/);
    expect(output.extensions.find((e) => e.name === "outline")?.digest).toBeUndefined();
    expect(output.failures.map(({ file }) => file)).toEqual(["stranger.ts"]);
    expect(output.failures[0]?.error).toContain("not trusted");
    const tagsOf = (name: string) => output.extensions.find((e) => e.name === name)?.tags;
    expect(tagsOf("docs")).toEqual(["core"]);
    expect(tagsOf("outline")).toEqual(["outline"]);
    expect(tagsOf("governance")).toEqual(["governance"]);
    expect(tagsOf("canvas")).toEqual(["canvas"]);
    const guards = output.points.find(({ point }) => point === "action/guard")?.listeners;
    // Checks come from the composed rules. The guards here decide about calls.
    expect(guards?.map(({ id }) => id)).toEqual([
      "node.lock-approval",
      "node.unlock-approval",
      "lock.release-approval",
      "lock.adopt-approval",
      "extension.remove-approval",
      "extension.remove.delete-approval",
      "ext.code.script-run",
    ]);
    expect(output.checks).toEqual(
      expect.arrayContaining([
        { family: "core", kind: "validation" },
        { family: "locks", kind: "permission" },
        { family: "days", kind: "validation" },
        { family: "canvas", kind: "validation" },
        { family: "outline", kind: "validation" },
      ]),
    );
    expect(output.checks).toHaveLength(5);

    resetRegistryCache();
    const human = await runCli(["--root", root, "ext", "list"]);
    expect(human.out).toContain("\n  tags: core\n");
    expect(human.out).toContain(
      "action/guard (registry): list, T3, registry/page; strictest verdict",
    );
    expect(human.out).toContain("  1. node.lock-approval (core) on node.lock");
    expect(human.out).toContain("  2. node.unlock-approval (core) on node.unlock");
    expect(human.out).toContain("  3. lock.release-approval (core) on lock.release");
    expect(human.out).toContain("  4. lock.adopt-approval (core) on lock.adopt");
    expect(human.out).toContain("  7. ext.code.script-run (code)");
    for (const { family, kind } of output.checks)
      expect(human.out).toContain(`check (${family}): ${kind}`);
  });
});

describe("kb ext footprint", () => {
  test("prints what a family seeds and what it registered, and only its seed while it is off", async () => {
    const root = await tempRoot();
    const canvas = await runCli(["--root", root, "--json", "ext", "footprint", "canvas"]);
    expect(canvas.code).toBe(0);
    const rows = (
      JSON.parse(canvas.out) as {
        output: { rows: FootprintRow[] };
      }
    ).output.rows;
    expect(rows).toContainEqual({
      family: "canvas",
      kind: "sys.field",
      id: "sys.f.canvas",
      enabled: true,
      source: "seed",
    });
    expect(rows).toContainEqual({
      family: "canvas",
      kind: "kb.actions",
      id: "ext.canvas.tx.apply",
      enabled: true,
      source: "registry",
    });

    const lab = await runCli(["--root", root, "ext", "footprint", "lab"]);
    expect(lab.code).toBe(0);
    expect(lab.out.trim().split("\n")).toEqual([
      "lab (off): 1 contributed",
      "  seed     node           sys.view.lab.page",
    ]);

    const listed = await runCli(["--root", root, "ext", "list"]);
    expect(listed.out).toContain(`canvas (bundled) — contributes ${rows.length}`);

    const unknown = await runCli(["--root", root, "ext", "footprint", "nope"]);
    expect(unknown.code).toBe(1);
    expect(unknown.out).toContain("no extension named nope");
  });
});

describe("kb ext settings", () => {
  test("lists each extension's settings with their values, and a write shows in the next listing", async () => {
    const root = await tempRoot();
    const all = await runCli(["--root", root, "--json", "ext", "settings"]);
    expect(all.code).toBe(0);
    const extensions = (
      JSON.parse(all.out) as {
        output: {
          extensions: {
            name: string;
            settings: { field: string; values: unknown[]; options: { label: string }[] }[];
          }[];
        };
      }
    ).output.extensions;
    const core = extensions.find((e) => e.name === "core");
    const strength = core?.settings.find((s) => s.field === "sys.f.backdrop.strength");
    expect(strength?.values).toEqual([]);
    expect(strength?.options.map((o) => o.label)).toEqual(["subtle", "soft", "vivid"]);
    // The switch is extension.switch's, never listed as a setting.
    expect(extensions.flatMap((e) => e.settings.map((s) => s.field))).not.toContain(
      "sys.f.extension.enabled",
    );
    expect(extensions.find((e) => e.name === "graph")?.settings.map((s) => s.field)).toContain(
      "sys.f.graph.suggest-relations",
    );

    const set = await runCli([
      "--root",
      root,
      "set",
      "sys.extension.core",
      "sys.f.backdrop.strength",
      "sys.backdrop-strength.vivid",
    ]);
    expect(set.code).toBe(0);
    const human = await runCli(["--root", root, "ext", "settings", "core"]);
    expect(human.code).toBe(0);
    expect(human.out).toContain("core (sys.extension.core)");
    expect(human.out).toMatch(
      /sys\.f\.backdrop\.strength {2}ref {2}= sys\.backdrop-strength\.vivid/,
    );
    expect(human.out).toContain("options: subtle (sys.backdrop-strength.subtle)");

    const unknown = await runCli(["--root", root, "ext", "settings", "nope"]);
    expect(unknown.code).toBe(1);
    expect(unknown.out).toContain("no extension named nope");
  });
});

/** `kb ext validate` as it is run: from inside the checkout it admits. */
async function validateIn(
  root: string,
  ...flags: string[]
): Promise<{ code: number; out: string }> {
  const was = process.cwd();
  process.chdir(root);
  try {
    return await runCli([...flags, "ext", "validate"]);
  } finally {
    process.chdir(was);
  }
}

describe("kb ext validate", () => {
  test("admits a root whose extensions all load, trusted or not", async () => {
    const root = await tempRoot();
    await mkdir(join(root, ".kb"), { recursive: true });
    await writeUntrustedExtension(root, "hello.ts", HELLO_EXT);
    expect(await validateIn(root)).toEqual({ code: 0, out: "kb extensions: all admitted\n" });
  });

  test("fails on a module that would be skipped, naming it, and prints each failure once", async () => {
    const root = await tempRoot();
    await writeUntrustedExtension(root, "hello.ts", HELLO_EXT);
    await writeUntrustedExtension(root, "broken.ts", 'throw new Error("boom");\n');
    const errors: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk: unknown) => {
      errors.push(String(chunk));
      return true;
    };
    try {
      const human = await validateIn(root);
      expect(human.code).toBe(1);
      expect(human.out).toContain("broken.ts");
      expect(human.out).not.toContain("hello.ts");
    } finally {
      process.stderr.write = write;
    }
    expect(errors.join("")).not.toContain("broken.ts");
    const json = await validateIn(root, "--json");
    expect(json.code).toBe(1);
    const parsed = JSON.parse(json.out) as {
      status: string;
      id: string;
      details: { failures: { file: string }[] };
    };
    expect(parsed).toMatchObject({ status: "failed", id: "ext.validate" });
    expect(parsed.details.failures.map(({ file }) => file)).toEqual(["broken.ts"]);
  });

  test("a file kb would never discover fails the gate", async () => {
    const root = await tempRoot();
    await writeUntrustedExtension(root, "hello.tsx", HELLO_EXT);
    const human = await validateIn(root);
    expect(human.code).toBe(1);
    expect(human.out).toContain("hello.tsx");
  });

  test("refuses a root --root names that it is not run inside, and runs none of its code", async () => {
    const root = await tempRoot();
    const mark = join(root, "ran");
    await writeUntrustedExtension(
      root,
      "marks.ts",
      `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(mark)}, "ran");\n${extensionModule("marks")}`,
    );
    const refused = await runCli(["--root", root, "--json", "ext", "validate"]);
    expect(refused.code).toBe(1);
    expect(JSON.parse(refused.out)).toMatchObject({ status: "failed", code: "forbidden" });
    expect(existsSync(mark)).toBe(false);
    // From inside it, the same root is admitted, and its code runs.
    expect((await validateIn(root, "--root", root)).code).toBe(0);
    expect(existsSync(mark)).toBe(true);
  });
});

test("marketplace add derives the explicit replace switch from its action schema", async () => {
  const root = await tempRoot();
  const result = await runCli([
    "--root",
    root,
    "--json",
    "ext",
    "marketplace",
    "add",
    "invalid-source",
    "--replace",
  ]);
  expect(result.code).toBe(1);
  expect(JSON.parse(result.out)).toMatchObject({
    status: "failed",
    code: "invalid_input",
    message: expect.stringContaining("expected github:"),
  });
});

test("remove says when the scope has no installation", async () => {
  const root = await tempRoot();
  await openKb(root);
  for (const name of ["nosuch", "core", "constructor"]) {
    const result = await runCli(["--root", root, "ext", "remove", name]);
    expect(result.code).toBe(0);
    expect(result.out).toContain(`Nothing to uninstall for ${name} in the store scope.`);
  }
});

test("removalLines and removalQuestion render structured facts cleanly", () => {
  const base = {
    confirm: "sha256:abc",
    trash: false,
    remove: [
      {
        id: "n.1",
        text: "Expense",
        code: "untouched" as const,
        reason: "not changed by others",
        selectable: false,
      },
      {
        id: "n.pin",
        text: "",
        code: "pin_of_removed" as const,
        reason: "pin of removed note",
        selectable: false,
      },
    ],
    keep: [],
    lift: [],
    permanent: ["n.1", "n.pin"],
    counts: { remove: 2, keep: 0 },
    facts: {
      backupExcludes: ["saved query files", "pages", "page settings", "extensions", "attachments"],
      backupsKept: 3,
      unseenEdits: ["edits by hand in nodes.jsonl", "edits by older kb versions"],
      retainedLocks: false,
      installed: true,
    },
  };
  const lines = removalLines(base, "kitty").join("\n");
  expect(lines).toContain("Delete for good (2)");
  expect(lines).toContain('n.1  "Expense" — not changed by others');
  expect(lines).toContain('n.pin  "" — pin of removed note');
  expect(lines).toContain(
    "excludes saved query files, pages, page settings, extensions, attachments",
  );
  expect(lines).toContain("gone once 3 newer backups exist unless pinned (backup pin)");
  expect(lines).toContain("“Not changed by others” includes what you typed in kitty's own screens");
  expect(lines).not.toContain("Retained locks stay in effect");
  expect(lines).not.toContain("Local file");
  expect(removalQuestion(base, "kitty")).toBe("Delete 2 nodes for good and uninstall kitty?");

  const localPlan = {
    ...base,
    trash: true,
    counts: { remove: 1, keep: 1 },
    facts: {
      ...base.facts,
      installed: false,
      retainedLocks: true,
      origin: { kind: "own" as const },
      source: "/repo/.kb/extensions/kitty.ts",
    },
  };
  const localLines = removalLines(localPlan, "kitty").join("\n");
  expect(localLines).toContain("Local file /repo/.kb/extensions/kitty.ts stays");
  expect(localLines).toContain(
    "Retained locks stay in effect. Run kb ext release kitty to release them.",
  );
  expect(removalQuestion(localPlan, "kitty")).toBe("Move 1 node to Trash for kitty?");
});
