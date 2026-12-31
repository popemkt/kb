/**
 * Which store a root gets, and what moving between them does to the files.
 *
 * Never runs against the repo's own `.kb/`: every case builds its own scratch
 * root, and the migration cases assert on files inside it.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { Cause, Effect, Exit } from "effect";
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDomainError, present, type DomainError, type KbNode } from "@kb/model";
import type { FileSystem } from "effect/FileSystem";
import { JsonlStore } from "@kb/store-jsonl";
import { bunFileSystemLayer } from "../src/platform.ts";
import { loadSqliteStore } from "@kb/store-sqlite";
import { createStore, migrateStore, selectStore } from "../src/store-selection.ts";
import { openKbEffect } from "../src/open.ts";

const { SqliteStore } = await loadSqliteStore();
const AT = "2026-01-01T00:00:00.000Z";

function node(id: string, text: string): KbNode {
  return { id, text, props: {}, children: [], createdAt: AT, updatedAt: AT };
}

const scratchRoot = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "kb-select-"))),
  (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
);

/** Run one case against a scratch root with the Bun filesystem provided. */
function withRoot<A>(
  body: (root: string) => Effect.Effect<A, DomainError, FileSystem>,
): Promise<Exit.Exit<A, DomainError>> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        return yield* Effect.exit(body(yield* scratchRoot));
      }),
    ).pipe(Effect.provide(bunFileSystemLayer)),
  );
}

function failureOf(exit: Exit.Exit<unknown, DomainError>): unknown {
  return Exit.isFailure(exit) ? Cause.squash(exit.cause) : null;
}

function succeeded<A>(exit: Exit.Exit<A, DomainError>): A {
  if (Exit.isFailure(exit)) throw new Error(String(Cause.squash(exit.cause)));
  return exit.value;
}

describe("selectStore", () => {
  test("a root with neither store gets JSONL", async () => {
    const exit = await withRoot((root) => selectStore(root));
    expect(succeeded(exit)).toBeInstanceOf(JsonlStore);
  });

  test("a root whose .kb/kb.sqlite exists gets sqlite", async () => {
    const exit = await withRoot((root) =>
      Effect.gen(function* () {
        yield* createStore(root, "sqlite");
        return yield* selectStore(root);
      }),
    );
    expect(succeeded(exit)).toBeInstanceOf(SqliteStore);
  });

  test("a database moved away leaves its warning, never a new JSONL store", async () => {
    const exit = await withRoot((root) =>
      Effect.gen(function* () {
        const source = new SqliteStore(root);
        yield* source.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
        renameSync(source.path, source.path + ".aside");
        yield* source.closeEffect;
        const error = yield* Effect.orDie(Effect.flip(openKbEffect(root)));
        expect(error.message).toContain(source.path + ".moved");
        expect(existsSync(join(root, ".kb", "nodes.jsonl"))).toBe(false);
      }),
    );
    succeeded(exit);
  });

  test("a root with both stores is refused, naming both paths", async () => {
    const exit = await withRoot((root) =>
      Effect.gen(function* () {
        const jsonl = new JsonlStore(root);
        yield* jsonl.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
        const sqlite = new SqliteStore(root);
        yield* sqlite.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
        yield* sqlite.closeEffect;
        return yield* selectStore(root);
      }),
    );
    const err = failureOf(exit);
    expect(isDomainError(err)).toBe(true);
    if (isDomainError(err)) {
      expect(err.code).toBe("conflict");
      expect(err.message).toContain("nodes.jsonl");
      expect(err.message).toContain("kb.sqlite");
      expect(err.message).toContain("Compare both stores for newer notes");
    }
  });

  test("a session opened after `init --store sqlite` runs on sqlite", async () => {
    const exit = await withRoot((root) =>
      Effect.gen(function* () {
        yield* createStore(root, "sqlite");
        const ctx = yield* openKbEffect(root);
        // The seed committed through the store the selector chose, and nothing
        // wrote a stray nodes.jsonl beside it.
        expect(ctx.store).toBeInstanceOf(SqliteStore);
        expect(ctx.nodes.length).toBeGreaterThan(0);
        expect(existsSync(join(root, ".kb", "nodes.jsonl"))).toBe(false);
        return ctx.store;
      }),
    );
    succeeded(exit);
  });

  test("createStore refuses to add a second backend to a root that has one", async () => {
    const exit = await withRoot((root) =>
      Effect.gen(function* () {
        yield* new JsonlStore(root).commitEffect(
          { upserts: [node("n-a", "a")], deletes: [] },
          { at: AT },
        );
        return yield* createStore(root, "sqlite");
      }),
    );
    const err = failureOf(exit);
    expect(isDomainError(err)).toBe(true);
    if (isDomainError(err)) expect(err.code).toBe("conflict");
  });
});

