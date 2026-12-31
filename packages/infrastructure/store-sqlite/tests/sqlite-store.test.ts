/**
 * What SqliteStore does that the port does not promise: the on-disk shape, a
 * fingerprint the database itself keeps, and atomicity when a write fails
 * part-way through the transaction.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { Cause, Clock, Effect, Exit, Fiber } from "effect";
import {
  copyFileSync,
  existsSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  truncateSync,
} from "node:fs";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson, isDomainError, present, rankOf, StoreState, type KbNode } from "@kb/model";
import { WriteLockDeadline } from "@kb/contracts";
import { SqliteStore } from "../src/sqlite-store.ts";

const AT = "2026-01-01T00:00:00.000Z";

function node(id: string, text: string): KbNode {
  return { id, text, props: {}, children: [], createdAt: AT, updatedAt: AT };
}

/** A scratch root plus an open store, both released when the scope closes. */
const scratchStore = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "kb-sqlite-"))),
    (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
  );
  return yield* Effect.acquireRelease(
    Effect.sync(() => new SqliteStore(root)),
    (store) => store.closeEffect,
  );
});

/** Start a scratch writer and wait for it to announce its state. */
const startWriter = Effect.fnUntraced(function* (script: string, args: string[], ready: string) {
  const child = yield* Effect.acquireRelease(
    Effect.sync(() =>
      Bun.spawn([process.execPath, "-e", script, "--", ...args], {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
      }),
    ),
    (writer) =>
      Effect.promise(async () => {
        writer.kill("SIGKILL");
        await writer.exited;
      }),
  );
  const output = child.stdout.getReader();
  const line = yield* Effect.promise(() => output.read()).pipe(Effect.timeout("5 seconds"));
  output.releaseLock();
  expect(new TextDecoder().decode(line.value).trim()).toBe(ready);
  return child;
});

/** Run `body` against a raw second connection to the same database. */
function withRawConnection(path: string, body: (db: Database) => void): void {
  const db = new Database(path);
  try {
    body(db);
  } finally {
    db.close(false);
  }
}

/** A store that still uses schema 6, with one committed node. */
const schema6Store = Effect.gen(function* () {
  const store = yield* scratchStore;
  yield* store.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
  withRawConnection(store.path, (db) => {
    db.run("ALTER TABLE tx DROP COLUMN base");
    db.run("UPDATE meta SET value = '6' WHERE key = 'schema_version'");
  });
  return store;
});

/** A second writer commits with the old tail format. */
function commitWithSchema6(path: string): void {
  withRawConnection(path, (db) => {
    db.transaction(() => {
      const added = node("n-b", "b");
      db.run("INSERT INTO nodes (id, body) VALUES (?, ?)", [added.id, canonicalJson(added)]);
      db.run(
        `INSERT INTO tx (rev, at, ops, mark)
         SELECT 2, ?, ?, value FROM meta WHERE key = 'rev'`,
        [AT, canonicalJson({ deletes: [], upserts: [added] })],
      );
    })();
  });
}

function failureOf(exit: Exit.Exit<unknown, unknown>): unknown {
  return Exit.isFailure(exit) ? Cause.squash(exit.cause) : null;
}

