import { Effect, Stream } from "effect";
import {
  staleCommitError,
  type EffectStore,
  type StoreCommit,
  type StoreFingerprint,
  type TxRecord,
} from "@kb/contracts";
import {
  writesOf,
  rankTx,
  StoreState,
  txIntegrityError,
  type DomainError,
  type KbNode,
  type StoredGraph,
  type StoreTx,
} from "@kb/model";
import { MemoryTxTail } from "@kb/tx-log";

/**
 * One atomic local store commit: the part of the graph it can change
 * (`StoreState.around`), immediately before it and immediately after.
 */
export interface LocalCommitChange {
  readonly before: KbNode[];
  readonly after: KbNode[];
  readonly tx: StoreTx;
}

/** In-memory persistence side of the browser's replicated kb session. */
export class BrowserStore implements EffectStore {
  readonly closeEffect = Effect.void;
  readonly path = "browser";
  readonly loadEffect: Effect.Effect<KbNode[], DomainError>;

  /**
   * In memory, because this store is a replica: the server's tail is the
   * durable one, and a second durable copy in the browser would be a record
   * with no authority claiming to be one.
   */
  readonly txTail = new MemoryTxTail();

  private state = new StoreState();
  private generation = 0;
  readonly fingerprint = Effect.sync(() => String(this.generation));
  /**
   * No other instance can write this store — the server pushes it its news —
   * so the current state is all there is to report.
   */
  readonly changes = Stream.fromEffect(this.fingerprint).pipe(Stream.concat(Stream.never));

  constructor(nodes: readonly KbNode[]) {
    this.replace(nodes);
    this.loadEffect = Effect.sync(() => [...this.state.values()]);
  }

  commitEffect(
    tx: StoreTx,
    record: TxRecord,
    expected?: StoreFingerprint,
    validate?: (applied: StoreTx, base: StoredGraph) => DomainError | null,
  ): Effect.Effect<StoreCommit, DomainError> {
    return this.commitWith(tx, record, expected, validate);
  }

  /**
   * An `EffectStore` view of this store that reports each commit it makes
   * with what stood immediately before and after `apply`, so a caller's undo
   * history sees only its own commits even when writes overlap.
   */
  scoped(onCommit: (change: LocalCommitChange) => void): EffectStore {
    return {
      path: this.path,
      loadEffect: this.loadEffect,
      fingerprint: this.fingerprint,
      changes: this.changes,
      closeEffect: this.closeEffect,
      txTail: this.txTail,
      commitEffect: (tx, record, expected, validate) =>
        this.commitWith(tx, record, expected, validate, onCommit),
    };
  }

  private commitWith(
    tx: StoreTx,
    record: TxRecord,
    expected: StoreFingerprint | undefined,
    validate?: (applied: StoreTx, base: StoredGraph) => DomainError | null,
    onCommit?: (change: LocalCommitChange) => void,
  ): Effect.Effect<StoreCommit, DomainError> {
    return Effect.suspend(() => {
      const base = String(this.generation);
      const stale = staleCommitError(expected, base);
      if (stale !== null) return Effect.fail(stale);
      const applied = rankTx(this.state, tx);
      if (validate !== undefined) {
        const refused = validate(applied, this.state);
        if (refused !== null) return Effect.fail(refused);
      }
      return Effect.succeed(this.commitNow(applied, record, base, onCommit));
    });
  }

  /**
   * The commit's critical section, as plain code: the check of the base, the
   * apply, the tail's record, the part either side and the fingerprint
   * returned all run in one synchronous step. An Effect step anywhere in it
   * would let the scheduler run another fiber's commit in between, and that
   * commit would then show in this one's `after`, so one Undo would revert
   * both.
   */
  private commitNow(
    applied: StoreTx,
    record: TxRecord,
    base: string,
    onCommit: ((change: LocalCommitChange) => void) | undefined,
  ): StoreCommit {
    const part = this.state.around(applied);
    const before = this.state.nodesOf(part);
    const writes = writesOf(applied, (id) => this.state.get(id));
    this.apply(applied);
    const kept =
      applied.upserts.length > 0 || applied.deletes.length > 0
        ? this.txTail.record(applied, record)
        : null;
    if (kept !== null) onCommit?.({ before, after: this.state.nodesOf(part), tx: applied });
    return { base, fingerprint: String(this.generation), tx: applied, record: kept, writes };
  }

  /**
   * Keep the store side current when the replica ingests a server tx. Taken
   * as given: the server's store already settled its ranks.
   */
  apply(tx: StoreTx): void {
    this.state.apply(tx);
    this.generation += 1;
  }

  /** Whether the nodes would still be an outline with a server tx (`ReplicaView.stands`); its values are the server's to judge. */
  stands(tx: StoreTx): boolean {
    return txIntegrityError(this.state, tx, tx.upserts) === null;
  }

  /** Replace the snapshot after an authoritative server snapshot. */
  replace(nodes: readonly KbNode[]): void {
    this.state = StoreState.of(nodes);
    this.generation += 1;
  }
}
