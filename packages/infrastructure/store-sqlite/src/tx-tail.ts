/**
 * The SQLite store's durable transaction tail: a `tx` table in the same
 * database as the nodes.
 *
 * ```sql
 * CREATE TABLE tx (rev INTEGER PRIMARY KEY, at TEXT NOT NULL,
 *                  origin TEXT, actor TEXT, person TEXT, session TEXT, via TEXT,
 *                  callId TEXT,
 *                  ops TEXT NOT NULL, mark TEXT NOT NULL, base TEXT);
 * ```
 *
 * `person` is the `canonicalJson` of the recorded `{id, name}` (`KbTx.person`).
 *
 * `callId` is indexed, since every call that names one is looked up by it
 * before it runs ({@link SqliteTxTail.holdsCall}).
 *
 * `ops` is the `canonicalJson` of the `StoreTx` — the nodes' own bytes again,
 * for the same reason the `nodes` table stores a body rather than a column per
 * field. `mark` is the store's commit mark (`meta.rev`, which is also its
 * fingerprint) as of that append, which is what {@link SqliteTxTail.isCurrent}
 * compares. `base` is the mark the append's transaction began on: a store
 * commit's rows moved the mark from `base` to `mark`, and a record of a
 * transaction the store did not commit leaves the two equal. Rows chained
 * base to mark are what {@link SqliteTxTail.committedSince} reads; null
 * on a row an earlier kb wrote, which chains to nothing.
 *
 * `rev` is the tail's own counter, not `meta.rev`: `meta.rev` counts row
 * changes, so it moves by n for a commit of n rows and also for a write that
 * recorded nothing (a hand-run `sqlite3`), and a sequence with holes in it is
 * a sequence a reader cannot tell from a compacted one.
 *
 * The row goes in inside the store's own `BEGIN IMMEDIATE`, so here the node
 * write and the record really are one act — there is no window for a crash to
 * land in and no order to choose. {@link SqliteTxTail.append} exists for the
 * transactions the store did not commit (the saved-query virtual set) and
 * wraps itself in one.
 */
import type { Effect } from "effect";
import type { Database } from "bun:sqlite";
import {
  canonicalJson,
  decodeStoredTx,
  type DomainError,
  recordedTx,
  type KbTx,
  personRef,
  type Actor,
  type PersonRef,
  type StoreTx,
} from "@kb/model";
import {
  TX_TAIL_KEEP_ENTRIES,
  TX_TAIL_MAX_ENTRIES,
  committedSpan,
  pageLength,
  type TailSpan,
  type TxPage,
  type TxRecord,
  type TxTail,
} from "@kb/contracts";
import { commitMark, hasTable, tailColumns, type SqliteConnection } from "./connection.ts";

interface TxRow {
  rev: number;
  at: string;
  origin: string | null;
  actor?: string | null;
  person?: string | null;
  session?: string | null;
  via?: string | null;
  callId?: string | null;
  ops: string;
}

/** Older stores may have no durable tail yet. */
function tailOf(db: Database | null): Database | null {
  return db !== null && hasTable(db, "tx") ? db : null;
}

function toKbTx(row: TxRow): KbTx {
  // Older tails omit columns that a later write will add.
  const { actor = null, person = null, session = null, via = null, callId = null } = row;
  return decodeStoredTx({
    rev: row.rev,
    at: row.at,
    ops: JSON.parse(row.ops),
    ...(row.origin === null ? {} : { origin: row.origin }),
    ...(actor === null ? {} : { actor: actor.startsWith("{") ? JSON.parse(actor) : actor }),
    ...(person === null ? {} : { person: JSON.parse(person) }),
    ...(session === null ? {} : { session }),
    ...(via === null ? {} : { via }),
    ...(callId === null ? {} : { callId }),
  });
}

/** Preserve the legacy scalar representation; identified actors use JSON in the same column. */
function sqlActor(actor: Actor | undefined): string | null {
  return actor === undefined ? null : typeof actor === "string" ? actor : canonicalJson(actor);
}

/** The recorded person, as its column holds it. */
function sqlPerson(person: PersonRef | undefined): string | null {
  return person === undefined ? null : canonicalJson(personRef(person));
}

export class SqliteTxTail implements TxTail {
  private readonly connection: SqliteConnection;

  constructor(connection: SqliteConnection) {
    this.connection = connection;
  }

  head(): number {
    const db = tailOf(this.connection.peek());
    if (db === null) return 0;
    return db.query<{ rev: number | null }, []>("SELECT MAX(rev) AS rev FROM tx").get()?.rev ?? 0;
  }

  isCurrent(): boolean {
    const db = this.connection.peek();
    // No database is no store and no tail: a consistent empty pair.
    if (db === null) return true;
    const last =
      tailOf(db)
        ?.query<{ mark: string }, []>("SELECT mark FROM tx ORDER BY rev DESC LIMIT 1")
        .get() ?? null;
    // An empty tail is current only while the store is empty too. `meta.rev`
    // counts row changes, so "0" is the store nothing has written a row to.
    if (last === null) return commitMark(db) === "0";
    return last.mark === commitMark(db);
  }

  entries(): KbTx[] {
    const db = tailOf(this.connection.peek());
    if (db === null) return [];
    return db.query<TxRow, []>("SELECT * FROM tx ORDER BY rev").all().map(toKbTx);
  }

