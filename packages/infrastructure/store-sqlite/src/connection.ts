/**
 * The store's one connection to `.kb/kb.sqlite`.
 *
 * Opened lazily and kept for the store's lifetime: `EffectStore` is built once
 * per session and handed around as a plain value — layers, actions and the
 * watcher all hold it and none of them has a scope to hang a connection off —
 * so the only owner with the right lifetime is the store itself.
 *
 * {@link SqliteConnection.peek} is the half that makes presence-based selection
 * work: reads must never bring the file into existence, or a store that was
 * only ever loaded from would make the selector see two stores under one root.
 */
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { Effect, Option, Predicate } from "effect";
import { durableCreateFile } from "@kb/file-write";
import { takeWriteLock, waitForLock } from "@kb/contracts";
import { domainError, ensureDomainError, isDomainError, type DomainError } from "@kb/model";
import { DatabaseFile } from "./database-file.ts";

/** Bumped when the table shape changes; stored in `meta` so a file can say. */
const SCHEMA_VERSION = "10";

/**
 * `meta.rev` is the store's commit mark, and the database keeps it: a trigger
 * per kind of row change on `nodes` bumps it, so it moves for every writer —
 * this store, another process, a hand-run `sqlite3` — and means the same thing
 * on every connection. One kind of change, one trigger each; sqlite has no
 * statement-level triggers, so a commit of n rows moves it by n.
 *
 * The count alone does not name a state: a store copied from another, or
 * checked out over it, can reach the same count another way. So each change
 * draws a few random digits after it (`12-9f3a61c0`), which a cast reads past.
 */
const REV_TRIGGERS = ["INSERT", "UPDATE", "DELETE"].map((change) => {
  const name = `nodes_rev_${change.toLowerCase()}`;
  return {
    drop: `DROP TRIGGER IF EXISTS ${name}`,
    create: `CREATE TRIGGER ${name} AFTER ${change} ON nodes
     BEGIN
       UPDATE meta SET value = (CAST(value AS INTEGER) + 1) || '-' || lower(hex(randomblob(4)))
       WHERE key = 'rev';
     END`,
  };
});

/** Check for a table without upgrading a database that does not have it yet. */
export function hasTable(db: Database, name: string): boolean {
  return (
    db
      .query<unknown, [string]>("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?")
      .get(name) !== null
  );
}

/** Columns of the transaction tail, empty before the table exists. */
export function tailColumns(db: Database): string[] {
  return db
    .query<{ name: string }, []>("PRAGMA table_info(tx)")
    .all()
    .map(({ name }) => name);
}

/** The store's commit mark: `meta.rev`, or null when the database has none. */
export function commitMark(db: Database): string | null {
  if (!hasTable(db, "meta")) return null;
  return (
    db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'rev'").get()?.value ?? null
  );
}

export interface SqliteConnection {
  /**
   * The open handle, or one for an existing file — never creates the file.
   * Null when nothing has written the store yet, or it is gone ({@link refusal}).
   */
  peek: () => Database | null;
  /** What refuses a read or write of a store that was at the path and is gone (`EffectStore`); null while it is not. */
  refusal: () => DomainError | null;
  /**
   * Read with {@link peek}'s handle, waiting without blocking while another
   * connection holds a lock the read meets, as {@link write} waits for its own.
   */
  read: <A>(run: (db: Database | null) => A) => Effect.Effect<A, DomainError>;
  /**
   * Wait for the write lock, then run and finish a transaction in one
   * synchronous turn. Check for a move before writing and after commit
   * (DESIGN.md → A database file that moved is a store that is gone).
   */
  write: <A>(run: (db: Database) => A) => Effect.Effect<A, DomainError>;
  readonly reserveRemoval: Effect.Effect<void, DomainError>;
  /** Remove `files`, the store's own, under the write lock, unless `refuse` throws. */
  remove: (
    files: readonly string[],
    refuse: (db: Database) => void,
  ) => Effect.Effect<void, DomainError>;
  /** Drop the handle. Tests own store lifetimes; production has one session. */
  close: () => void;
}

function hasCurrentSchema(db: Database): boolean {
  if (!hasTable(db, "meta")) return false;
  return (
    db.query<{ value: string }, []>("SELECT value FROM meta WHERE key = 'schema_version'").get()
      ?.value === SCHEMA_VERSION
  );
}

