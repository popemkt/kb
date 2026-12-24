import { afterEach, describe, expect, onTestFinished, test } from "bun:test";
import { extensionModule, writeTrustedExtension, until } from "@kb/test-kit";
import { present, writesOf } from "@kb/model";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Exit, Fiber, Scope, Stream } from "effect";
import { kbRuntimeLayer } from "../src/layers.ts";
import { openKbEffect } from "../src/open.ts";
import { openKb } from "../src/session.ts";
import { NO_SWITCHES, onWire, type ActionEffectHandler, type EffectStore } from "@kb/contracts";
import { bunFileSystemLayer } from "../src/platform.ts";
import { IN_PROCESS_WIRE, invoke } from "../src/invoke.ts";
import {
  invokeReceiptEffect,
  isEffectNativeAction,
  registryFor,
  resetRegistryCache,
} from "../src/registry.ts";
import type { StoreTx } from "@kb/model";
import { MemoryTxTail } from "@kb/tx-log";

/** Under tests/ so fixture extensions resolve zod via the workspace's node_modules. */
async function tempRoot(): Promise<string> {
  return mkdtemp(join(import.meta.dir, "kb-native-"));
}

let roots: string[] = [];

afterEach(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
  roots = [];
  resetRegistryCache();
});

async function makeRoot(): Promise<string> {
  const root = await tempRoot();
  roots.push(root);
  return root;
}

