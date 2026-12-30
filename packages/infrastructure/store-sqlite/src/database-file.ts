/**
 * The files a connection has open, and whether they are still the store at
 * its path (`EffectStore`: a store can go). SQLite goes on writing to a
 * database, or a write-ahead log, that was removed or replaced under it and
 * says nothing, so this asks.
 */
import { constants, type Database } from "bun:sqlite";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { durableCreateFile } from "@kb/file-write";
import { goneStoreError } from "@kb/contracts";
import type { DomainError } from "@kb/model";
import { sqliteWarningPath } from "./paths.ts";

const moved = new Int32Array(2);

/** Whether the file `db` has open is not the one at its path any more: SQLite's own question, one stat. */
function hasMoved(db: Database): boolean {
  const status = db.fileControl(constants.SQLITE_FCNTL_HAS_MOVED, moved);
  // Apple SQLite invalidates the handle on move (SQLITE_IOERR_VNODE),
  // leaving the output untouched.
  if (status === 6922) return true;
  if (status !== 0) throw new Error(`SQLite could not check the open file (${status})`);
  return moved[0] !== 0;
}

/** The file's inode, which tells it from another at the same path; null when there is none. */
function inodeAt(path: string): number | null {
  return statSync(path, { throwIfNoEntry: false })?.ino ?? null;
}

export class DatabaseFile {
  readonly path: string;
  readonly #logPath: string;
  readonly #warning: string;
  #found: boolean;
  #refusal: DomainError | null = null;
  /** The write-ahead log the open handle writes to, by its inode; null until it has one. */
  #log: number | null = null;

  /** `here` says a store was found at `path` already; without it, one is when its file is there now. */
  constructor(path: string, here = existsSync(path)) {
    this.path = path;
    this.#logPath = `${path}-wal`;
    this.#warning = sqliteWarningPath(path);
    this.#found = here;
  }

  /** Whether there is, or was, a store here: one that nothing may make anew. */
  get found(): boolean {
    return this.#found;
  }

  /** A handle was opened on the file, one that may write to it or only reads. */
  opened(): void {
    this.#found = true;
    this.#log = null;
  }

  /** The open handle has read the store, or written it, so its log is there. */
  used(): void {
    this.#log ??= inodeAt(this.#logPath);
  }

  /** A handle that no longer owns the path must leave any new log alone on close. */
  keepLog(db: Database): void {
    db.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, new Int32Array([1, 0]));
  }

  /**
   * Whether the store is gone: its file missing, or the file or the log
   * `db` has open not the one at its path. Without its log a handle writes
   * where nobody reads, so a store whose log was taken away stays gone for
   * every handle on it, and its first file put back is not that store.
   */
  gone(db: Database | null): boolean {
    if (this.#refusal !== null) return true;
    const warned = existsSync(this.#warning);
    if (db === null) {
      if (warned) this.#refusal = this.#recovery();
      return warned || (this.#found && !existsSync(this.path));
    }
    const itsLog = this.#log !== null && inodeAt(this.#logPath) === this.#log;
    const changed = hasMoved(db);
    if (!warned && !changed && (this.#log === null || itsLog)) return false;

    this.keepLog(db);
    const swapped = changed && itsLog;
    this.#refusal = warned || swapped ? this.#recovery() : goneStoreError(this.path);
    if (swapped && !warned) {
      try {
        // The name alone blocks opens, even if killed before the first byte.
        writeFileSync(this.#warning, this.#refusal.message, { flag: "wx", flush: true });
        const path = `${this.path}.bak-${crypto.randomUUID()}`;
        if (durableCreateFile({ path, body: db.serialize() })) this.#refusal = this.#recovery(path);
      } catch (error) {
        // Another holder warned first, or SQLite invalidated the old handle.
        if (!existsSync(this.#warning)) throw error;
      }
    }
    return true;
  }

  refusal(): DomainError {
    return this.#refusal ?? goneStoreError(this.path);
  }

  #recovery(copy?: string): DomainError {
    const kept = copy === undefined ? "" : ` (complete copy in ${copy})`;
    return goneStoreError(
      this.path,
      `its file moved and its old log remains at ${this.#logPath}${kept}. Close kb, move the log and ${this.path}-shm aside to keep the new file or put the old file back, then remove ${this.#warning} and reopen kb.`,
    );
  }
}
