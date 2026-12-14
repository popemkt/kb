/**
 * What a repository extension's server code asks of its host while it runs
 * (DESIGN.md → Core boundary & extensions → Extension SDK): a call made
 * inside its own running call (`invokeAction`), whether an action is
 * available there (`actionAvailable`), and a key its manifest declares
 * (`readSecret`). Each runs here through the one-shot invoke edge, the
 * host every command is: a feature is correct when only one-shot commands
 * run (AGENTS.md → Hosts are accelerators).
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeExtension, trustExtension } from "@kb/test-kit";
import { invoke } from "../src/invoke.ts";
import { resetRegistryCache } from "../src/registry.ts";
import { openKb } from "../src/session.ts";

/** The variable the declared secret's reference names, set by this test alone. */
const FX_VARIABLE = "KB_TEST_EXT_HOST_CALLS_FX";
const FX_VALUE = "fx-key-for-tests";

/**
 * The fixture: one action per question, each answering what the host told
 * it, so a test reads the receipt the inner call got. Its plugin context
 * is kept from `apply`, the one way it reads a secret.
 */
const CALLER = `
import { ActionPoint, Effect, actionAvailable, defineExtension, definePlugin, extensionNamespace, guardAction, invokeAction, provideAction, readSecret } from "kb-ext-sdk";
export const declaration = defineExtension({ name: "caller", label: "Caller" });
const any = { parse: (value) => value };
const action = (id, mode, effect) => provideAction({ id, title: id, description: id, mode, inputSchema: any, outputSchema: any, effect });
/** What a guard's own calls got, told back as its refusal, so the call it decides about reports them. */
const probe = (rule) =>
  Effect.gen(function* () {
    const wrote = yield* invokeAction("node.add", { text: "from " + rule });
    const read = yield* invokeAction("node.get", { id: "sys.extensions" });
    const canWrite = yield* actionAvailable("node.add");
    return { decision: "deny", rule, message: [wrote.status === "failed" ? wrote.code : "wrote", read.status, canWrite].join(" ") };
  });
/** What these host calls answer at apply, where no call runs. */
let atApply;
export default definePlugin({
  name: declaration.name,
  namespace: extensionNamespace(declaration.name),
  apply: (ctx) =>
    Effect.gen(function* () {
      atApply = {
        invoked: yield* invokeAction("node.get", { id: "sys.extensions" }),
        available: yield* actionAvailable("node.get"),
        secret: yield* readSecret(ctx, "fx").pipe(Effect.match({ onFailure: (error) => ({ refused: error.message, code: error.code }), onSuccess: () => ({ read: true }) })),
      };
      yield* guardAction(ctx, "ext.caller.guarded", {
        before: (call) => (call.phase === "invoke" ? probe("before") : Effect.succeed({ decision: "allow" })),
      });
      yield* guardAction(ctx, "node.add", {
        commit: (call) => (call.invocation.input.text === "probe the commit" ? probe("commit") : Effect.succeed({ decision: "allow" })),
      });
      yield* guardAction(ctx, "ext.caller.denied", {
        before: () => Effect.succeed({ decision: "deny", rule: "never", message: "never runs" }),
      });
    }).pipe(Effect.andThen(Effect.forEach(
      [
        action("read-calls", { kind: "read" }, ({ id, input }) => invokeAction(id, input ?? {})),
        action("write-calls", { kind: "write" }, ({ id, input }) => invokeAction(id, input ?? {})),
        action("available", { kind: "read" }, ({ id }) => actionAvailable(id)),
        action("write-available", { kind: "write" }, ({ id }) => actionAvailable(id)),
        action("secret", { kind: "read" }, ({ name }) =>
          readSecret(ctx, name).pipe(
            Effect.map((value) => ({ value })),
            Effect.catch((error) => Effect.succeed({ refused: error.message })),
          ),
        ),
        action("forged-secret", { kind: "read" }, ({ name }) =>
          readSecret({ ...ctx }, name).pipe(
            Effect.map((value) => ({ value })),
            Effect.catch((error) => Effect.succeed({ refused: error.message })),
          ),
        ),
        action("asks", { kind: "write", approval: "required" }, () => Effect.succeed("ran")),
        action("guarded", { kind: "write" }, () => Effect.succeed("ran")),
        action("denied", { kind: "write" }, () => Effect.succeed("ran")),
        action("recurse", { kind: "read" }, () =>
          invokeAction("ext.caller.recurse", {}).pipe(
            Effect.map((receipt) => (receipt.status === "succeeded" ? receipt.output : receipt)),
          ),
        ),
        action("at-apply", { kind: "read" }, () => Effect.succeed(atApply)),
        action("must-read", { kind: "read" }, ({ name }) => readSecret(ctx, name)),
      ],
      (entry) => ctx.contribute(ActionPoint, entry),
      { discard: true },
    ))),
});
`;

