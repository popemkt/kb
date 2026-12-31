import type { Effect, Stream } from "effect";
import {
  domainError,
  type DomainError,
  type KbNode,
  type KbTx,
  type NodeWrite,
  type StoredGraph,
  type StoreTx,
} from "@kb/model";
import type { TxRecord, TxTail } from "./tx-log.ts";

/**
 * What the store looked like at one moment, as a value a session can hold and
 * compare. Opaque on purpose: callers ask "is this the store I last saw?", and
 * only the store knows what makes that true — {@link JsonlStore} hashes the
 * file's bytes, the SQLite store reads the change counter its triggers keep.
 * It names the state, not the reader: every instance over one root gives one
 * state one name, so a fingerprint read in one process is a condition another
 * can commit on, and two states that differ never share a name, so a store
 * that was replaced is not taken for the one it was. A string because
 * equality is the whole interface.
 */
export type StoreFingerprint = string;

/**
 * What one commit did.
 *
 * A store commits by merging: it reads the current state inside its own
 * exclusion, applies the transaction, and writes the result. So the state a
 * commit merged into is not necessarily the state its caller last read —
 * another process may have written in between, and that write is now in the
 * store whether the caller knows about it or not.
 *
 * `base` is what the commit actually merged into. A caller that had seen
 * exactly that can apply its own delta to its index; a caller that had not
 * has an index missing whatever the commit absorbed, and must reload. Null
 * means the store cannot say, which compares equal to nothing — the safe
 * direction, since it costs a reload and never a stale index.
 */
export interface StoreCommit {
  /** The exact local tail record; null for an empty transaction. Never inferred from a later tail read. */
  readonly record: KbTx | null;
  /** The nodes this commit wrote, against the state held under the store's exclusion. */
  readonly writes: readonly NodeWrite[];
  readonly base: StoreFingerprint | null;
  /** The store's fingerprint after the write. */
  readonly fingerprint: StoreFingerprint | null;
  /**
   * The transaction as the store applied it: the caller's `tx` passed through
   * `@kb/model`'s `rankTx` against the state it merged into, so every sibling
   * group it touched is well ranked (DESIGN.md → Sibling ranks). This is what
   * the tail recorded, and what a caller's index applies — never its own `tx`,
   * which may lack the ranks the store settled.
   */
  readonly tx: StoreTx;
}

/**
 * Effect-native persistence port. A port that leaks its adapter's platform
 * into R is not a port: the concrete store provides its own FileSystem, so a
 * consumer of {@link EffectStore} needs nothing but the store. `loadEffect` is
 * a value, not a nullary function — an Effect is already the deferred call.
 *
 * A store can go: be removed, converted to another backend, or have another
 * file put in its place between operations. Among kb writers a commit that
 * succeeds is in the store that is there (DESIGN.md → Storage). An instance whose
 * store is gone refuses every load and commit in words
 * ({@link goneStoreError}), its {@link fingerprint} is null, and it never
 * makes the store anew; what is there now is opened by a new instance. A
 * store that is one readable file may take another in its place for a hand
 * edit, which is a state like any other.
 */
export interface EffectStore {
  readonly path: string;
  /** Release held resources once the owner's operations have settled. Repeatable. */
  readonly closeEffect: Effect.Effect<void>;
  /**
   * The store's state as it moves, whoever moves it: the current
   * {@link fingerprint} once the subscription is armed, then each fingerprint
   * that differs from the last one emitted. Running the stream is the
   * subscription; interrupting it releases whatever the adapter holds.
   *
   * A commit by another instance over the same root — another process, a
   * hand edit — is observed without anyone asking. This instance's own
   * commits appear too when the platform reports them, and a consumer treats
   * that as a no-op: the commit's {@link StoreCommit} already said what it
   * did. The stream reports states, never writers.
   *
   * On the port because noticing an external write is a store property, like
   * reading and committing: how it is noticed (which files, which events) is
   * the adapter's layout, and a consumer that named files would be the port
   * leaking. The guarantee is stated once, in `DESIGN.md` → Storage, and
   * proved for every adapter by the store contract.
   */
  readonly changes: Stream.Stream<StoreFingerprint | null>;
  /** Read the last committed state even while another writer holds the lock. */
  readonly loadEffect: Effect.Effect<KbNode[], DomainError>;
  /**
   * The store's current fingerprint, or null when it cannot say (no store
   * written yet, or the backend has no cheap answer). Null never compares
   * equal to anything, so a session that gets one reloads.
   */
  readonly fingerprint: Effect.Effect<StoreFingerprint | null>;
  /**
   * The durable sequence of transactions this store has committed.
   *
   * On the store because only the store can make the node write and the log
   * record one act — see {@link TxTail}. It is read and appended
   * synchronously, and it is what a session's {@link KbTxLog} is a view of.
   */
  readonly txTail: TxTail;
  /**
   * Apply `tx`, record it on {@link txTail}, and report what the store did so
   * a caller can tell its own delta from the state that delta landed in. See
   * {@link StoreCommit}.
   *
   * Waiting for another writer's lock suspends the commit without blocking
   * the event loop. It spends the caller's `WriteLockDeadline` when supplied.
   * Expiry returns a conflict before writing anything.
   *
   * Ranks are settled here, inside the adapter's exclusion: `tx` is passed
   * through `rankTx` against the state it merges into before anything is
   * written, so a node committed without a rank gets one and two writers that
   * appended from the same read never leave siblings sharing a rank.
   *
   * `record` is the caller's half of the log entry — the rev is the tail's to
   * assign. It is required rather than optional because a commit nobody
   * recorded is exactly the hole this port used to have: the transaction
   * existed, the store wrote it, and no reader could ever learn what it was.
   * An empty `tx` is not recorded (it costs a rev and a frame and says
   * nothing), so a commit whose only purpose is to create the store leaves the
   * tail alone.
   *
   * `expected` makes the commit conditional: it lands only if the state it
   * would merge into is the one `expected` names, checked inside the same
   * exclusion as the write — see {@link staleCommitError}. Without it the
   * commit merges into whatever is there, which is what a session that
   * reconciles through {@link StoreCommit.base} wants; with it a caller that
   * decided on a state it read gets "that state is gone" instead of a merge.
   * When `validate` is supplied, the store calls it inside the same exclusion
   * with the finalized `applied` transaction (after `rankTx` against the live
   * `base` state) before writing anything. A non-null `DomainError` aborts the
   * commit with that error and leaves the store and tail untouched.
   */
  commitEffect(
    tx: StoreTx,
    record: TxRecord,
    expected?: StoreFingerprint,
    validate?: (applied: StoreTx, base: StoredGraph) => DomainError | null,
  ): Effect.Effect<StoreCommit, DomainError>;
}

