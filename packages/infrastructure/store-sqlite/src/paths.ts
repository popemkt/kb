import { join } from "node:path";

/** The database file itself: the one path whose presence selects this adapter. */
export function sqliteStorePath(root: string): string {
  return join(root, ".kb", "kb.sqlite");
}

/**
 * Every file a store is under a root, database first, then the write-ahead
 * log and its shared-memory index: what a removal takes. What is kept of a
 * store another file took the place of (`database-file.ts`) is not among
 * them: it is that store's, and may be all there is of it.
 */
export function sqliteStoreFiles(root: string): readonly string[] {
  const db = sqliteStorePath(root);
  return [db, `${db}-wal`, `${db}-shm`];
}
