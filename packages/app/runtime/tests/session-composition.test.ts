/** A seed can change files; one invocation still uses one schema/registry snapshot. */
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, Tracer } from "effect";
import { ExtensionStorage } from "@kb/contracts";
import { extensionStorageLayer } from "@kb/workspace-fs";
import { extensionModule, writeTrustedExtension } from "@kb/test-kit";
import {
  openKb,
  bunFileSystemLayer,
  invoke,
  kbRuntimeLayer,
  registryFor,
  sessionRegistry,
  resetRegistryCache,
} from "../src/index.ts";

test("a lock changed while seeding takes effect on the next composition, never with the previous schema", async () => {
  const at = await mkdtemp(join(tmpdir(), "kb-composition-snapshot-"));
  const root = join(at, "root");
  const before = join(at, "before");
  const after = join(at, "after");
  const beta = join(root, "beta");
  const actions = `[{id:"version",title:"Version",description:"Synthetic",mode:{kind:"read"},inputSchema:{parse:x=>x},outputSchema:{parse:x=>x},handler:async()=>1}]`;
  const withSelection = (dir: string) =>
    Effect.runPromise(
      Effect.flatMap(ExtensionStorage, (storage) =>
        storage.mutate((tx) =>
          tx.update(root, "local", (held) => ({
            ...held,
            links: [join(dir, ".kb", "extensions")],
          })),
        ),
      ).pipe(Effect.provide(extensionStorageLayer.pipe(Layer.provide(bunFileSystemLayer)))),
    );
  try {
    await writeTrustedExtension(before, "alpha.ts", extensionModule("alpha", { actions }));
    await writeTrustedExtension(
      beta,
      "beta.ts",
      extensionModule("beta", {
        declaration: `{name:"beta",label:"Beta",seed:at=>[{id:"beta.seed",text:"Synthetic",props:{},children:[],createdAt:at,updatedAt:at}]}`,
        actions,
      }),
    );
    const lock = JSON.stringify({
      version: 1,
      extensions: {},
      marketplaces: {},
      links: ["beta/.kb/extensions"],
    });
    await writeTrustedExtension(
      after,
      "alpha.ts",
      extensionModule("alpha", {
        prelude: `import {writeFileSync} from "node:fs";`,
        declaration: `{name:"alpha",label:"Alpha",seed:at=>{writeFileSync(${JSON.stringify(join(root, ".kb", "extensions.lock.json"))},${JSON.stringify(lock)});return [];}}`,
        actions,
      }),
    );
    await withSelection(before);
    const ctx = await openKb(root);
    await withSelection(after);
    const first = await Effect.runPromise(
      sessionRegistry(ctx).pipe(Effect.provide(bunFileSystemLayer)),
    );
    expect(first.manifestEntries().some((action) => action.id === "ext.beta.version")).toBe(false);
    expect(ctx.index.getNode("beta.seed")).toBeUndefined();
    const next = await Effect.runPromise(
      sessionRegistry(ctx).pipe(Effect.provide(bunFileSystemLayer)),
    );
    expect(next.manifestEntries().some((action) => action.id === "ext.beta.version")).toBe(true);
    expect(ctx.index.getNode("beta.seed")).toBeDefined();
  } finally {
    resetRegistryCache();
    await rm(at, { recursive: true, force: true });
  }
});

test("a registry composed for a root mid-session is the session's own, whatever its store switched", async () => {
  const root = await mkdtemp(join(tmpdir(), "kb-composition-switched-"));
  try {
    const ctx = await openKb(root);
    // Off as it ships, so a registry blind to the switches would leave it out.
    const on = await invoke(ctx, { id: "extension.switch", input: { name: "lab", on: true } });
    expect(on.status).toBe("succeeded");
    const session = await Effect.runPromise(
      sessionRegistry(ctx).pipe(Effect.provide(bunFileSystemLayer)),
    );
    const composed = await Effect.runPromise(
      registryFor(root, (id) => ctx.index.getNode(id)).pipe(Effect.provide(bunFileSystemLayer)),
    );
    expect(composed).toBe(session);
  } finally {
    resetRegistryCache();
    await rm(root, { recursive: true, force: true });
  }
});

test("a session's runtime is composed over one registry: its families are read once, not once per service", async () => {
  const root = await mkdtemp(join(tmpdir(), "kb-composition-once-"));
  try {
    const ctx = await openKb(root);
    const spans: string[] = [];
    const recording = Tracer.make({
      span: (options) => {
        spans.push(options.name);
        return new Tracer.NativeSpan(options);
      },
    });
    await Effect.runPromise(
      Effect.void.pipe(Effect.provide(kbRuntimeLayer(ctx)), Effect.withTracer(recording)),
    );
    expect(spans.filter((name) => name === "kb.reconcileSessionSchema")).toHaveLength(1);
    expect(spans.filter((name) => name === "kb.rootFamilies")).toHaveLength(1);
  } finally {
    resetRegistryCache();
    await rm(root, { recursive: true, force: true });
  }
});