/**
 * A whole store as a copy of it carries it: every node as the store holds
 * it, and what its tail still records, revs and all, with whether those
 * records describe the store ({@link TxTail.isCurrent}).
 */
export interface StoreImage {
  readonly nodes: readonly KbNode[];
  readonly txs: readonly KbTx[];
  readonly txsCurrent: boolean;
}

/**
 * A store that is files under a root: what copying, backing up and
 * converting one asks of its adapter beyond the port (DESIGN.md → Storage →
 * A copy is not an edit).
 */
export interface RootStore extends EffectStore {
  /**
   * Take `image` into this store, which holds no node, as it stands: nothing
   * is checked, ranked or recorded, since a copy writes nothing new, and the
   * tail becomes the image's, marked with this store's own fingerprint. One
   * act inside the adapter's exclusion; a store that holds nodes by then is
   * another writer's, so it is left alone and the failure is a `conflict`.
   * Return the fingerprint of the copy under that same lock, for rollback.
   */
  fillEffect(image: StoreImage): Effect.Effect<StoreFingerprint, DomainError>;
  /** Reserve exclusive access before copying a store whose open handles prevent removal. */
  readonly reserveRemovalEffect?: Effect.Effect<void, DomainError>;
  /**
   * Remove this store, every file of it, inside the adapter's exclusion, so
   * a writer waiting for its turn finds the store gone. Only while it is in
   * the state `expected` names, when one is given, as a conditional commit.
   */
  removeEffect(expected?: StoreFingerprint): Effect.Effect<void, DomainError>;
}

/**
 * The one refusal of a store that was at `path` and is not there any more
 * ({@link EffectStore}).
 * GAP [[01MAQ6JB5HHNQE0889WS560FH4]]: a running host does not go on to the
 * store that is there now.
 */
export function goneStoreError(path: string, recovery?: string): DomainError {
  const reason =
    recovery ??
    "it was removed, replaced or changed to another backend. Nothing was read or written; start kb again to open what is there now.";
  return domainError("not_found", `the store at ${path} is not there any more: ${reason}`, {
    path,
  });
}

/** The one refusal of a {@link RootStore.fillEffect} whose store holds nodes already. */
export function filledStoreError(path: string): DomainError {
  return domainError(
    "conflict",
    `${path} was written while it was copied into; it is left as it was`,
    {
      path,
    },
  );
}

/**
 * The one test of a conditional commit, shared by every adapter so the rule
 * cannot drift between them: no `expected` always passes, and otherwise the
 * state the commit would merge into must be exactly the named one. A store
 * that cannot name its state (`base` null) matches nothing — the safe
 * direction, since it costs the caller a re-read and never a blind write. The
 * failure is a `conflict`, and the adapter writes and records nothing.
 */
export function staleCommitError(
  expected: StoreFingerprint | undefined,
  base: StoreFingerprint | null,
): DomainError | null {
  if (expected === undefined || (base !== null && base === expected)) return null;
  return domainError("conflict", "store changed since it was read; read again before committing", {
    expected,
    actual: base,
  });
}

/**
 * What a store keeps of the state it last read or wrote, under the
 * fingerprint that names that state (DESIGN.md → Storage → a commit reads
 * what it lands on): handed back to a commit whose base is that same
 * fingerprint, or brought forward to it by the store when the store can
 * explain every write in between, and taken either way, so a commit that
 * fails keeps nothing. Never the truth — losing it costs one read.
 */
export class KeptState<T> {
  #kept: { readonly mark: StoreFingerprint; readonly value: T } | null = null;

  keep(mark: StoreFingerprint, value: T): void {
    this.#kept = { mark, value };
  }

  /**
   * What was kept under `mark`; else what `forward` makes of the state kept
   * under an older fingerprint, which is null when the store cannot carry
   * it to `mark`; else null. Nothing is kept after.
   */
  take(
    mark: StoreFingerprint | null,
    forward?: (from: StoreFingerprint, value: T) => T | null,
  ): T | null {
    const kept = this.#kept;
    this.#kept = null;
    if (kept === null || mark === null) return null;
    if (kept.mark === mark) return kept.value;
    return forward === undefined ? null : forward(kept.mark, kept.value);
  }
}