describe("migrateStore", () => {
  test("jsonl → sqlite → jsonl keeps every node and leaves one store behind", async () => {
    let held: KbNode[] = [];
    const exit = await withRoot((root) =>
      Effect.gen(function* () {
        const source = new JsonlStore(root);
        yield* source.commitEffect(
          { upserts: [node("n-a", "a"), node("n-b", "b"), node("n-c", "c")], deletes: [] },
          { at: AT },
        );
        // What the source holds, ranks settled by its commit, is what must arrive.
        held = yield* source.loadEffect;

        const toSqlite = yield* migrateStore(root, "sqlite");
        expect(toSqlite).toMatchObject({ from: "jsonl", to: "sqlite", nodes: 3 });
        expect(existsSync(join(root, ".kb", "nodes.jsonl"))).toBe(false);
        expect(existsSync(join(root, ".kb", "nodes.jsonl.bak"))).toBe(false);
        expect(existsSync(join(root, ".kb", "kb.sqlite"))).toBe(true);

        const onSqlite = yield* selectStore(root);
        expect(onSqlite).toBeInstanceOf(SqliteStore);
        expect((yield* onSqlite.loadEffect).map((n) => n.text)).toEqual(["a", "b", "c"]);

        expect((yield* Effect.orDie(Effect.flip(migrateStore(root, "jsonl")))).message).toContain(
          "close the other kb",
        );
        expect(existsSync(join(root, ".kb", "nodes.jsonl"))).toBe(false);
        expect(yield* onSqlite.loadEffect).toEqual(held);
        yield* onSqlite.closeEffect;
        const back = yield* migrateStore(root, "jsonl");
        expect(back).toMatchObject({ from: "sqlite", to: "jsonl", nodes: 3 });
        for (const suffix of ["", "-wal", "-shm"]) {
          expect(existsSync(join(root, ".kb", `kb.sqlite${suffix}`))).toBe(false);
        }

        const onJsonl = yield* selectStore(root);
        expect(onJsonl).toBeInstanceOf(JsonlStore);
        return yield* onJsonl.loadEffect;
      }),
    );
    expect(succeeded(exit)).toEqual(held);
    expect(held).toHaveLength(3);
  });

  test.each(["close", "kill"])(
    "a confirmed save between fill and verification survives rollback and retry (%s writer)",
    async (end) => {
      const exit = await withRoot((root) =>
        Effect.gen(function* () {
          const source = new JsonlStore(root);
          yield* source.commitEffect({ upserts: [node("base", "BASE")], deletes: [] }, { at: AT });
          const writer = Bun.spawn(
            [
              process.execPath,
              "-e",
              `const { JsonlStore } = await import(process.argv[1]);
               const { Effect } = await import(process.argv[2]);
               const store = new JsonlStore(process.argv[3], true);
               const base = await Effect.runPromise(store.fingerprint);
               console.log("open");
               await Bun.stdin.text();
               await Effect.runPromise(store.commitEffect(
                 { upserts: [JSON.parse(process.argv[4])], deletes: [] },
                 { at: process.argv[5] }, base
               ));
               console.log("saved");
               if (process.argv[6] === "kill") process.kill(process.pid, "SIGKILL");
               await Effect.runPromise(store.closeEffect);`,
              "--",
              import.meta.resolve("@kb/store-jsonl"),
              import.meta.resolve("effect"),
              root,
              JSON.stringify(node("important", "IMPORTANT")),
              AT,
              end,
            ],
            { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
          );
          const output = writer.stdout.getReader();
          const message = Effect.promise(() => output.read()).pipe(
            Effect.map(({ value }) => new TextDecoder().decode(value).trim()),
          );
          const pause = spyOn(JsonlStore.prototype, "fillEffect");
          try {
            expect(yield* message).toBe("open");
            yield* migrateStore(root, "sqlite");
            // Let the old session write once the copy has released the JSONL lock.
            pause.mockImplementation(function (this: JsonlStore, image) {
              pause.mockRestore();
              return this.fillEffect(image).pipe(
                Effect.tap(() =>
                  Effect.gen(function* () {
                    void writer.stdin.end();
                    expect(yield* message).toBe("saved");
                    yield* Effect.promise(() => writer.exited);
                    if (end === "kill") expect(writer.signalCode).toBe("SIGKILL");
                  }),
                ),
              );
            });
            const refusal = yield* Effect.orDie(Effect.flip(migrateStore(root, "jsonl")));
            expect(refusal.message).toContain("two stores under");
            const retry = yield* Effect.orDie(Effect.flip(migrateStore(root, "jsonl")));
            expect(retry.message).toBe(refusal.message);
            const sqlite = new SqliteStore(root);
            expect((yield* sqlite.loadEffect).map((n) => n.text)).toEqual(["BASE"]);
            yield* sqlite.closeEffect;
            const jsonl = new JsonlStore(root);
            expect((yield* jsonl.loadEffect).map((n) => n.text)).toEqual(["BASE", "IMPORTANT"]);
            expect(jsonl.txTail.isCurrent()).toBe(true);
          } finally {
            pause.mockRestore();
            writer.kill("SIGKILL");
            yield* Effect.promise(() => writer.exited);
          }
        }),
      );
      succeeded(exit);
    },
    15000,
  );

  test("a removal that fails half way leaves the root the one store that holds the graph", async () => {
    const exit = await withRoot((root) =>
      Effect.gen(function* () {
        yield* new JsonlStore(root).commitEffect(
          { upserts: [node("n-a", "a")], deletes: [] },
          { at: AT },
        );
        // It goes after the nodes' own file, and a folder is not removed as a file is.
        mkdirSync(join(root, ".kb", "nodes.jsonl.bak"));
        expect(yield* Effect.isFailure(migrateStore(root, "sqlite"))).toBe(true);
        return (yield* (yield* selectStore(root)).loadEffect).map((n) => n.id);
      }),
    );
    expect(succeeded(exit)).toEqual(["n-a"]);
  });

  test("the transaction tail moves with the nodes, revs preserved", async () => {
    const exit = await withRoot((root) =>
      Effect.gen(function* () {
        const source = new JsonlStore(root);
        yield* source.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
        yield* source.commitEffect({ upserts: [node("n-b", "b")], deletes: [] }, { at: AT });
        const before = source.txTail.entries();
        expect(before.map((tx) => tx.rev)).toEqual([1, 2]);

        yield* migrateStore(root, "sqlite");
        const target = yield* selectStore(root);
        // Same revs, same transactions: a migration changes nothing a client
        // can see, so it must not be what forces every client to resnapshot.
        expect(target.txTail.entries().map((tx) => tx.rev)).toEqual([1, 2]);
        expect(target.txTail.entries().map((tx) => tx.ops.upserts[0]?.id)).toEqual(["n-a", "n-b"]);
        // The marks were re-stamped, so the tail vouches for the new store.
        expect(target.txTail.isCurrent()).toBe(true);
        return yield* target.loadEffect;
      }),
    );
    expect(succeeded(exit).map((n) => n.id)).toEqual(["n-a", "n-b"]);
  });

  test("a migrated-away store leaves no tail behind", async () => {
    const exit = await withRoot((root) =>
      Effect.gen(function* () {
        const source = new JsonlStore(root);
        yield* source.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
        expect(existsSync(source.txTail.path)).toBe(true);

        yield* migrateStore(root, "sqlite");
        // Presence selects the store, and a tail describing a store that is
        // gone is exactly the state the selector must never have to read.
        expect(existsSync(source.txTail.path)).toBe(false);
        expect(existsSync(source.txTail.backupPath)).toBe(false);
        return yield* (yield* selectStore(root)).loadEffect;
      }),
    );
    expect(succeeded(exit).map((n) => n.id)).toEqual(["n-a"]);
  });

  test("migrating to the backend a root already has is refused", async () => {
    const exit = await withRoot((root) =>
      Effect.gen(function* () {
        yield* new JsonlStore(root).commitEffect(
          { upserts: [node("n-a", "a")], deletes: [] },
          { at: AT },
        );
        return yield* migrateStore(root, "jsonl");
      }),
    );
    const err = failureOf(exit);
    expect(isDomainError(err)).toBe(true);
    if (isDomainError(err)) expect(err.code).toBe("conflict");
  });

  test("migrating a root with no store at all is not_found", async () => {
    const exit = await withRoot((root) => migrateStore(root, "sqlite"));
    const err = failureOf(exit);
    expect(isDomainError(err)).toBe(true);
    if (isDomainError(err)) expect(err.code).toBe("not_found");
  });

  test("a migrated session sees the same graph the old one did", async () => {
    const exit = await withRoot((root) =>
      Effect.gen(function* () {
        const before = yield* openKbEffect(root);
        const seeded = before.nodes.map((n) => n.id).toSorted();
        yield* migrateStore(root, "sqlite");
        const after = yield* openKbEffect(root);
        expect(after.store).toBeInstanceOf(SqliteStore);
        return { seeded, after: after.nodes.map((n) => n.id).toSorted() };
      }),
    );
    const result = succeeded(exit);
    expect(present(result, "expected a result").after).toEqual(result.seeded);
  });
});
