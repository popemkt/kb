import type { Database } from "bun:sqlite";
import { watch } from "node:fs";
import { dirname } from "node:path";
import { Effect, type Stream } from "effect";
import {
  canonicalJson,
  decodeStoredNode,
  domainError,
  isDomainError,
  rankTx,
  writesOf,
  StoreState,
  type DomainError,
  type KbNode,
  type StoredGraph,
  type StoreTx,
} from "@kb/model";
import {
  fingerprintChanges,
  KeptState,
  filledStoreError,
  staleCommitError,
  type RootStore,
  type StoreCommit,
  type StoreFingerprint,
  type StoreImage,
  type TxRecord,
} from "@kb/contracts";
import { commitMark, sqliteConnection, type SqliteConnection } from "./connection.ts";
import { sqliteStoreFiles, sqliteStorePath } from "./paths.ts";
import { SqliteTxTail } from "./tx-tail.ts";

interface NodeRow {
  id: string;
  body: string;
}

/**
 * SQLite backend: `<root>/.kb/kb.sqlite`.
 *
 * A row per node — `id` primary key, `body` the same `canonicalJson(node)` the
 * JSONL adapter writes — plus a `meta` table holding `schema_version` and
 * `rev`, which names the state (`connection.ts`). Not a column per
 * field: a node's bytes are what the store promises to give back, and DDL that
 * mirrored the node schema would be a second, partial copy of it.
 *
 * Commits are one `BEGIN IMMEDIATE … COMMIT` covering deletes, upserts and the
 * `rev` bump. There is no `.lock` file: sqlite's own write lock already is one,
 * and a second mechanism beside it would be the one that lies.
 *
 * Load is all-or-nothing like JSONL's: one undecodable row fails the whole
 * load, naming that row's id, and nothing is rewritten.
 *
 * The state this store last read or wrote is kept under its `rev`
 * (`KeptState`), so a commit that lands on that state settles its ranks
 * without decoding every row. Another writer moves `rev`; when the tail
 * recorded every write since (`TxTail.committedSince`), the commit
 * brings the kept state forward through those transactions, and otherwise it
 * reads every row.
 */
export class SqliteStore implements RootStore {
  readonly path: string;
  readonly loadEffect: Effect.Effect<KbNode[], DomainError>;
  readonly fingerprint: Effect.Effect<StoreFingerprint | null>;
  /** Sampled on any move in the database's directory; `meta.rev` decides. */
  readonly changes: Stream.Stream<StoreFingerprint | null>;
  readonly txTail: SqliteTxTail;
  private readonly connection: SqliteConnection;
  private readonly kept = new KeptState<StoreState>();
  private readonly files: readonly string[];

  /** The store under `root`; `here` when it was found there already, else as it is found now. */
  constructor(root: string, here?: boolean) {
    this.path = sqliteStorePath(root);
    this.files = sqliteStoreFiles(root);
    this.connection = sqliteConnection(this.path, here);
    this.loadEffect = loadNodes(this.connection, this.path, this.kept);
    this.fingerprint = fingerprintOf(this.connection);
    this.changes = fingerprintChanges({
      directories: [dirname(this.path)],
      watch,
      fingerprint: this.fingerprint,
    });
    this.txTail = new SqliteTxTail(this.connection);
  }

  commitEffect(
    tx: StoreTx,
    record: TxRecord,
    expected?: StoreFingerprint,
    validate?: (applied: StoreTx, base: StoredGraph) => DomainError | null,
  ): Effect.Effect<StoreCommit, DomainError> {
    return commitTx(
      this.connection,
      this.path,
      { tx, record, expected, validate },
      this.txTail,
      this.kept,
    );
  }

  fillEffect(image: StoreImage): Effect.Effect<void, DomainError> {
    return this.connection.write((db) => {
      if (db.query("SELECT 1 FROM nodes LIMIT 1").get() !== null) throw filledStoreError(this.path);
      const upsert = upsertNode(db);
      for (const node of image.nodes) upsert(node);
      // After the rows, whose triggers have moved the mark the tail is given.
      this.txTail.replaceWithin(db, image.txs, image.txsCurrent ? (commitMark(db) ?? "") : "");
    });
  }

  removeEffect(expected?: StoreFingerprint): Effect.Effect<void, DomainError> {
    return this.connection.remove(this.files, (db) => {
      const stale = staleCommitError(expected, commitMark(db));
      if (stale !== null) throw stale;
    });
  }

  readonly closeEffect = Effect.sync(() => this.connection.close());
}

/** Write one node as its row, over the one it has. */
function upsertNode(db: Database): (node: KbNode) => void {
  const row = db.prepare<unknown, [string, string]>(
    `INSERT INTO nodes (id, body) VALUES (?, ?)
     ON CONFLICT(id) DO UPDATE SET body = excluded.body`,
  );
  return (node) => {
    row.run(node.id, canonicalJson(node));
  };
}

interface CommitRequest {
  readonly tx: StoreTx;
  readonly record: TxRecord;
  readonly expected: StoreFingerprint | undefined;
  readonly validate: ((applied: StoreTx, base: StoredGraph) => DomainError | null) | undefined;
}

