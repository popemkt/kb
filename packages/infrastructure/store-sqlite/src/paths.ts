import { join } from "node:path";

/** The database file itself: the one path whose presence selects this adapter. */
export function sqliteStorePath(root: string): string {
  return join(root, ".kb", "kb.sqlite");
}

/** A moved database still needs attention even if only its log is left. */
export const sqliteWarningPath = (path: string) => `${path}.moved`;

/** Remove the database last. Once it goes a new store may create its own log. */
export function sqliteStoreFiles(root: string): readonly string[] {
  const db = sqliteStorePath(root);
  return [`${db}-wal`, `${db}-shm`, db];
}
