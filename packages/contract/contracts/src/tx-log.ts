import { Context, type Effect } from "effect";
import type { Actor, DomainError, KbTx, PersonRef, StoreTx } from "@kb/model";
import type { StoreFingerprint } from "./store.ts";

/**
 * The one producer of "what changed, in order".
 *
 * Before it, three surfaces each derived a delta of their own: persist held
 * the real transaction and dropped it, the hub re-diffed a private copy of
 * the node set to get it back, and a client that fell behind refetched the
 * whole graph. The log is authored once, at the commit that made it, and
 * every reader — the hub, a catching-up client, a replica index — reads the
 * same sequence.
 *
 * The sequence itself is not here: it lives in the store, as
 * {@link EffectStore.txTail}. This interface is the *view* of that tail a
 * session holds — the head it has caught up to, the subscribers it notifies,
 * and the two ways a transaction gets into the sequence. There is no window,
 * no ring and no second copy: a log that kept its own bounded history beside
 * a durable tail would be two records of one sequence, and the shorter one
 * would be the one that answered `snapshot-required` first.
 *
 * Reads are synchronous. An append is an effect so an adapter can wait for
 * its writer exclusion. The caller supplies the time from its Clock.
 *
 * Reached as {@link KbContext.log}, beside the index, and not also as a
 * Context service: a session already hands its collaborators to everything
 * that holds it, and a second accessor for the same instance is a second place
 * to keep in sync.
 */
export interface KbTxLog {
  /**
   * The rev of the newest transaction this session has caught up to; 0 when
   * the tail is empty. Per *store* and durable: it survives a restart, so a
   * client that reconnects with the rev it had is caught up with frames
   * instead of a full snapshot.
   */
  readonly head: number;

  /**
   * Adopt whatever the tail holds past {@link head} — records and notifies
   * each, oldest first, and returns them.
   *
   * This is how a transaction another process committed reaches this session:
   * the tail is the store's, so a CLI write is already in it by the time the
   * store's `changes` announces it, and reading it is cheaper and more truthful than
   * reconstructing the delta by diffing node sets. Also how a session's own
   * commit is recorded, since the store appends inside the commit.
   */
  refresh(): KbTx[];

  /**
   * Persist and record one transaction the store did not commit, and notify
   * subscribers.
   *
   * The saved-query virtual set is the live case: those nodes answer queries
   * and never reach the store, so nothing else would ever put them in the
   * sequence — and a client catching up with `since` would end with a graph a
   * fresh snapshot disagrees with. The other case is an unlogged store write
   * (a hand-edited `nodes.jsonl`), whose delta the watcher recovers by diff
   * because no transaction was ever recorded for it.
   */
  append(ops: StoreTx, at: string, origin?: string): Effect.Effect<KbTx, DomainError>;

  /**
   * Everything after `rev`, oldest first, or one page of it ({@link
   * TxTail.since}) when a `page` bounds the read. Empty when the caller is
   * current; a page ends before head when the reader should read on from its
   * last rev. It answers what this log has caught up to, so a reader that
   * must see another process's commits calls {@link refresh} first.
   *
   * `"snapshot-required"` when the log cannot express the difference as
   * frames. That is one answer with three causes, deliberately: the tail has
   * been compacted past `rev + 1`, `rev` is ahead of {@link head} because it
   * belongs to another store's counter, or the tail is behind the store it
   * describes (see {@link TxTail.isCurrent}) so no rev at or below head can be
   * trusted. All three mean the same thing to a caller, and naming them apart
   * would put the distinction at every call site instead of here.
   */
  since(rev: number, page?: TxPage): KbTx[] | "snapshot-required";

  /** Observe every subsequent append. Returns the unsubscribe. */
  subscribe(fn: (tx: KbTx) => void): () => void;
}

/**
 * The caller's half of a log record: when the transaction was made, and who
 * asked for it. The rev is not here because the tail assigns it — that is the
 * whole point of the tail owning the sequence.
 */
export interface TxRecord {
  /** The `Clock` reading of the surface that made the transaction. */
  readonly at: string;
  /** See {@link TxOrigin}. */
  readonly origin?: string;
  /** Who made the call that committed it, when an invocation did (`KbTx.actor`). */
  readonly actor?: Actor;
  /**
   * The person an identity provider named behind that call, when one did
   * (`KbTx.person`). The tail records only their id and name (`personRef`).
   */
  readonly person?: PersonRef;
  /** The tab session that call was made in, when it named one (`KbTx.session`). */
  readonly session?: string;
  /** The caller's label for the work that call belonged to, when it stated one (`KbTx.via`). */
  readonly via?: string;
  /** That call's own id, when its caller may send it again (`KbTx.callId`). */
  readonly callId?: string;
}

/**
 * The durable sequence of committed transactions, owned by the store.
 *
 * A graph commit publishes its node writes and the corresponding tail record
 * together. Every tail mutation takes the same exclusion as graph commits.
 * Reads are synchronous and do not change the store.
 */
export interface TxTail {
  /** The newest recorded rev; 0 when nothing is recorded. Survives reopen. */
  head(): number;

  /**
   * Whether {@link head} describes the store as it is now.
   *
   * False when a writer bypassed the log entirely, for example by editing
   * `nodes.jsonl` by hand. Each entry carries the store's durable commit mark.
   */
  isCurrent(): boolean;

  /** Everything the tail still holds, oldest first. */
  entries(): KbTx[];