describe("SqliteStore", () => {
  test("an expired first commit leaves the database absent", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          const deadline = yield* Clock.currentTimeMillis;
          const error = yield* Effect.flip(
            store.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT }),
          ).pipe(Effect.provideService(WriteLockDeadline, deadline));
          expect(error.code).toBe("conflict");
          expect(existsSync(store.path)).toBe(false);
        }),
      ),
    ));

  test.each(["reader", "writer", "close", "kill", "late"])(
    "a replacement with a paused %s keeps both stores and refuses a mixed open",
    (scenario) =>
      Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const [store, taking] = [yield* scratchStore, yield* scratchStore];
            const { path } = store;
            const root = dirname(dirname(path));
            const open = Effect.acquireRelease(
              Effect.sync(() => new SqliteStore(root)),
              (held) => held.closeEffect,
            );
            const put = (held: SqliteStore, id: string) =>
              held.commitEffect({ upserts: [node(id, id)], deletes: [] }, { at: AT });
            yield* put(store, "n-base");
            withRawConnection(path, (db) => db.run("PRAGMA wal_checkpoint(TRUNCATE)"));
            // Pause another process with an open handle. A close, even without a
            // further read or write, must notice the swap. Kill during the copy
            // in one run so only the warning can protect a later open.
            const child = yield* startWriter(
              `import {Database} from "bun:sqlite";
               const { SqliteStore } = await import(process.argv[1]);
               const { Effect } = await import(process.argv[2]);
               const store = new SqliteStore(process.argv[3]);
               const scenario = process.argv[4];
               const run = Effect.runPromise;
               if (scenario === "reader") await run(store.loadEffect);
               else await run(store.commitEffect({upserts:[],deletes:[]},{at:"${AT}"}));
               console.log("ready");
               await Bun.stdin.text();
               if (scenario === "kill") Database.prototype.serialize = () => {
                 console.log("copying");
                 Bun.sleepSync(15000);
                 throw new Error("not killed");
               };
               if (scenario !== "close" && scenario !== "late") {
                 const refused = await run(Effect.flip(scenario === "writer" ?
                   store.commitEffect({upserts:[],deletes:[]},{at:"${AT}"}) : store.loadEffect));
                 console.log(refused.message);
               }
               await run(store.closeEffect);`,
              [
                import.meta.resolve("../src/sqlite-store.ts"),
                import.meta.resolve("effect"),
                root,
                scenario,
              ],
              "ready",
            );
            yield* put(store, "n-log");
            yield* put(taking, "n-new");
            yield* taking.closeEffect;
            const log = path + "-wal";
            const warning = path + ".moved";
            const before = readFileSync(log);
            renameSync(path, path + ".aside");
            copyFileSync(taking.path, path);
            const resume = Effect.promise(() => Promise.resolve(child.stdin.end()));
            const finished = Effect.promise(() => child.exited);
            if (scenario === "late") {
              // A second old holder resumes after recovery and a new save.
              expect((yield* Effect.flip(put(store, "n-late"))).message).toContain(warning);
            } else {
              yield* resume;
              if (scenario === "kill") {
                const line = yield* Effect.promise(() => child.stdout.getReader().read()).pipe(
                  Effect.timeout("5 seconds"),
                );
                expect(new TextDecoder().decode(line.value).trim()).toBe("copying");
                child.kill("SIGKILL");
                yield* finished;
              } else {
                expect(yield* finished).toBe(0);
                if (scenario !== "close") {
                  const message = new TextDecoder().decode(
                    (yield* Effect.promise(() => child.stdout.getReader().read())).value,
                  );
                  expect(message).toContain(log);
                  expect(message).toContain("put the old file back");
                  expect(message).toContain(warning);
                  if (process.platform === "linux") expect(message).toContain(path + ".bak-");
                }
              }
            }
            expect(existsSync(warning)).toBe(true);
            // Even a kill between creating and filling the warning must block opens.
            if (scenario === "kill") truncateSync(warning);
            yield* store.closeEffect;
            const blocked = yield* open;
            expect((yield* Effect.flip(blocked.loadEffect)).message).toContain(warning);
            expect((yield* Effect.flip(put(blocked, "n-not-saved"))).message).toContain(log);
            expect(readFileSync(path)).toEqual(readFileSync(taking.path));
            expect(readFileSync(log)).toEqual(before);
            const copies = () =>
              readdirSync(dirname(path)).filter((name) => name.startsWith("kb.sqlite.bak-"));
            if (scenario !== "kill" && process.platform === "linux")
              expect(copies()).toHaveLength(1);
            for (const copy of copies()) {
              withRawConnection(join(dirname(path), copy), (db) => {
                expect(db.query("SELECT id FROM nodes ORDER BY id").all()).toEqual([
                  { id: "n-base" },
                  { id: "n-log" },
                ]);
                expect(db.query("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
              });
            }
            // Follow the directions for keeping the new file.
            const separate = () => {
              for (const suffix of ["-wal", "-shm"])
                renameSync(path + suffix, path + ".aside" + suffix);
              rmSync(warning);
            };
            separate();
            const fresh = yield* open;
            expect((yield* fresh.loadEffect).map((n) => n.id)).toEqual(["n-new"]);
            yield* put(fresh, "n-important");
            if (scenario === "late") {
              const saved = readFileSync(log);
              yield* resume;
              expect(yield* finished).toBe(0);
              expect(readFileSync(log)).toEqual(saved);
            }
            expect((yield* (yield* open).loadEffect).map((n) => n.id)).toEqual([
              "n-important",
              "n-new",
            ]);
            if (scenario === "writer") {
              const first = copies().map(
                (name) => [name, readFileSync(join(dirname(path), name))] as const,
              );
              copyFileSync(taking.path, path + ".next");
              renameSync(path + ".next", path);
              expect((yield* Effect.flip(fresh.loadEffect)).message).toContain(warning);
              if (process.platform === "linux") expect(copies()).toHaveLength(2);
              for (const [name, bytes] of first)
                expect(readFileSync(join(dirname(path), name))).toEqual(bytes);
            }
          }),
        ),
      ),
    15000,
  );

  test("a removal killed before unlink leaves the next idle session protected", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          const root = dirname(dirname(store.path));
          const base = node("n-a", "saved");
          yield* store.commitEffect({ upserts: [base], deletes: [] }, { at: AT });
          const saved = yield* store.loadEffect;
          yield* store.closeEffect;
          const child = yield* startWriter(
            `const { sqliteConnection } = await import(process.argv[1]);
             const { Effect } = await import(process.argv[2]);
             const source = sqliteConnection(process.argv[3], true);
             await Effect.runPromise(source.reserveRemoval);
             const files = Object.defineProperty([], 0, { get() {
               console.log("unlink");
               Bun.sleepSync(15000);
               throw new Error("not killed");
             }});
             await Effect.runPromise(source.remove(files, () => {}));`,
            [
              import.meta.resolve("../src/connection.ts"),
              import.meta.resolve("effect"),
              store.path,
            ],
            "unlink",
          );
          child.kill("SIGKILL");
          yield* Effect.promise(() => child.exited);
          expect(yield* store.loadEffect).toEqual(saved);
          const retry = yield* Effect.acquireRelease(
            Effect.sync(() => new SqliteStore(root)),
            (held) => held.closeEffect,
          );
          expect(failureOf(yield* Effect.exit(retry.removeEffect()))).toMatchObject({
            code: "conflict",
            message: expect.stringContaining("close the other kb"),
          });
          expect(yield* store.loadEffect).toEqual(saved);
          yield* store.closeEffect;
          yield* retry.removeEffect();
          expect(readdirSync(dirname(store.path))).toEqual([]);
        }),
      ),
    ));

  test("a store that is only read from never creates its file", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          expect(yield* store.loadEffect).toEqual([]);
          // Presence selects the adapter: a load that conjured the database
          // would make the selector see two stores under one root.
          expect(existsSync(store.path)).toBe(false);
        }),
      ),
    ));

  test("a read-only session sees committed WAL rows without checkpointing a crashed writer", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          // The only writer must be gone when the parent opens the database.
          const writer = yield* startWriter(
            `const { SqliteStore } = await import(process.argv[1]);
             const { Effect } = await import(process.argv[2]);
             const store = new SqliteStore(process.argv[3]);
             const upserts = [${JSON.stringify(node("n-a", "after"))}];
             await Effect.runPromise(store.commitEffect({ upserts, deletes: [] }, { at: upserts[0].createdAt }));
             console.log("committed");
             await Bun.stdin.text();`,
            [
              import.meta.resolve("../src/sqlite-store.ts"),
              import.meta.resolve("effect"),
              join(store.path, "../.."),
            ],
            "committed",
          );
          writer.kill("SIGKILL");
          yield* Effect.promise(() => writer.exited);

          const before = yield* Effect.promise(() => readFile(store.path));
          expect(yield* Effect.promise(() => Bun.file(`${store.path}-wal`).exists())).toBe(true);
          expect((yield* store.loadEffect).map(({ text }) => text)).toEqual(["after"]);
          yield* store.closeEffect;
          const after = yield* Effect.promise(() => readFile(store.path));
          expect(after.equals(before)).toBe(true);
        }),
      ),
    ));

  test("a rollback-journal read waits out another process's exclusive lock, and leaves the event loop free", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          const writer = yield* startWriter(
            `import { Database } from "bun:sqlite";
             import { mkdirSync } from "node:fs";
             import { dirname } from "node:path";
             const path = process.argv[1];
             mkdirSync(dirname(path), { recursive: true });
             const db = new Database(path);
             db.run("PRAGMA journal_mode = DELETE");
             db.run("CREATE TABLE nodes (id TEXT PRIMARY KEY, body TEXT NOT NULL)");
             db.run("INSERT INTO nodes VALUES (?, ?)", ["n-a", process.argv[2]]);
             db.run("BEGIN EXCLUSIVE");
             console.log("locked");
             await Promise.race([Bun.stdin.text(), Bun.sleep(2000)]);
             db.run("ROLLBACK");
             db.close();
             process.exit(0);`,
            [store.path, canonicalJson(node("n-a", "a"))],
            "locked",
          );
          const read = yield* Effect.forkScoped(store.loadEffect, { startImmediately: true });
          // Were SQLite to wait, this sleep would end after the child's
          // fail-safe unlocked, with the read answered.
          yield* Effect.sleep("60 millis");
          expect(read.pollUnsafe()).toBeUndefined();
          yield* Effect.promise(() => Promise.resolve(writer.stdin.end()));
          expect(yield* Effect.promise(() => writer.exited)).toBe(0);
          expect((yield* Fiber.join(read)).map(({ text }) => text)).toEqual(["a"]);
        }),
      ),
    ));

  test("a spent deadline ends a read's wait for a lock, and not a read that meets none", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          yield* Effect.promise(() => mkdir(dirname(store.path), { recursive: true }));
          withRawConnection(store.path, (db) => {
            db.run("CREATE TABLE nodes (id TEXT PRIMARY KEY, body TEXT NOT NULL)");
            db.run("INSERT INTO nodes VALUES (?, ?)", ["n-a", canonicalJson(node("n-a", "a"))]);
            db.run("BEGIN EXCLUSIVE");
            const late = store.loadEffect.pipe(Effect.provideService(WriteLockDeadline, 0));
            const error = Effect.runSync(Effect.flip(late));
            expect(error.code).toBe("conflict");
            expect(error.message).toContain("store busy");
            db.run("ROLLBACK");
            expect(Effect.runSync(late).map(({ text }) => text)).toEqual(["a"]);
          });
        }),
      ),
    ));

  test("a node is one row whose body is the canonical JSON the JSONL also writes", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          // Ranked already, so the row holds exactly what was written.
          const written = { ...node("n-a", "a"), order: "i" };
          yield* store.commitEffect({ upserts: [written], deletes: [] }, { at: AT });

          withRawConnection(store.path, (db) => {
            const row = db
              .query<{ id: string; body: string }, []>("SELECT id, body FROM nodes")
              .get();
            expect(present(row, "expected a nodes row").id).toBe("n-a");
            expect(present(row, "expected a nodes row").body).toBe(canonicalJson(written));

            const version = db
              .query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'schema_version'")
              .get();
            // 10 since a state's name has digits of its own; see `connection.ts`.
            expect(present(version, "expected schema_version").value).toBe("10");
          });
        }),
      ),
    ));

  test("a schema-3 tail gains the actor column: its rows read back, and a new commit records who made it", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* Effect.acquireRelease(
            Effect.promise(() => mkdtemp(join(tmpdir(), "kb-sqlite-"))),
            (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
          );
          const store = new SqliteStore(root);
          yield* store.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
          yield* store.closeEffect;
          // Back to schema 3: the tail as it was before `actor` was recorded.
          withRawConnection(store.path, (db) => {
            db.run("ALTER TABLE tx DROP COLUMN actor");
            db.run("ALTER TABLE tx DROP COLUMN session");
            db.run("ALTER TABLE tx DROP COLUMN via");
            db.run("UPDATE meta SET value = '3' WHERE key = 'schema_version'");
          });

          const reopened = new SqliteStore(root);
          try {
            expect(reopened.txTail.entries().map((tx) => tx.rev)).toEqual([1]);
            yield* reopened.commitEffect(
              { upserts: [node("n-b", "b")], deletes: [] },
              { at: AT, actor: "human" },
            );
            const [old, made] = reopened.txTail.entries();
            expect(old !== undefined && "actor" in old).toBe(false);
            expect(made?.actor).toBe("human");
          } finally {
            yield* reopened.closeEffect;
          }
        }),
      ),
    ));

  test("a schema-4 tail gains the session column: its rows read back, and a new commit records its session", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* Effect.acquireRelease(
            Effect.promise(() => mkdtemp(join(tmpdir(), "kb-sqlite-"))),
            (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
          );
          const store = new SqliteStore(root);
          yield* store.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
          yield* store.closeEffect;
          // Back to schema 4: the tail as it was before `session` was recorded.
          withRawConnection(store.path, (db) => {
            db.run("ALTER TABLE tx DROP COLUMN session");
            db.run("ALTER TABLE tx DROP COLUMN via");
            db.run("UPDATE meta SET value = '4' WHERE key = 'schema_version'");
          });

          const reopened = new SqliteStore(root);
          try {
            expect(reopened.txTail.entries().map((tx) => tx.rev)).toEqual([1]);
            yield* reopened.commitEffect(
              { upserts: [node("n-b", "b")], deletes: [] },
              { at: AT, actor: "agent", session: "tab.a" },
            );
            const [old, made] = reopened.txTail.entries();
            expect(old !== undefined && "session" in old).toBe(false);
            expect(made?.session).toBe("tab.a");
          } finally {
            yield* reopened.closeEffect;
          }
        }),
      ),
    ));

  test("catch-up on schema 6 falls back after a foreign write and leaves the schema alone", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* schema6Store;
          yield* store.closeEffect;
          expect((yield* store.loadEffect).map(({ id }) => id)).toEqual(["n-a"]);
          const from = present(yield* store.fingerprint, "the initial fingerprint");
          commitWithSchema6(store.path);

          expect(yield* store.fingerprint).not.toBe(from);
          expect(store.txTail.committedSince(from)).toBeNull();
          expect((yield* store.loadEffect).map(({ id }) => id).toSorted()).toEqual(["n-a", "n-b"]);
          withRawConnection(store.path, (db) => {
            expect(db.query("SELECT value FROM meta WHERE key = 'schema_version'").get()).toEqual({
              value: "6",
            });
            expect(
              db.query("SELECT name FROM pragma_table_info('tx') WHERE name = 'base'").get(),
            ).toBeNull();
          });
        }),
      ),
    ));

  test("a schema-6 tail gains the base column: its rows chain to nothing, so the next commit after another writer's reads every row", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const one = yield* schema6Store;
          commitWithSchema6(one.path);
          const rebuilt = spyOn(StoreState, "of");
          try {
            const { writes } = yield* one.commitEffect(
              { upserts: [node("n-b", "b2")], deletes: [] },
              { at: AT },
            );
            expect(rebuilt).toHaveBeenCalledTimes(1);
            expect(writes[0]?.before?.text).toBe("b");
          } finally {
            rebuilt.mockRestore();
          }
          expect(one.txTail.entries().map(({ rev }) => rev)).toEqual([1, 2, 3]);
        }),
      ),
    ));

  test("a cold schema-5 read proceeds under the write lock and the first commit upgrades it", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const root = yield* Effect.acquireRelease(
            Effect.promise(() => mkdtemp(join(tmpdir(), "kb-sqlite-"))),
            (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
          );
          const store = new SqliteStore(root);
          yield* store.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
          yield* store.closeEffect;
          // Back to schema 5: the tail as it was before `via` was recorded.
          withRawConnection(store.path, (db) => {
            db.run("ALTER TABLE tx DROP COLUMN via");
            db.run("UPDATE meta SET value = '5' WHERE key = 'schema_version'");
          });

          const reopened = new SqliteStore(root);
          try {
            withRawConnection(store.path, (db) => {
              db.run("BEGIN IMMEDIATE");
              expect(Effect.runSync(reopened.loadEffect).map(({ id }) => id)).toEqual(["n-a"]);
              expect(reopened.txTail.entries().map(({ rev }) => rev)).toEqual([1]);
              expect(db.query("SELECT value FROM meta WHERE key = 'schema_version'").get()).toEqual(
                {
                  value: "5",
                },
              );
              db.run("ROLLBACK");
            });
            yield* reopened.commitEffect(
              { upserts: [node("n-b", "b")], deletes: [] },
              { at: AT, actor: "agent", via: "job:a" },
            );
            const [old, made] = reopened.txTail.entries();
            expect(old !== undefined && "via" in old).toBe(false);
            expect(made?.via).toBe("job:a");
          } finally {
            yield* reopened.closeEffect;
          }
        }),
      ),
    ));

  test("a schema-7 tail gains the person column: its rows name nobody, and the next commit records its person", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          yield* store.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
          yield* store.closeEffect;
          // Back to schema 7: the tail as it was before the person was recorded.
          withRawConnection(store.path, (db) => {
            db.run("ALTER TABLE tx DROP COLUMN person");
            db.run("UPDATE meta SET value = '7' WHERE key = 'schema_version'");
          });
          const reopened = new SqliteStore(dirname(dirname(store.path)));
          yield* Effect.addFinalizer(() => reopened.closeEffect);
          // Reading it migrates nothing: its nodes and tail read as they are, and it stays schema 7.
          expect((yield* reopened.loadEffect).map(({ text }) => text)).toEqual(["a"]);
          expect(reopened.txTail.entries().map((tx) => "person" in tx)).toEqual([false]);
          withRawConnection(store.path, (db) => {
            expect(db.query("SELECT value FROM meta WHERE key = 'schema_version'").get()).toEqual({
              value: "7",
            });
          });
          const ana = { id: "tailscale:ana@example.com", name: "Ana" };
          yield* reopened.commitEffect(
            { upserts: [node("n-b", "b")], deletes: [] },
            { at: AT, actor: "human", person: ana },
          );
          const [old, made] = reopened.txTail.entries();
          expect(old !== undefined && "person" in old).toBe(false);
          expect(made?.person).toEqual(ana);
          withRawConnection(store.path, (db) => {
            expect(db.query("SELECT value FROM meta WHERE key = 'schema_version'").get()).toEqual({
              value: "10",
            });
          });
        }),
      ),
    ));

  test("a schema-8 tail holds no call, and gains its column and index with the next commit", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          yield* store.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
          yield* store.closeEffect;
          // Back to schema 8: the tail as it was before the call was recorded.
          withRawConnection(store.path, (db) => {
            db.run("DROP INDEX tx_call");
            db.run("ALTER TABLE tx DROP COLUMN callId");
            db.run("UPDATE meta SET value = '8' WHERE key = 'schema_version'");
          });
          const reopened = new SqliteStore(dirname(dirname(store.path)));
          yield* Effect.addFinalizer(() => reopened.closeEffect);
          expect(reopened.txTail.holdsCall("call-b")).toBe(false);
          yield* reopened.commitEffect(
            { upserts: [node("n-b", "b")], deletes: [] },
            { at: AT, callId: "call-b" },
          );
          expect(reopened.txTail.entries().map(({ callId }) => callId)).toEqual([
            undefined,
            "call-b",
          ]);
          expect(reopened.txTail.holdsCall("call-b")).toBe(true);
          withRawConnection(store.path, (db) => {
            const plan = db
              .query<{ detail: string }, []>(
                "EXPLAIN QUERY PLAN SELECT rev FROM tx WHERE callId = 'call-b' LIMIT 1",
              )
              .all();
            expect(plan.map(({ detail }) => detail).join(" ")).toContain("tx_call");
          });
        }),
      ),
    ));

  test("a commit after another writer's recorded commits brings its kept state forward through the tail", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const one = yield* scratchStore;
          const two = new SqliteStore(dirname(dirname(one.path)));
          yield* Effect.addFinalizer(() => two.closeEffect);
          yield* one.commitEffect(
            {
              upserts: [{ ...node("n-p", "p"), children: ["n-a"] }, node("n-a", "a")],
              deletes: [],
            },
            { at: AT },
          );
          // Another writer appends a child, records a transaction it did not
          // commit (the saved-query virtual set's kind), then edits the child.
          yield* two.commitEffect(
            {
              upserts: [{ ...node("n-p", "p"), children: ["n-a", "n-b"] }, node("n-b", "b")],
              deletes: [],
            },
            { at: AT },
          );
          yield* two.txTail.append({ upserts: [node("n-v", "virtual")], deletes: [] }, { at: AT });
          const edited = (yield* two.commitEffect(
            {
              upserts: [{ ...present((yield* two.loadEffect)[1], "n-b"), text: "b2" }],
              deletes: [],
            },
            { at: AT },
          )).tx.upserts[0];

          const rebuilt = spyOn(StoreState, "of");
          try {
            const { writes } = yield* one.commitEffect(
              {
                upserts: [
                  { ...node("n-p", "p"), children: ["n-a", "n-b", "n-c"] },
                  node("n-c", "c"),
                  node("n-v", "real"),
                ],
                deletes: [],
              },
              { at: AT },
            );
            // Nothing decoded the graph: the other writer's commits came from the tail.
            expect(rebuilt).not.toHaveBeenCalled();
            const before = new Map(writes.map((write) => [write.after?.id, write.before]));
            expect(before.get("n-p")?.children).toEqual(["n-a", "n-b"]);
            // The recorded transaction the store never committed is not in the state.
            expect(before.get("n-v")).toBeUndefined();
          } finally {
            rebuilt.mockRestore();
          }
          const left = new Map((yield* two.loadEffect).map((n) => [n.id, n]));
          expect(left.get("n-b")).toEqual(edited);
          const ranks = ["n-a", "n-b", "n-c"].map((id) => {
            const rank = rankOf(left.get(id));
            return rank.ranked ? rank.order : "";
          });
          expect(ranks.every((rank, i) => i === 0 || (ranks[i - 1] ?? "") < rank)).toBe(true);
        }),
      ),
    ));

  test("a write the tail does not explain is read in full by the next commit", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const one = yield* scratchStore;
          const two = new SqliteStore(dirname(dirname(one.path)));
          yield* Effect.addFinalizer(() => two.closeEffect);
          yield* one.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
          // A hand write records nothing; a recorded commit after it starts
          // from the state the hand write left, which the tail cannot explain.
          withRawConnection(one.path, (db) => {
            db.prepare<unknown, [string, string]>("INSERT INTO nodes (id, body) VALUES (?, ?)").run(
              "n-x",
              canonicalJson(node("n-x", "by hand")),
            );
          });
          yield* two.commitEffect({ upserts: [node("n-b", "b")], deletes: [] }, { at: AT });

          const rebuilt = spyOn(StoreState, "of");
          try {
            const { writes } = yield* one.commitEffect(
              { upserts: [node("n-x", "x")], deletes: [] },
              { at: AT },
            );
            expect(rebuilt).toHaveBeenCalledTimes(1);
            expect(writes[0]?.before?.text).toBe("by hand");
          } finally {
            rebuilt.mockRestore();
          }
        }),
      ),
    ));

  test("a schema-9 store's count goes on, and its next state's name is its own", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          yield* store.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
          withRawConnection(store.path, (db) => {
            db.run("DROP TRIGGER nodes_rev_update");
            db.run(`CREATE TRIGGER nodes_rev_update AFTER UPDATE ON nodes BEGIN
              UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'rev';
            END`);
            db.run("UPDATE nodes SET body = body");
            db.run("UPDATE meta SET value = '9' WHERE key = 'schema_version'");
          });
          expect(yield* store.fingerprint).toBe("2");
          yield* store.commitEffect({ upserts: [node("n-a", "b")], deletes: [] }, { at: AT });
          expect(yield* store.fingerprint).toMatch(/^3-[0-9a-f]{8}$/);
        }),
      ),
    ));

  test("the fingerprint moves even when a commit changes no bytes", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          const same = node("n-a", "a");
          yield* store.commitEffect({ upserts: [same], deletes: [] }, { at: AT });
          const before = yield* store.fingerprint;

          // Byte-identical content still moves `rev`: this adapter names its
          // commits, where the JSONL adapter names its content.
          yield* store.commitEffect({ upserts: [same], deletes: [] }, { at: AT });
          expect(yield* store.fingerprint).not.toBe(before);
        }),
      ),
    ));

  test("a raw connection's write moves rev, so the fingerprint moves", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          yield* store.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });
          const before = yield* store.fingerprint;

          // A writer that knows nothing of `rev`: the triggers move it anyway.
          withRawConnection(store.path, (db) => {
            db.prepare<unknown, [string, string]>("INSERT INTO nodes (id, body) VALUES (?, ?)").run(
              "n-b",
              canonicalJson(node("n-b", "b")),
            );
          });

          expect(yield* store.fingerprint).not.toBe(before);
        }),
      ),
    ));

  test("a write that fails part-way through the transaction leaves the store untouched", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          yield* store.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });

          // Fail the second of two inserts, after the first has already been
          // written inside the transaction: nothing short of a real rollback
          // can leave the store as it was.
          withRawConnection(store.path, (db) => {
            db.run(
              `CREATE TRIGGER poison BEFORE INSERT ON nodes WHEN NEW.id = 'n-poison'
               BEGIN SELECT RAISE(ABORT, 'poisoned'); END`,
            );
          });
          const before = yield* store.fingerprint;

          const exit = yield* Effect.exit(
            store.commitEffect(
              {
                upserts: [node("n-good", "good"), node("n-poison", "poison")],
                deletes: ["n-a"],
              },
              { at: AT },
            ),
          );

          expect(Exit.isFailure(exit)).toBe(true);
          expect(isDomainError(failureOf(exit))).toBe(true);
          expect((yield* store.loadEffect).map((n) => n.id)).toEqual(["n-a"]);
          expect(yield* store.fingerprint).toBe(before);
        }),
      ),
    ));

  test("an undecodable row fails the whole load, naming that row", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const store = yield* scratchStore;
          yield* store.commitEffect({ upserts: [node("n-a", "a")], deletes: [] }, { at: AT });

          withRawConnection(store.path, (db) => {
            db.prepare<unknown, [string, string]>("INSERT INTO nodes (id, body) VALUES (?, ?)").run(
              "n-bad",
              '{"id":1}',
            );
          });

          const exit = yield* Effect.exit(store.loadEffect);
          const err = failureOf(exit);
          expect(isDomainError(err)).toBe(true);
          if (isDomainError(err)) {
            expect(err.code).toBe("invalid_input");
            expect(err.message).toContain("n-bad");
          }
        }),
      ),
    ));
});