/** Its manifest: one secret with a reference, one without. */
const MANIFEST = {
  description: "Calls its host",
  capabilities: {
    page: "none",
    secrets: [
      { name: "fx", why: "to read rates", ref: `env:${FX_VARIABLE}` },
      { name: "said", why: "declared, with no reference" },
    ],
  },
};

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

/** A fresh root holding the fixture, with `manifest` beside it, trusted here. */
async function callerRoot(manifest: object = MANIFEST): Promise<string> {
  resetRegistryCache();
  const root = await mkdtemp(join(tmpdir(), "kb-ext-host-calls-"));
  roots.push(root);
  await writeExtension(root, "caller.ts", CALLER);
  await writeFile(
    join(root, ".kb", "extensions", "caller.manifest.json"),
    JSON.stringify(manifest),
  );
  await trustExtension(root, "caller.ts");
  return root;
}

const ROOT = await callerRoot();
// Each test runs with its own data, trust included (the test home), so the root is trusted in each.
beforeEach(async () => {
  await trustExtension(ROOT, "caller.ts");
});

/** What the fixture's action `id` answered, given `input`. */
async function answer(id: string, input: object, approved?: boolean): Promise<unknown> {
  const ctx = await openKb(ROOT);
  const receipt = await invoke(ctx, {
    id: `ext.caller.${id}`,
    input,
    ...(approved === undefined ? {} : { approved }),
  });
  if (receipt.status !== "succeeded") throw new Error(`${id} failed: ${receipt.message}`);
  return receipt.output;
}

describe("invokeAction, from a repository extension's action", () => {
  test("a write action's call writes, as its caller", async () => {
    const added = await answer("write-calls", { id: "node.add", input: { text: "from a write" } });
    expect(added).toMatchObject({ status: "succeeded", id: "node.add" });
  });

  test("a read action reaches reads and is refused a write: invoke lends it no write power", async () => {
    expect(await answer("read-calls", { id: "kb.manifest" })).toMatchObject({
      status: "succeeded",
    });
    expect(
      await answer("read-calls", { id: "node.add", input: { text: "from a read" } }),
    ).toMatchObject({ status: "failed", code: "forbidden" });
  });

  test("a call needing approval has it only when the running call does", async () => {
    expect(await answer("write-calls", { id: "ext.caller.asks" })).toMatchObject({
      status: "failed",
      code: "approval_required",
    });
    expect(await answer("write-calls", { id: "ext.caller.asks" }, true)).toMatchObject({
      status: "succeeded",
      output: "ran",
    });
  });

  test("an action no host offers here fails by name", async () => {
    expect(await answer("write-calls", { id: "ext.agent.complete" })).toMatchObject({
      status: "failed",
      code: "unknown_action",
    });
  });
});

describe("invokeAction, from code that decides about a call", () => {
  test("a before guard on a write reads, and cannot write before the call it decides about is allowed", async () => {
    const ctx = await openKb(ROOT);
    const receipt = await invoke(ctx, { id: "ext.caller.guarded", input: {} });
    expect(receipt).toMatchObject({ status: "failed", message: "forbidden succeeded false" });
  });

  test("a commit guard reads, and cannot commit in the middle of the commit it decides about", async () => {
    const receipt = await answer("write-calls", {
      id: "node.add",
      input: { text: "probe the commit" },
    });
    expect(receipt).toMatchObject({ status: "failed", message: "forbidden succeeded false" });
  });

  test("a call refused by a guard is refused, and is not available", async () => {
    expect(await answer("write-calls", { id: "ext.caller.denied" })).toMatchObject({
      status: "failed",
      code: "forbidden",
    });
    expect(await answer("available", { id: "ext.caller.denied" })).toBe(false);
  });

  test("calls nest no deeper than the invoke core allows", async () => {
    expect(await answer("recurse", {})).toMatchObject({
      status: "failed",
      code: "internal",
      message: expect.stringContaining("calls nest deeper than 16"),
    });
  });

  test("at apply, where no call runs, nothing is invoked and nothing is available", async () => {
    expect(await answer("at-apply", {})).toMatchObject({
      invoked: { status: "failed", code: "forbidden" },
      available: false,
    });
  });
});

