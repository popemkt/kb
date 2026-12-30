/**
 * The files a connection has open, and whether they are still the store at
 * its path (`EffectStore`: a store can go). SQLite goes on writing to a
 * database, or a write-ahead log, that was removed or replaced under it and
 * says nothing, so this asks.
 */
import { constants, Database } from "bun:sqlite";
import {
  closeSync,
  constants as fs,
  copyFileSync,
  existsSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { goneStoreError } from "@kb/contracts";
import type { DomainError } from "@kb/model";

const moved = new Int32Array(2);
const releaseOriginal = new FinalizationRegistry<number>(closeSync);

/**
 * Apple's SQLite invalidates an open handle when the file moves. Keep
 * access to the original bytes even when the file has no name left.
 * Other SQLite builds may use process-wide locks, which closing another
 * descriptor would drop, so only open this one with Apple's library.
 */
let appleSQLite: boolean | undefined;
function invalidatesOnMove(db: Database): boolean {
  appleSQLite ??=
    db.query<{ id: string }, []>("SELECT sqlite_source_id() AS id").get()?.id.endsWith("aapl") ??
    false;
  return appleSQLite;
}

/** Whether the file `db` has open is not the one at its path any more: SQLite's own question, one stat. */
function hasMoved(db: Database): boolean {
  // A failed control leaves the output untouched. SQLITE_IOERR_VNODE
  // means the handle itself is no longer usable, even for a read.
  const status = db.fileControl(constants.SQLITE_FCNTL_HAS_MOVED, moved);
  if (status === 0) return moved[0] !== 0;
  if (status === 6922 && invalidatesOnMove(db)) return true;
  throw new Error(`SQLite could not check the open file (${status})`);
}

/** The file's inode, which tells it from another at the same path; null when there is none. */
function inodeAt(path: string): number | null {
  return statSync(path, { throwIfNoEntry: false })?.ino ?? null;
}

export class DatabaseFile {
  readonly path: string;
  readonly #logPath: string;
  readonly #backupPath: string;
  #original: number | null = null;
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
  opened(db: Database, mode: "read" | "write"): void {
    if (invalidatesOnMove(db) && this.#original === null) {
      this.#original = openSync(this.path, "r");
      releaseOriginal.register(this, this.#original, this);
    }
    this.#found = true;
    this.#mode = mode;
    this.#log = null;
  }

  closed(): void {
    if (this.#original === null) return;
    releaseOriginal.unregister(this);
    closeSync(this.#original);
    this.#original = null;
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
    if (itsLog) {
      const there = inodeAt(this.path);
      if (there !== null && (this.#original === null || there !== fstatSync(this.#original).ino)) {
        this.#partFromReplacement(db);
      }
    }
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
    if (this.#original === null) this.#keep(db);
    else this.#recover(this.#original);
    for (const file of [this.#logPath, `${this.path}-shm`]) rmSync(file, { force: true });
    // Apple SQLite requires a WAL beside a WAL database for read-only open.
    if (this.#original !== null) writeFileSync(this.#logPath, "", { flag: "wx" });
  }

  #keep(db: Database): void {
    writeFileSync(this.#backupPath, db.serialize());
    this.#kept = true;
    if (this.#mode === "write") db.run("PRAGMA wal_checkpoint(TRUNCATE)");
  }

  /**
   * Let SQLite replay the original log, never against the replacement.
   * A moved file a writer held gets its log back. Otherwise recover on
   * a private copy, so even a read-only handle can save the last writes.
   */
  #recover(fd: number): void {
    const original = fstatSync(fd);
    const movedTo =
      this.#mode === "write" && original.nlink === 1 ? realpathSync.native(`/dev/fd/${fd}`) : null;
    const dir = mkdtempSync(`${this.#backupPath}-`);
    try {
      const path = movedTo !== null && inodeAt(movedTo) === original.ino ? movedTo : `${dir}/db`;
      if (path !== movedTo) {
        // Positional reads leave the original available if recovery must retry.
        const bytes = new Uint8Array(original.size);
        let offset = 0;
        while (offset < bytes.length) {
          const n = readSync(fd, bytes, offset, bytes.length - offset, offset);
          if (n === 0) throw new Error("short read of the displaced store");
          offset += n;
        }
        writeFileSync(path, bytes);
      }
      copyFileSync(this.#logPath, `${path}-wal`, fs.COPYFILE_EXCL);
      const recovered = new Database(path, { readwrite: true });
      try {
        this.#keep(recovered);
      } finally {
        recovered.close(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