function migrate(db: Database): void {
  db.run("CREATE TABLE IF NOT EXISTS nodes (id TEXT PRIMARY KEY, body TEXT NOT NULL)");
  db.run("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)");
  // The store's durable transaction tail; see `tx-tail.ts` for what each
  // column is for. `IF NOT EXISTS` is the whole migration from schema 1: the
  // table is additive and an existing database gains an empty tail, which is
  // exactly the state `TxTail.isCurrent` already knows how to report.
  db.run(
    `CREATE TABLE IF NOT EXISTS tx (
       rev INTEGER PRIMARY KEY,
       at TEXT NOT NULL,
       origin TEXT,
       actor TEXT,
       person TEXT,
       session TEXT,
       via TEXT,
       callId TEXT,
       ops TEXT NOT NULL,
       mark TEXT NOT NULL,
       base TEXT
     )`,
  );
  // Schemas 4–9 each added one optional column to the tail.
  const columns = tailColumns(db);
  for (const name of ["actor", "session", "via", "base", "person", "callId"]) {
    if (!columns.includes(name)) {
      db.run(`ALTER TABLE tx ADD COLUMN ${name} TEXT`);
    }
  }
  db.run("CREATE INDEX IF NOT EXISTS tx_call ON tx (callId) WHERE callId IS NOT NULL");
  db.run(
    `INSERT INTO meta (key, value) VALUES ('schema_version', '${SCHEMA_VERSION}'), ('rev', '0')
     ON CONFLICT(key) DO NOTHING`,
  );
  // Made anew, since schemas 3 to 9 counted without the digits; the count
  // carries on from wherever they, or schema 2's store itself, left it.
  for (const { drop, create } of REV_TRIGGERS) {
    db.run(drop);
    db.run(create);
  }
  db.run(`UPDATE meta SET value = '${SCHEMA_VERSION}' WHERE key = 'schema_version'`);
}

/**
 * The lock another connection holds that `error` met, if it met one. SQLite
 * says more than that it is busy where it can (`SQLITE_BUSY_RECOVERY`, while
 * another reads a killed writer's log back), and each means the same here:
 * not now.
 */
function sqliteLockCode(error: unknown): "SQLITE_BUSY" | "SQLITE_LOCKED" | null {
  if (!Predicate.hasProperty(error, "code") || typeof error.code !== "string") return null;
  if (error.code.startsWith("SQLITE_BUSY")) return "SQLITE_BUSY";
  return error.code.startsWith("SQLITE_LOCKED") ? "SQLITE_LOCKED" : null;
}

/** Nobody let the store at `path` go before the wait for it ended. */
const stillBusy = (path: string): Effect.Effect<never, DomainError> =>
  Effect.fail(domainError("conflict", `store busy: timed out waiting for ${path}`, { path }));

/**
 * Run a read, all of it again while another connection holds a lock it meets.
 * The caller's deadline ends the wait only: a read that meets no lock is
 * answered however late it is, as the one after a commit has to be.
 */
function inTurn<A>(path: string, read: () => A): Effect.Effect<A, DomainError> {
  const once = Effect.try({
    try: () => {
      try {
        return Option.some(read());
      } catch (error) {
        if (sqliteLockCode(error) !== null) return Option.none();
        throw error;
      }
    },
    catch: (error) =>
      isDomainError(error)
        ? error
        : domainError("internal", error instanceof Error ? error.message : String(error)),
  });
  return Effect.flatMap(
    once,
    Option.match({
      onSome: (value) => Effect.succeed(value),
      onNone: () => waitForLock(() => once, stillBusy(path)),
    }),
  );
}

function beginWrite(db: Database): void {
  const journal = db.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get();
  if (journal?.journal_mode !== "wal") db.run("PRAGMA journal_mode = WAL");
  db.run("BEGIN IMMEDIATE");
}

/**
 * Take the write lock on what `open` answers, run a transaction there and
 * finish it, then `finished`, which may still refuse what was done: all in
 * one synchronous turn once the lock is had.
 */
