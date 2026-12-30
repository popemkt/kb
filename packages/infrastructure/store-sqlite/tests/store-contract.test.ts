/**
 * SqliteStore against the shared store and log contracts. The properties live
 * in `@kb/test-kit` because they are the ports', not this adapter's; what is
 * specific to sqlite — the schema, the write-lock failure, the triggers that
 * keep the fingerprint — is in `sqlite-store.test.ts`.
 */
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import {
  creationRecordContract,
  logContract,
  storeContract,
  tailContract,
  trashContract,
  reactionContract,
} from "@kb/test-kit";
import { sqliteStorePath } from "../src/index.ts";
import { SqliteStore } from "../src/sqlite-store.ts";

storeContract("SqliteStore", {
  makeStore: (root) => new SqliteStore(root),
  holdWriteLock: {
    cwd: import.meta.dir,
    script: `
      import { Database } from "bun:sqlite";
      const db = new Database(path);
      db.run("BEGIN IMMEDIATE");
    `,
  },
  // What is in the write-ahead log goes into the database file.
  settle: (path) => {
    const db = new Database(path);
    db.run("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close(false);
  },
});
reactionContract("SqliteStore", (root) => new SqliteStore(root));
trashContract("SqliteStore", (root) => new SqliteStore(root));
creationRecordContract("SqliteStore", (root) => new SqliteStore(root));

const scratchRoot = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "kb-tail-contract-"))),
  (root) => Effect.promise(() => rm(root, { recursive: true, force: true })),
);

tailContract(
  "SqliteTxTail",
  Effect.flatMap(scratchRoot, (root) =>
    Effect.map(
      Effect.acquireRelease(
        Effect.sync(() => new SqliteStore(root)),
        (store) => store.closeEffect,
      ),
      (store) => store.txTail,
    ),
  ),
);

logContract("SqliteStore", {
  makeStore: (root) => new SqliteStore(root),
  // A row out of the table. On this backend the record and the node rows are
  // one transaction, so no crash can actually produce this state — which is
  // why it has to be injected to prove the detection works at all.
  dropLastRecord: (root) =>
    withRawDb(root, (db) => {
      db.run("DELETE FROM tx WHERE rev = (SELECT MAX(rev) FROM tx)");
    }),
  // A trigger that aborts every insert — the same injection `s1` used for the
  // mid-write commit failure, and the only honest one on a backend where the
  // write cannot fail at the filesystem.
  breakTail: (root) =>
    withRawDb(root, (db) => {
      db.run("CREATE TRIGGER tx_readonly BEFORE INSERT ON tx BEGIN SELECT RAISE(ABORT, 'no'); END");
    }),
});

/** A second connection to the store's file, for the two injections above. */
function withRawDb(root: string, run: (db: Database) => void): void {
  const db = new Database(sqliteStorePath(root));
  try {
    run(db);
  } finally {
    db.close(false);
  }
}