describe("actionAvailable, from a repository extension's action", () => {
  test("is true for what this host offers, and false for what it does not, which a call refuses", async () => {
    expect(await answer("available", { id: "node.get" })).toBe(true);
    // A read action reaches reads alone: a write is not available to it.
    expect(await answer("available", { id: "ext.caller.asks" })).toBe(false);
    expect(await answer("write-available", { id: "ext.caller.asks" })).toBe(true);
    // No one-shot command hosts the agent: its completion is kb ui's.
    expect(await answer("available", { id: "ext.agent.complete" })).toBe(false);
    expect(await answer("available", { id: "ext.nobody.anything" })).toBe(false);
  });
});

describe("readSecret, from a repository extension's action", () => {
  test("reads the key its manifest declares, from the reference declared with it", async () => {
    process.env[FX_VARIABLE] = FX_VALUE;
    try {
      expect(await answer("secret", { name: "fx" })).toEqual({ value: FX_VALUE });
    } finally {
      delete process.env[FX_VARIABLE];
    }
  });

  test("refuses a name it does not declare, and one declared with no reference", async () => {
    expect(await answer("secret", { name: "HOME" })).toEqual({
      refused: "HOME: caller does not declare it in its manifest's capabilities.secrets",
    });
    expect(await answer("secret", { name: "said" })).toEqual({
      refused: "said: caller's manifest declares it with no reference to read it from",
    });
  });

  test("names the reference when the key is not set, never a value", async () => {
    delete process.env[FX_VARIABLE];
    expect(await answer("secret", { name: "fx" })).toEqual({
      refused: `the environment variable ${FX_VARIABLE} is not set`,
    });
  });

  test("refuses a context no kernel handed it: another plugin's name cannot be claimed", async () => {
    process.env[FX_VARIABLE] = FX_VALUE;
    try {
      expect(await answer("forged-secret", { name: "fx" })).toEqual({
        refused: "fx: secrets are read through a live plugin's own context",
      });
    } finally {
      delete process.env[FX_VARIABLE];
    }
  });

  test("an action's effect that yields a read fails with it, coded, naming the reference", async () => {
    delete process.env[FX_VARIABLE];
    const ctx = await openKb(ROOT);
    expect(await invoke(ctx, { id: "ext.caller.must-read", input: { name: "fx" } })).toMatchObject({
      status: "failed",
      code: "not_found",
      message: `the environment variable ${FX_VARIABLE} is not set`,
    });
  });

  test("at apply, which binds no secret source, a declared key is not read", async () => {
    process.env[FX_VARIABLE] = FX_VALUE;
    try {
      resetRegistryCache();
      expect(await answer("at-apply", {})).toMatchObject({ secret: { code: "not_found" } });
      expect(JSON.stringify(await answer("at-apply", {}))).not.toContain(FX_VALUE);
    } finally {
      delete process.env[FX_VARIABLE];
    }
  });

  test("a manifest that declares no secrets, or none, reads none", async () => {
    for (const capabilities of [{ page: "none" }, { page: "none", secrets: [] }]) {
      const root = await callerRoot({ description: "Calls its host", capabilities });
      const ctx = await openKb(root);
      process.env[FX_VARIABLE] = FX_VALUE;
      try {
        const receipt = await invoke(ctx, { id: "ext.caller.secret", input: { name: "fx" } });
        expect(receipt).toMatchObject({
          status: "succeeded",
          output: {
            refused: "fx: caller does not declare it in its manifest's capabilities.secrets",
          },
        });
      } finally {
        delete process.env[FX_VARIABLE];
      }
    }
  });
});