describe("Effect-native action registry", () => {
  test("core + bundled actions register effect and no Promise handler", async () => {
    const registry = await Effect.runPromise(
      registryFor(null, NO_SWITCHES).pipe(Effect.provide(bunFileSystemLayer)),
    );
    const owned = registry.actions.filter(
      (a) => a.source === "core" || a.source === "ext:docs" || a.source === "ext:canvas",
    );
    expect(owned.length).toBeGreaterThan(0);
    for (const action of owned) {
      expect(isEffectNativeAction(action)).toBe(true);
      expect(action.effect).toBeTypeOf("function");
      expect(action.handler).toBeUndefined();
    }

    // Compile-time seam: ActionEffectHandler is the Effect form.
    const sample: ActionEffectHandler | undefined = present(owned[0], "expected owned[0]").effect;
    expect(sample).toBeDefined();
  });

  test("output its own schema rejects is an internal failure, not a success", async () => {
    const root = await makeRoot();
    const dir = join(root, ".kb", "extensions");
    await mkdir(dir, { recursive: true });
    // Both handler kinds, so neither path can publish an unchecked result.
    await writeTrustedExtension(
      root,
      "liar.ts",
      extensionModule("liar", {
        prelude: `import { z } from "zod";`,
        actions: `[
  {
    id: "native",
    title: "Native liar",
    description: "effect handler whose result breaks its contract",
    mode: { kind: "read" },
    inputSchema: z.object({}),
    outputSchema: z.object({ count: z.number() }),
    effect: () => Effect.succeed({ count: "not a number" }),
  },
  {
    id: "promise",
    title: "Promise liar",
    description: "promise handler whose result breaks its contract",
    mode: { kind: "read" },
    inputSchema: z.object({}),
    outputSchema: z.object({ count: z.number() }),
    handler: async () => ({ count: "not a number" }),
  },
]`,
      }),
    );

    const ctx = await openKb(root);
    for (const id of ["ext.liar.native", "ext.liar.promise"]) {
      const receipt = await invoke(ctx, { id, input: {} });
      expect(receipt.status).toBe("failed");
      if (receipt.status === "failed") {
        expect(receipt.code).toBe("internal");
        expect(receipt.message).toContain(id);
      }
    }
  });

  test("a receipt carries what the output schema produced, not the raw result", async () => {
    const root = await makeRoot();
    const dir = join(root, ".kb", "extensions");
    await mkdir(dir, { recursive: true });
    await writeTrustedExtension(
      root,
      "extra.ts",
      extensionModule("extra", {
        prelude: `import { z } from "zod";`,
        actions: `[
  {
    id: "surplus",
    title: "Surplus",
    description: "returns more than it declares",
    mode: { kind: "read" },
    inputSchema: z.object({}),
    outputSchema: z.object({ kept: z.string() }),
    effect: () => Effect.succeed({ kept: "yes", undeclared: "no" }),
  },
]`,
      }),
    );

    const ctx = await openKb(root);
    const receipt = await invoke(ctx, { id: "ext.extra.surplus", input: {} });
    expect(receipt.status).toBe("succeeded");
    if (receipt.status === "succeeded") {
      expect(receipt.output).toEqual({ kept: "yes" });
    }
  });

  test("legacy Promise extension still succeeds and fails canonically", async () => {
    const root = await makeRoot();
    const dir = join(root, ".kb", "extensions");
    await mkdir(dir, { recursive: true });
    await writeTrustedExtension(
      root,
      "legacy.ts",
      extensionModule("legacy", {
        prelude: `import { z } from "zod";`,
        actions: `[
  {
    id: "ok",
    title: "Ok",
    description: "promise success",
    mode: { kind: "read" },
    inputSchema: z.object({ name: z.string().default("world") }),
    outputSchema: z.object({ message: z.string() }),
    handler: async (_ctx, input) => ({ message: \`hi \${input.name}\` }),
  },
  {
    id: "boom",
    title: "Boom",
    description: "promise typed failure",
    mode: { kind: "read" },
    inputSchema: z.object({}),
    outputSchema: z.object({}),
    handler: async () => {
      const err = new Error("legacy boom");
      (err as { code?: string }).code = "conflict";
      throw err;
    },
  },
]`,
      }),
    );

    const ctx = await openKb(root);
    const ok = await invoke(ctx, {
      id: "ext.legacy.ok",
      input: { name: "ext" },
    });
    expect(ok.status).toBe("succeeded");
    if (ok.status === "succeeded") {
      expect(ok.output).toEqual({ message: "hi ext" });
    }

    const boom = await invoke(ctx, { id: "ext.legacy.boom", input: {} });
    expect(boom.status).toBe("failed");
    if (boom.status === "failed") {
      expect(boom.code).toBe("conflict");
      expect(boom.message).toBe("legacy boom");
    }

    const registry = await Effect.runPromise(
      registryFor(root, NO_SWITCHES).pipe(Effect.provide(bunFileSystemLayer)),
    );
    const legacy = registry.byId.get("ext.legacy.ok");
    expect(legacy?.effect).toBeUndefined();
    expect(legacy?.handler).toBeTypeOf("function");
    expect(isEffectNativeAction(present(legacy, "expected legacy"))).toBe(false);
  });

  test("Layer substitution: native write uses provided KbStore", async () => {
    const root = await makeRoot();
    const ctx = await Effect.runPromise(
      openKbEffect(root).pipe(Effect.provide(bunFileSystemLayer)),
    );

    const commits: StoreTx[] = [];
    const fakeStore: EffectStore = {
      closeEffect: Effect.void,
      path: join(root, ".kb", "nodes.jsonl"),
      changes: Stream.never,
      loadEffect: Effect.succeed(ctx.nodes),
      fingerprint: Effect.succeed(null),
      txTail: new MemoryTxTail(),
      commitEffect: (tx, record) =>
        Effect.sync(() => {
          commits.push(tx);
          return {
            base: null,
            fingerprint: null,
            tx,
            record: Effect.runSync(fakeStore.txTail.append(tx, record)),
            writes: writesOf(tx, (id) => ctx.index.getNode(id)),
          };
        }),
    };

    const receipt = await Effect.runPromise(
      invokeReceiptEffect(
        ctx,
        onWire(IN_PROCESS_WIRE, {
          id: "node.add",
          input: { text: "via-substituted-store", id: "n.layer-sub" },
        }),
      ).pipe(Effect.provide(kbRuntimeLayer({ ...ctx, store: fakeStore }))),
    );
    expect(receipt.status).toBe("succeeded");
    expect(commits.length).toBe(1);
    expect(
      present(commits[0], "expected commits[0]").upserts.some((n) => n.id === "n.layer-sub"),
    ).toBe(true);

    // Reloading through the live store must not see the fake commit.
    const live = await openKb(root);
    expect(live.nodes.some((n) => n.id === "n.layer-sub")).toBe(false);
  });

  test("interrupting a long native handler runs finalizers and skips late writes", async () => {
    const scope = Scope.makeUnsafe();
    onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
    const root = await Effect.runPromise(
      Effect.acquireRelease(Effect.promise(tempRoot), (path) =>
        Effect.promise(() => rm(path, { recursive: true, force: true })),
      ).pipe(Effect.provideService(Scope.Scope, scope)),
    );
    const dir = join(root, ".kb", "extensions");
    await mkdir(dir, { recursive: true });
    const marker = join(root, "finalized.marker");
    const started = join(root, "started.marker");
    const late = join(root, "late.write");
    await writeTrustedExtension(
      root,
      "slow.ts",
      extensionModule("slow", {
        prelude: `import { writeFile } from "node:fs/promises";
import { z } from "zod";`,
        actions: `[
  {
    id: "sleep",
    title: "Sleep",
    description: "long interruptible native handler",
    mode: { kind: "write" },
    inputSchema: z.object({
      marker: z.string(),
      started: z.string(),
      late: z.string(),
    }),
    outputSchema: z.object({ ok: z.boolean() }),
    effect: (input) =>
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => writeFile(input.marker, "finalized")),
        );
        yield* Effect.promise(() => writeFile(input.started, "started"));
        yield* Effect.sleep("30 seconds");
        yield* Effect.promise(() => writeFile(input.late, "should-not-land"));
        return { ok: true };
      }),
  },
]`,
      }),
    );

    const ctx = await openKb(root);
    const fiber = await Effect.runPromise(
      invokeReceiptEffect(
        ctx,
        onWire(IN_PROCESS_WIRE, {
          id: "ext.slow.sleep",
          input: { marker, started, late },
        }),
      ).pipe(Effect.provide(kbRuntimeLayer(ctx)), Effect.forkIn(scope)),
    );
    // Interrupted once the handler says it is running, its finalizer added:
    // interrupted before that, there is rightly no finalizer to run, and how
    // long the extension takes to load is the host's, not the test's. A
    // handler that ends before it gets there ends the wait too.
    await until(
      async () =>
        (await Bun.file(started).exists()) || fiber.pollUnsafe() !== undefined ? true : undefined,
      "the native handler to start or finish",
    );
    await Effect.runPromise(Fiber.interrupt(fiber));
    const exit = await Effect.runPromise(Fiber.await(fiber));
    expect(Exit.hasInterrupts(exit)).toBe(true);

    const markerBody = await Bun.file(marker).text();
    expect(markerBody).toBe("finalized");
    expect(await Bun.file(late).exists()).toBe(false);
  });
});
