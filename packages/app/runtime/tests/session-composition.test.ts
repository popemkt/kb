/**
 * What a session composes for a call: one schema and registry snapshot per
 * invocation, even when a seed changes files; whatever the disk and the
 * store say at that call; over services the session's calls share.
 */
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Layer, Tracer } from "effect";
import {
  CodeTrust,
  ExtensionStorage,
  KbRoots,
  SavedQueries,
  type ActionHandlerEnv,
} from "@kb/contracts";
import { DataDirectory, currentData, extensionStorageLayer } from "@kb/workspace-fs";
import { extensionModule, writeTrustedExtension } from "@kb/test-kit";
import {
  openKb,
  bunFileSystemLayer,
  invoke,
  invokeReceiptEffect,
  IN_PROCESS_WIRE,
  kbRuntimeLayer,
  registryFor,
  sessionRegistry,
  resetRegistryCache,
} from "../src/index.ts";
import { settled } from "./settled.ts";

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

const VERSION_ACTION = `[{id:"version",title:"Version",description:"Synthetic",mode:{kind:"read"},inputSchema:{parse:x=>x},outputSchema:{parse:x=>x},handler:async()=>1}]`;

test("a call reads the disk and the store as they are, whatever the session kept from the calls before", async () => {
  const root = await mkdtemp(join(tmpdir(), "kb-composition-next-"));
  try {
    const lock = join(root, ".kb", "extensions.lock.json");
    await writeTrustedExtension(
      root,
      "own.ts",
      extensionModule("own", { actions: VERSION_ACTION }),
    );
    await writeTrustedExtension(
      join(root, "near"),
      "linked.ts",
      extensionModule("linked", { actions: VERSION_ACTION }),
    );
    const linked = JSON.stringify({
      version: 1,
      extensions: {},
      marketplaces: {},
      links: ["near/.kb/extensions"],
    });
    await writeFile(lock, linked);
    const trust = join(await Effect.runPromise(currentData), "trust.json");
    const trusted = await readFile(trust, "utf8");
    const ctx = await openKb(root);

    /** Which of the two answer a call now, asked twice so the second answers from what the first kept. */
    const answering = async (): Promise<string[]> => {
      const names: string[][] = [];
      for (let ask = 0; ask < 2; ask++) {
        const found: string[] = [];
        for (const name of ["own", "linked"]) {
          const receipt = await settled(
            invokeReceiptEffect(ctx, {
              ...IN_PROCESS_WIRE,
              id: `ext.${name}.version`,
              input: {},
            }).pipe(Effect.provide(kbRuntimeLayer(ctx))),
          );
          if (receipt.status === "succeeded") found.push(name);
          else expect(receipt.code).toBe("unknown_action");
        }
        names.push(found);
      }
      const [first = [], second = []] = names;
      expect(second).toEqual(first);
      return first;
    };
    const switched = async (on: boolean) =>
      expect(
        (await invoke(ctx, { id: "extension.switch", input: { name: "own", on } })).status,
      ).toBe("succeeded");

    expect(await answering()).toEqual(["own", "linked"]);
    // Each file written as another process writes it: nothing tells this session.
    await writeFile(trust, JSON.stringify({ version: 1, trusted: [] }));
    expect(await answering()).toEqual([]);
    await writeFile(trust, trusted);
    expect(await answering()).toEqual(["own", "linked"]);
    await rm(trust);
    expect(await answering()).toEqual([]);
    await writeFile(trust, trusted);
    await writeFile(lock, linked.replace('"near/.kb/extensions"', ""));
    expect(await answering()).toEqual(["own"]);
    await writeFile(lock, linked);
    expect(await answering()).toEqual(["own", "linked"]);
    await rm(lock);
    expect(await answering()).toEqual(["own"]);
    await switched(false);
    expect(await answering()).toEqual([]);
    await switched(true);
    expect(await answering()).toEqual(["own"]);
    // What is kept is only kept: without it the answer is the same.
    resetRegistryCache();
    expect(await answering()).toEqual(["own"]);
  } finally {
    resetRegistryCache();
    await rm(root, { recursive: true, force: true });
  }
});

test("a session's calls share the services its registry does not decide, one set per data directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "kb-composition-shared-"));
  try {
    const ctx = await openKb(root);
    const under = <A>(effect: Effect.Effect<A, never, ActionHandlerEnv>, data?: string) =>
      Effect.runPromise(
        effect.pipe(Effect.provide(kbRuntimeLayer(ctx)), (run) =>
          data === undefined ? run : Effect.provideService(run, DataDirectory, () => data),
        ),
      );
    const services = Effect.all([SavedQueries, CodeTrust, KbRoots]);
    const first = await under(services);
    expect(await under(services)).toEqual(first);
    const [, trust] = first;
    const [, elsewhere] = await under(services, join(root, "data"));
    expect(elsewhere).not.toBe(trust);
    await Effect.runPromise(elsewhere.trust(`sha256:${"a".repeat(64)}`));
    expect(await Bun.file(join(root, "data", "trust.json")).exists()).toBe(true);
  } finally {
    resetRegistryCache();
    await rm(root, { recursive: true, force: true });
  }
});

test("a root a call opens is released with the scope that opened it, not with the call", async () => {
  const at = await mkdtemp(join(tmpdir(), "kb-composition-scope-"));
  try {
    const ctx = await openKb(join(at, "root"));
    await openKb(join(at, "other"));
    await Effect.runPromise(
      Effect.gen(function* () {
        const roots = yield* KbRoots;
        let released = false;
        yield* Effect.scoped(
          Effect.gen(function* () {
            const { store } = yield* roots.open(join(at, "other"));
            const { closeEffect } = store;
            Object.defineProperty(store, "closeEffect", {
              value: Effect.map(closeEffect, () => {
                released = true;
              }),
            });
          }),
        );
        expect(released).toBe(true);
      }).pipe(Effect.provide(kbRuntimeLayer(ctx))),
    );
  } finally {
    resetRegistryCache();
    await rm(at, { recursive: true, force: true });
  }
});