  /**
   * The records after `rev`, oldest first, as one page: all of them without
   * a `page`, else as many as {@link pageLength} lets in. A reader that pages
   * through the tail decodes one page at a time, never the whole tail.
   */
  since(rev: number, page?: TxPage): KbTx[];

  /** Assign the next rev, persist the record, and return it. */
  append(ops: StoreTx, record: TxRecord): Effect.Effect<KbTx, DomainError>;

  /**
   * What the store committed since the state `from` names, through the state
   * it is in now, oldest first, with the fingerprint of that state; null
   * when the tail cannot show it recorded every write between (a hand edit,
   * a compacted tail, a record an earlier kb wrote without its base, or a
   * tail without the store's marks). Records of transactions the store did
   * not commit (the saved-query virtual set's) are left out: they wrote no
   * node. What a holder of the state `from` applies to reach the store's
   * current state without reading it; the rule is {@link committedSpan}.
   */
  committedSince(from: StoreFingerprint): TailSpan | null;

  /**
   * Whether a record here was committed by the call `callId` names: what
   * tells a call sent again from a new one (DESIGN.md → Action registry → A
   * call that is repeated). As far back as the tail reaches, whichever
   * session or process committed it.
   */
  holdsCall(callId: string): boolean;

  /**
   * Replace the tail's contents with `txs`, revs and all.
   *
   * `kb store migrate` is the caller: the nodes move byte-identically between
   * backends, so the sequence that produced them moves with them and a client
   * holding a rev is not forced into a snapshot by an operation that changed
   * nothing it can see.
   */
  adopt(txs: readonly KbTx[]): Effect.Effect<void, DomainError>;
}

/**
 * Who asked for the write, when the surface that took the request knows.
 *
 * Ambient rather than a parameter because that is what it is: no action cares
 * which client invoked it, and threading it through every handler to reach the
 * one line that records it would put a request-shaped argument in the domain.
 * A `Reference` has a default, so nothing downstream gains a requirement — an
 * origin-less surface (the CLI, the watcher) simply gets `undefined`.
 *
 * It names the producer, not the tab: `@kb/client` and the virtual set state
 * one. The tab a call was made in is the call's `session`, recorded beside it.
 *
 * It is a label on the transaction, not a filter: the server echoes every tx
 * to every watcher including its origin, so a client can recognise the
 * confirmation of its own optimistic apply instead of never hearing about it.
 */
export const TxOrigin = Context.Reference<string | undefined>("kb/TxOrigin", {
  defaultValue: () => undefined,
});

/**
 * One page of a read past a rev ({@link TxTail.since}): at most `limit`
 * records, and no more than `maxBytes` of their recorded ops.
 */
export interface TxPage {
  readonly limit: number;
  readonly maxBytes: number;
}

/**
 * How many of the records after a rev one page takes, given each one's size
 * in bytes, oldest first: at most `limit`, and only while their sizes fit in
 * `maxBytes` — but always the first, so a reader paging past one record larger
 * than a page still moves. The one statement of the rule; every tail applies
 * it to its own sizes.
 */
export function pageLength(sizes: readonly number[], page: TxPage): number {
  let bytes = 0;
  let taken = 0;
  for (const size of sizes) {
    if (taken >= page.limit || (taken > 0 && bytes + size > page.maxBytes)) break;
    bytes += size;
    taken += 1;
  }
  return taken;
}

/** The origin the saved-query virtual set carries. See {@link KbTxLog.append}. */
export const VIRTUAL_ORIGIN = "virtual";

/**
 * How many records a {@link TxTail} keeps before compacting, and what a
 * compaction leaves. One bound for every backend on purpose: a reader that can
 * be caught up (`since` below head) on one store must be caught up on the
 * other, so the bound is part of the contract, not an adapter's tuning knob.
 */
export const TX_TAIL_MAX_ENTRIES = 2048;
export const TX_TAIL_KEEP_ENTRIES = 1024;

/** The store's committed transactions from one state to another (`TxTail.committedSince`). */
export interface TailSpan {
  readonly txs: readonly StoreTx[];
  /** The state the transactions end on. */
  readonly mark: StoreFingerprint;
}

/** One tail record as {@link committedSpan} reads it: the marks it began and ended on, and its ops. */
export interface MarkedRecord {
  /** Null on a record written before tails recorded where it began. */
  readonly base: StoreFingerprint | null;
  readonly mark: StoreFingerprint;
  readonly ops: () => StoreTx;
}

/**
 * The one statement of how a tail shows it explains a span, shared by every
 * tail that records marks. From the last record that began on `from`, each
 * record must begin on the mark the one before it ended on, and the last
 * must end on `to`: a write the tail did not record moves the store's mark
 * with no record, so the next record begins on a mark no record left. A
 * record that began and ended on one mark wrote no node and is passed over.
 * `ops` is read only for the records taken.
 */
export function committedSpan(
  records: readonly MarkedRecord[],
  from: StoreFingerprint,
  to: StoreFingerprint,
): TailSpan | null {
  let start = -1;
  for (let i = records.length - 1; i >= 0; i--) {
    if (records[i]?.base === from) {
      start = i;
      break;
    }
  }
  if (start === -1) return null;
  const txs: StoreTx[] = [];
  let at = from;
  for (const record of records.slice(start)) {
    if (record.base !== at) return null;
    if (record.mark !== at) txs.push(record.ops());
    at = record.mark;
  }
  return at === to ? { txs, mark: to } : null;
}
