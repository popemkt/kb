/**
 * The 50k-node store benchmark, in port terms, run against any adapter.
 *
 * It prints a table and asserts nothing: measured gates belong to Phase 4, and
 * a benchmark that fails the build on a slow laptop teaches people to skip it.
 * Its phases are the ones a session actually pays — first write, cold load,
 * index build, one query, a `kb set`-shaped commit, an interactive edit — so
 * two adapters produce two columns of the same table rather than two tables.
 *
 * It lives here for the same reason {@link storeContract} does: what is being
 * measured is the port, not a backend's private pipeline.
 */
import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KbStore, type EffectStore } from "@kb/contracts";
import { persistEffect } from "@kb/operations";
import { openSession } from "./store-session.ts";
import { bundledSeed } from "@kb/bundled";
import { SYSTEM_IDS, present, type KbNode } from "@kb/model";
import { GraphIndex, derivedWith } from "@kb/query";
import { invoke, writeOut } from "@kb/runtime";
import { benchmarkEnabled } from "./bench.ts";
import type { StoreFactory } from "./store-contract.ts";

const N = 50_000;
const TAG_ID = "01BENCHTAG0000000000000001";
/** Fixed stamps: the fixture is about size, and a clock read here would be a
 * second source of time outside the determinism seam for no benefit. */
const AT = "2026-01-01T00:00:00.000Z";
const EDITED_AT = "2026-01-01T00:00:01.000Z";

function elapsedSince(start: number): number {
  return performance.now() - start;
}

function printTable(name: string, rows: ReadonlyArray<readonly [string, number]>): void {
  // `writeOut` is the repo's one process-output seam; `console.*` stays off in
  // backend packages, benchmark tables included.
  writeOut(`| ${name} phase | ms |`);
  writeOut("|---|---:|");
  for (const [phase, ms] of rows) writeOut(`| ${phase} | ${ms.toFixed(1)} |`);
}

function benchmarkNodes(at: string): KbNode[] {
  const nodes: KbNode[] = bundledSeed(at);
  nodes.push({
    id: TAG_ID,
    text: "bench",
    props: { [SYSTEM_IDS.typeField]: [{ t: "ref", v: SYSTEM_IDS.tag }] },
    children: [],
    createdAt: at,
    updatedAt: at,
  });
  for (let i = 0; i < N; i++) {
    nodes.push({
      id: `01BENCH${String(i).padStart(20, "0")}`,
      text: `node ${i}`,
      props: i % 10 === 0 ? { [SYSTEM_IDS.typeField]: [{ t: "ref", v: TAG_ID }] } : {},
      children: [],
      createdAt: at,
      updatedAt: at,
    });
  }
  return nodes;
}

function timeQuery(index: GraphIndex): number {
  const started = performance.now();
  index.runDatalog(
    `[:find ?id
      :where [?n :f/${SYSTEM_IDS.typeField} ?t]
             [?t :node/id "${TAG_ID}"]
             [?n :node/id ?id]]`,
  );
  return elapsedSince(started);
}

function measure(store: EffectStore): Promise<ReadonlyArray<readonly [string, number]>> {
  return Effect.runPromise(
    Effect.gen(function* () {
      let started = performance.now();
      yield* store.commitEffect({ upserts: benchmarkNodes(AT), deletes: [] }, { at: AT });
      const initialCommitMs = elapsedSince(started);

      started = performance.now();
      const loaded = yield* store.loadEffect;
      const loadMs = elapsedSince(started);

      started = performance.now();
      const index = new GraphIndex(loaded, { derived: derivedWith({}) });
      const indexBuildMs = elapsedSince(started);

      const queryMs = timeQuery(index);

      const target = loaded.find((n) => n.id.startsWith("01BENCH0"));
      if (target === undefined) throw new Error("benchmark fixture node missing");

      started = performance.now();
      yield* store.commitEffect(
        {
          upserts: [{ ...target, text: "set-shaped edit", updatedAt: EDITED_AT }],
          deletes: [],
        },
        { at: AT },
      );
      const setCommitMs = elapsedSince(started);

      started = performance.now();
      const reloaded = yield* store.loadEffect;
      const edited = reloaded.find((n) => n.id === target.id);
      if (edited === undefined) throw new Error("benchmark edit node missing");
      yield* store.commitEffect(
        {
          upserts: [{ ...edited, text: "interactive edit", updatedAt: EDITED_AT }],
          deletes: [],
        },
        { at: AT },
      );
      const interactiveEditMs = elapsedSince(started);

      return [
        ["initial commit", initialCommitMs],
        ["load", loadMs],
        ["index build", indexBuildMs],
        ["query", queryMs],
        ["kb set-shaped commit", setCommitMs],
        ["interactive edit", interactiveEditMs],
      ] as const;
    }),
  );
}

// Time a real commit through both passes of the gate. The same note can
// still be renamed after its children are locked. Leave setup out of both.
const gateTimes = Effect.fn("benchmark.gate")(function* (root: string) {
  const ctx = yield* Effect.acquireRelease(
    openSession(root),
    (session) => session.store.closeEffect,
  );
  const { id } = present(
    ctx.nodes.find((n) => n.id.startsWith("01BENCH0")),
    "benchmark note",
  );
  const rows: [string, number][] = [];
  for (const locked of [false, true]) {
    if (locked) {
      const lock = yield* Effect.promise(() =>
        invoke(ctx, { id: "node.lock", actor: "cli", input: { id, parts: ["children"] } }),
      );
      expect(lock.status).toBe("succeeded");
    }
    const note = present(ctx.index.stored.get(id), "benchmark note");
    const times: number[] = [];
    for (let i = 0; i < 24; i++) {
      const tx = { upserts: [{ ...note, text: `edit ${i}` }], deletes: [] };
      const started = performance.now();
      yield* persistEffect(ctx, tx).pipe(Effect.provideService(KbStore, ctx.store));
      if (i >= 3) times.push(elapsedSince(started));
    }
    rows.push([
      `commit ${locked ? "with a children lock" : "without locks"} (median of 21)`,
      present(times.toSorted((a, b) => a - b)[10], "median"),
    ]);
  }
  return rows;
});

function runBenchmark(name: string, makeStore: StoreFactory): Promise<void> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const root = yield* Effect.acquireRelease(
          Effect.promise(() => mkdtemp(join(tmpdir(), "kb-bench-"))),
          (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
        );
        const store = makeStore(root);
        const rows = yield* Effect.promise(() => measure(store)).pipe(
          Effect.ensuring(store.closeEffect),
        );
        const gate = yield* gateTimes(root);
        printTable(name, [...rows, ...gate]);
        expect(rows.length).toBe(6);
        expect(gate).toHaveLength(2);
      }),
    ),
  );
}

/**
 * Register the benchmark for one adapter, in the bench lane only. The
 * benchmark is a lane of its own (`bun run bench`), not a test the default
 * lane skips: a skip is debt, and this is not.
 */
export function storeBenchmark(name: string, makeStore: StoreFactory): void {
  if (!benchmarkEnabled) return;
  describe(`benchmark 50k — ${name}`, () => {
    test("prints the store benchmark table", () => runBenchmark(name, makeStore), 60_000);
  });
}
