/**
 * The files a connection has open, and whether they are still the store at
 * its path (`EffectStore`: a store can go). SQLite goes on writing to a
 * database, or a write-ahead log, that was removed or replaced under it and
 * says nothing, so this asks.
 */
import { constants, type Database } from "bun:sqlite";
import { existsSync, rmSync, statSync, writeFileSync } from "node:fs";
import { goneStoreError } from "@kb/contracts";
import type { DomainError } from "@kb/model";

const moved = new Int32Array(2);

/** Whether the file `db` has open is not the one at its path any more: SQLite's own question, one stat. */
function hasMoved(db: Database): boolean {
  db.fileControl(constants.SQLITE_FCNTL_HAS_MOVED, moved);
  return moved[0] !== 0;
}

/** The file's inode, which tells it from another at the same path; null when there is none. */
function inodeAt(path: string): number | null {
  return statSync(path, { throwIfNoEntry: false })?.ino ?? null;
}

export class DatabaseFile {
  readonly path: string;
  readonly #logPath: string;
  readonly #backupPath: string;
  #found: boolean;
  #kept = false;
  #mode: "read" | "write" = "read";
  /** The write-ahead log the open handle writes to, by its inode; null until it has one. */
  #log: number | null = null;

  /** `here` says a store was found at `path` already; without it, one is when its file is there now. */
  constructor(path: string, here = existsSync(path)) {
    this.path = path;
    this.#logPath = `${path}-wal`;
    this.#backupPath = `${path}.bak`;
    this.#found = here;
  }

  /** Whether there is, or was, a store here: one that nothing may make anew. */
  get found(): boolean {
    return this.#found;
  }

  /** A handle was opened on the file, one that may write to it or only reads. */
  opened(mode: "read" | "write"): void {
    this.#found = true;
    this.#mode = mode;
    this.#log = null;
  }

  /** The open handle has read the store, or written it, so its log is there. */
  used(): void {
    this.#log ??= inodeAt(this.#logPath);
  }

  /**
   * Whether the store is gone: its file missing, or the file or the log
   * `db` has open not the one at its path. Without its log a handle writes
   * where nobody reads, so a store whose log was taken away stays gone for
   * every handle on it, and its first file put back is not that store.
   */
  gone(db: Database | null): boolean {
    if (db === null) return this.#found && !existsSync(this.path);
    const logged = this.#log !== null;
    const itsLog = logged && inodeAt(this.#logPath) === this.#log;
    if (!hasMoved(db)) return logged && !itsLog;
    if (itsLog && existsSync(this.path)) this.#partFromReplacement(db);
    return true;
  }

  refusal(): DomainError {
    return goneStoreError(this.path, this.#kept ? this.#backupPath : undefined);
  }

  /**
   * Another file was put where the store was (a checkout, a `mv`), and the
   * store's write-ahead log is still beside it. SQLite would read that log
   * into the new file and mix the two, so it is taken away. It may hold the
   * last writes, so the store is kept whole first, as the JSONL store keeps
   * the file a commit replaces, and a handle that may write puts them in the
   * store's own file too, wherever that was moved.
   */
  #partFromReplacement(db: Database): void {
    writeFileSync(this.#backupPath, db.serialize());
    this.#kept = true;
    if (this.#mode === "write") db.run("PRAGMA wal_checkpoint(TRUNCATE)");
    for (const file of [this.#logPath, `${this.path}-shm`]) rmSync(file, { force: true });
  }
}