  /**
   * One page past `rev` in two reads: the revs and sizes of up to `limit`
   * rows, which `pageLength` cuts, then only the rows it took, decoded. The
   * ops of a row the page does not take are never read.
   */
  since(rev: number, page?: TxPage): KbTx[] {
    const db = tailOf(this.connection.peek());
    if (db === null) return [];
    const columns = "SELECT * FROM tx";
    if (page === undefined) {
      return db
        .query<TxRow, [number]>(`${columns} WHERE rev > ? ORDER BY rev`)
        .all(rev)
        .map(toKbTx);
    }
    const sizes = db
      .query<{ rev: number; size: number }, [number, number]>(
        "SELECT rev, length(ops) AS size FROM tx WHERE rev > ? ORDER BY rev LIMIT ?",
      )
      .all(rev, page.limit);
    const last =
      sizes[
        pageLength(
          sizes.map((row) => row.size),
          page,
        ) - 1
      ];
    if (last === undefined) return [];
    return db
      .query<TxRow, [number, number]>(`${columns} WHERE rev > ? AND rev <= ? ORDER BY rev`)
      .all(rev, last.rev)
      .map(toKbTx);
  }

  append(ops: StoreTx, record: TxRecord): Effect.Effect<KbTx, DomainError> {
    // Not a store commit: no row moved, so it begins on the mark it records.
    return this.connection.write((db) => this.appendWithin(db, ops, record, commitMark(db)));
  }

  committedSince(from: string): TailSpan | null {
    const db = this.connection.peek();
    if (db === null) return null;
    // One read transaction: the rows and the mark they must end on are one state.
    return db.transaction(() => {
      const to = commitMark(db);
      return to === null ? null : this.committedBetween(db, from, to);
    })();
  }

  holdsCall(callId: string): boolean {
    const db = tailOf(this.connection.peek());
    // A tail no write of this kb has moved to its schema yet records no call.
    if (db === null || !tailColumns(db).includes("callId")) return false;
    return (
      db
        .query<{ rev: number }, [string]>("SELECT rev FROM tx WHERE callId = ? LIMIT 1")
        .get(callId) !== null
    );
  }

  /**
   * {@link committedSince} to the state marked `to`, read inside a
   * transaction the caller opened — how a commit brings its kept state
   * forward under the write lock. The rows from the last one that began on
   * `from` are read; the rule is `committedSpan`'s.
   */
  committedBetween(db: Database, from: string, to: string): TailSpan | null {
    if (!tailColumns(db).includes("base")) return null;
    const rows = db
      .query<TxRow & { base: string | null; mark: string }, [string]>(
        "SELECT * FROM tx WHERE rev >= (SELECT MAX(rev) FROM tx WHERE base = ?) ORDER BY rev",
      )
      .all(from);
    return committedSpan(
      rows.map((row) => ({ base: row.base, mark: row.mark, ops: () => toKbTx(row).ops })),
      from,
      to,
    );
  }

  adopt(txs: readonly KbTx[]): Effect.Effect<void, DomainError> {
    const kept = txs.slice(-TX_TAIL_KEEP_ENTRIES);
    return this.connection.write((db) => {
      db.run("DELETE FROM tx");
      const mark = commitMark(db) ?? "";
      const insert = db.prepare<
        unknown,
        [
          number,
          string,
          string | null,
          string | null,
          string | null,
          string | null,
          string | null,
          string | null,
          string,
          string,
        ]
      >(
        "INSERT INTO tx (rev, at, origin, actor, person, session, via, callId, ops, mark) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      for (const tx of kept) {
        insert.run(
          tx.rev,
          tx.at,
          tx.origin ?? null,
          sqlActor(tx.actor),
          sqlPerson(tx.person),
          tx.session ?? null,
          tx.via ?? null,
          tx.callId ?? null,
          canonicalJson(tx.ops),
          mark,
        );
      }
    });
  }

  /**
   * Insert one record inside a transaction the caller already opened — how the
   * store records its own commits, and the reason there is no crash window
   * between the node rows and the log entry on this backend. `base` is the
   * mark that transaction began on.
   */
  appendWithin(db: Database, ops: StoreTx, record: TxRecord, base: string | null): KbTx {
    const rev =
      (db.query<{ rev: number | null }, []>("SELECT MAX(rev) AS rev FROM tx").get()?.rev ?? 0) + 1;
    db.prepare<
      unknown,
      [
        number,
        string,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
        string,
        string,
        string | null,
      ]
    >(
      "INSERT INTO tx (rev, at, origin, actor, person, session, via, callId, ops, mark, base) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(
      rev,
      record.at,
      record.origin ?? null,
      sqlActor(record.actor),
      sqlPerson(record.person),
      record.session ?? null,
      record.via ?? null,
      record.callId ?? null,
      canonicalJson(ops),
      commitMark(db) ?? "",
      base,
    );

    // Compaction is part of the same transaction: a tail that shed its head
    // in a separate write could be observed with neither bound in force.
    const count = db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM tx").get()?.n ?? 0;
    if (count > TX_TAIL_MAX_ENTRIES) {
      db.prepare<unknown, [number]>(
        "DELETE FROM tx WHERE rev <= (SELECT MAX(rev) - ? FROM tx)",
      ).run(TX_TAIL_KEEP_ENTRIES);
    }

    return recordedTx(rev, ops, record);
  }
}