/**
 * Run one commit and return the fingerprint it merged into, with the
 * transaction as applied. Read inside the immediate transaction, after
 * sqlite's write lock is taken, so `base` is the state the writes below land
 * on, a conditional commit is checked against exactly that, and the ranks
 * `rankTx` settles are settled against it too.
 */
function commitTx(
  connection: SqliteConnection,
  path: string,
  { tx, record, expected, validate }: CommitRequest,
  txTail: SqliteTxTail,
  kept: KeptState<StoreState>,
): Effect.Effect<StoreCommit, DomainError> {
  return connection
    .write((db) => {
      const read = db.query<NodeRow, [string]>("SELECT id, body FROM nodes WHERE id = ?");
      const drop = db.prepare<unknown, [string]>("DELETE FROM nodes WHERE id = ?");
      const upsert = upsertNode(db);
      const base = commitMark(db);
      const stale = staleCommitError(expected, base);
      // Thrown to roll the transaction back; the connection passes it through.
      if (stale !== null) throw stale;
      // Taken, not read: a commit that fails leaves nothing kept. Brought
      // forward through what other writers committed since, which costs
      // what they wrote; a write the tail cannot explain costs every row.
      const state =
        kept.take(base, (from, held) => {
          const span = base === null ? null : txTail.committedBetween(db, from, base);
          if (span === null) return null;
          for (const step of span.txs) held.apply(step);
          return held;
        }) ??
        (tx.upserts.length === 0 && validate === undefined
          ? null
          : StoreState.of(storedNodes(db, path)));
      const applied = state === null ? tx : rankTx(state, tx);
      if (validate !== undefined && state !== null) {
        const refused = validate(applied, state);
        if (refused !== null) throw refused;
      }
      const writes = writesOf(applied, (id) => {
        if (state !== null) return state.get(id);
        const row = read.get(id);
        return row === null ? undefined : storedNode(row, path);
      });
      for (const id of applied.deletes) drop.run(id);
      for (const node of applied.upserts) upsert(node);
      // After the rows, whose triggers have moved `rev`, so the mark the
      // tail stamps is the one a reopen will read; inside the same
      // transaction, so on this backend the node rows and their log entry
      // are one act with no crash window between them. An empty
      // transaction is not recorded: it changes nothing and says nothing.
      const committedRecord =
        applied.upserts.length > 0 || applied.deletes.length > 0
          ? txTail.appendWithin(db, applied, record, base)
          : null;
      // Read under the write lock, after the triggers: the state this
      // commit leaves is the one a reopen will name.
      return { base, applied, state, after: commitMark(db), record: committedRecord, writes };
    })
    .pipe(
      Effect.map((committed) => {
        if (committed.state !== null && committed.after !== null) {
          committed.state.apply(committed.applied);
          kept.keep(committed.after, committed.state);
        }
        return {
          base: committed.base,
          fingerprint: committed.after,
          tx: committed.applied,
          record: committed.record,
          writes: committed.writes,
        };
      }),
    );
}

/**
 * `meta.rev`, which the database's own triggers move with every row change. It
 * moves for every writer, a hand-run `sqlite3` included, and on every commit
 * that touches a row — even one whose content is byte-identical to what was
 * there, where JSONL's content hash deliberately does not. And it is the
 * database's, not the connection's, so every reader names one state alike.
 * Null when the file does not exist, and null compares equal to nothing.
 */
function fingerprintOf(connection: SqliteConnection): Effect.Effect<StoreFingerprint | null> {
  return Effect.sync(() => {
    try {
      const db = connection.peek();
      return db === null ? null : commitMark(db);
    } catch {
      // The port promises no failure here; a store that cannot say says null.
      return null;
    }
  });
}

function loadNodes(
  connection: SqliteConnection,
  path: string,
  kept: KeptState<StoreState>,
): Effect.Effect<KbNode[], DomainError> {
  return Effect.suspend(() =>
    Effect.try({
      try: () => {
        const db = connection.peek();
        if (db === null) {
          const refusal = connection.refusal();
          if (refusal !== null) throw refusal;
          return [];
        }
        // One read transaction, so the mark names exactly the rows read: a
        // commit brings the kept state forward from that mark.
        const { mark, nodes } = db.transaction(() => ({
          mark: commitMark(db),
          nodes: storedNodes(db, path),
        }))();
        if (mark !== null) kept.keep(mark, StoreState.of(nodes));
        return nodes;
      },
      catch: (err) =>
        isDomainError(err)
          ? err
          : domainError("internal", err instanceof Error ? err.message : String(err)),
    }),
  );
}

/**
 * Every row, decoded. One bad row throws a DomainError naming it, so no caller
 * ever sees a partial KbNode[]. The load and the commit's rank settling read
 * the rows through this one decoder.
 */
function storedNodes(db: Database, path: string): KbNode[] {
  const rows = db.query<NodeRow, []>("SELECT id, body FROM nodes ORDER BY id").all();
  return rows.map((row) => storedNode(row, path));
}

function storedNode(row: NodeRow, path: string): KbNode {
  try {
    return decodeStoredNode(JSON.parse(row.body));
  } catch (err) {
    throw domainError(
      "invalid_input",
      `invalid node at ${path}#${row.id}: ${err instanceof Error ? err.message : String(err)}`,
      { path, id: row.id },
    );
  }
}