function inWriteLock<A>(
  file: DatabaseFile,
  open: () => Database,
  run: (db: Database) => A,
  finished: () => void,
): Effect.Effect<A, DomainError> {
  const { path } = file;
  return takeWriteLock(
    () =>
      Effect.try({
        try: () => {
          let db: Database;
          try {
            db = open();
            beginWrite(db);
          } catch (error) {
            if (sqliteLockCode(error) !== null) return Option.none();
            throw error;
          }
          try {
            file.used();
            // Upgrade under the lock this write already acquired.
            if (!hasCurrentSchema(db)) migrate(db);
            const value = run(db);
            db.run("COMMIT");
            finished();
            return Option.some(value);
          } catch (error) {
            if (db.inTransaction) db.run("ROLLBACK");
            throw error;
          }
        },
        catch: (error) => {
          if (isDomainError(error)) return error;
          const message = error instanceof Error ? error.message : String(error);
          const lockCode = sqliteLockCode(error);
          return lockCode === null
            ? domainError("internal", `write ${path}: ${message}`, { path })
            : domainError("conflict", `store busy: ${message}`, { path, code: lockCode });
        },
      }),
    stillBusy(path),
  );
}

/** The connection to the store at `path`; `here` when one was found there already (`DatabaseFile`). */
export function sqliteConnection(path: string, here?: boolean): SqliteConnection {
  const file = new DatabaseFile(path, here);
  type Mode = "read" | "write" | "exclusive";
  let handle: { db: Database; mode: Mode } | null = null;

  const connect = (db: Database, mode: Mode): Database => {
    try {
      db.run("PRAGMA busy_timeout = 0");
      if (mode === "write") db.run("PRAGMA synchronous = NORMAL");
      // Before any access to the WAL. In exclusive mode SQLite keeps the
      // file lock past rollback, through the copy and until this handle closes.
      if (mode === "exclusive") {
        db.run("PRAGMA locking_mode=EXCLUSIVE");
        db.run("BEGIN EXCLUSIVE");
        db.run("ROLLBACK");
      }
    } catch (error) {
      db.close(false);
      throw error;
    }
    handle?.db.close(false);
    handle = { db, mode };
    file.opened();
    return db;
  };

  const gone = (): boolean => file.gone(handle?.db ?? null);
  const stillHere = (): void => {
    if (gone()) throw file.refusal();
  };

  const writer = (): Database => {
    stillHere();
    if (handle !== null && handle.mode !== "read") return handle.db;
    mkdirSync(dirname(path), { recursive: true });
    const flags = file.found ? { readwrite: true } : { create: true };
    return connect(new Database(path, flags), "write");
  };

  const peek = (): Database | null => {
    if (gone() || (handle === null && !existsSync(path))) return null;
    const db = handle?.db ?? connect(new Database(path, { readonly: true }), "read");
    // An empty file can be visible before another process creates its tables.
    let ready: boolean;
    try {
      ready = hasTable(db, "nodes");
    } catch (err) {
      // Apple SQLite needs a log even for a complete, standalone WAL database.
      if (
        process.platform !== "darwin" ||
        !Predicate.hasProperty(err, "code") ||
        err.code !== "SQLITE_CANTOPEN"
      )
        throw err;
      stillHere();
      durableCreateFile({ path: `${path}-wal`, body: "" });
      ready = hasTable(db, "nodes");
    }
    file.used();
    return ready ? db : null;
  };

  const drop = (): void => {
    handle?.db.close(false);
    handle = null;
  };

  const busy = () =>
    domainError("conflict", `store busy: close the other kb using ${path} and try again`, { path });
  const exclusive = (run: (db: Database) => void) =>
    Effect.try({
      try: () => {
        stillHere();
        if (handle?.mode !== "exclusive") drop();
        const db = handle?.db ?? connect(new Database(path, { readwrite: true }), "exclusive");
        file.used();
        run(db);
      },
      catch: (err) => (sqliteLockCode(err) === null ? ensureDomainError(err) : busy()),
    });

  return {
    peek,
    refusal: () => (gone() ? file.refusal() : null),
    read: (run) => inTurn(path, () => run(peek())),
    write: (run) => inWriteLock(file, writer, run, stillHere),
    reserveRemoval: exclusive(stillHere),
    remove: (files, refuse) =>
      exclusive((db) => {
        stillHere();
        refuse(db);
        // Keep WAL mode. If interrupted here, the next idle reader must still hold a lock.
        const checkpoint = db.query<{ busy: number }, []>("PRAGMA wal_checkpoint(TRUNCATE)").get();
        if (checkpoint?.busy !== 0) throw busy();
        file.keepLog(db);
        stillHere();
        for (const owned of files) rmSync(owned, { force: true });
        drop();
      }),
    close: () => {
      try {
        if (handle !== null) gone();
      } finally {
        drop();
      }
    },
  };
}
