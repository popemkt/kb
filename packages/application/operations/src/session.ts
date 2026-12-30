import type { NodeIndex } from "@kb/query";
import { seedRemovalNodes } from "@kb/seed";
import { Clock, Effect, Option, Random, Result } from "effect";
import {
  currentIso,
  creationChangesOf,
  extensionNameOf,
  extensionNodeId,
  judgedWrite,
  nodesAfter,
  provenancesOf,
  rankTx,
  SYSTEM_IDS,
  type DomainError,
  domainError,
  seenError,
  txIntegrityError,
  withCommitNotes,
  writeRefusalMessage,
  writesOf,
  type KbNode,
  type NodeId,
  type Provenances,
  type StoredGraph,
  type StoreTx,
} from "@kb/model";
import {
  CurrentCall,
  CurrentInterception,
  ExtensionCatalog,
  KbStore,
  TxOrigin,
  WriteLockDeadline,
  staleCommitError,
  writeLockEnd,
  type ActionInvocation,
  type CheckedWrite,
  type KbContext,
  type StoreCommit,
  type StoreFingerprint,
  type TxRecord,
} from "@kb/contracts";
import {
  captureLiveFrame,
  expectedBypassOf,
  forHostBypass,
  inspectFrame,
  writeActor,
  withoutAuthority,
} from "./acting-family.ts";
import { CurrentCommitFrame, isRepeat } from "./commit-frame.ts";
import { guardCommit, refusalOf } from "./interception.ts";
import { scriptWriteRefusal } from "@kb/sandbox";
import {
  holdsFor,
  lockControlRefusal,
  nonLockPersonWriteRefusal,
  trashRemovalRefusal,
} from "./write-refusal.ts";

/**
 * The store as this session last saw it.
 *
 * Reload exists for one reason — another process may have written the store —
 * and that question has a cheap answer. Without it, every defensive reload
 * (the HTTP path before each action, the watcher after each write) pays a full
 * parse and index build to discover that nothing changed, and a session's own
 * write looks exactly like someone else's.
 *
 * What makes two states "the same" is the store's business, not this module's:
 * it hands out an opaque {@link StoreFingerprint} and these functions only
 * compare. Kept beside reload rather than on `KbContext`: it is this module's
 * memory of the store, not part of the session's contract.
 */
const seen = new WeakMap<KbContext<NodeIndex>, StoreFingerprint>();

/** A preview identifies the snapshot it read, even across processes. */
export const snapshotOf = (ctx: KbContext<NodeIndex>) => seen.get(ctx);

/**
 * Record that this session's index holds the store's state as `synced`
 * names it. Opening a session builds the index from the store it just read,
 * so it says so here; without that first mark the next reload rebuilds an
 * index that is already correct.
 *
 * `synced` is read before the nodes were: a write landing between the two
 * leaves nodes newer than the mark, and the next reload applies that write
 * again, which leaves them as they are. Read after, the mark would name a
 * write the index never saw, and a reload that applies only what came
 * after the mark would never bring it in.
 */
export function noteStoreSynced(ctx: KbContext<NodeIndex>, synced: StoreFingerprint | null): void {
  if (synced !== null) seen.set(ctx, synced);
}

/**
 * Bring the session up to date with the store. A no-op when the store is in
 * the state this session last read or wrote; the transactions other writers
 * committed since, when the store's tail can show they are every write
 * between (`TxTail.committedSince`); else a full read and index rebuild.
 *
 * Answers the stored nodes the reload replaced, or null when the session was
 * already current, so a caller that must say what moved (the server's ingest
 * of another writer's change) compares against the state it actually held,
 * and asks nothing of the graph when nothing moved.
 *
 * The index keeps its virtual nodes (saved queries materialised by `kb ui`,
 * which live in the index and never in jsonl) across the rebuild, so a
 * post-write reload cannot leave the graph empty of them — and a `sys.query.*`
 * that really was persisted and then deleted cannot resurrect, because it was
 * never in the virtual set.
 */
export const reloadEffect = Effect.fn("kb.reload")(function* (
  ctx: KbContext<NodeIndex>,
): Effect.fn.Return<ReadonlyArray<KbNode> | null, DomainError, KbStore> {
  const store = yield* KbStore;
  const fingerprint = yield* store.fingerprint;
  const held = seen.get(ctx);
  if (fingerprint !== null && fingerprint === held) return null;
  const replaced = ctx.index.storedNodes();
  // What other writers committed since the state this session holds, when
  // the tail recorded every write between: applied as this session's own
  // commits are, instead of reading and indexing the whole graph again.
  const span = held === undefined ? null : store.txTail.committedSince(held);
  if (span !== null) {
    for (const tx of span.txs) ctx.index.applyTx(tx);
    seen.set(ctx, span.mark);
    return replaced;
  }
  const loaded = yield* store.loadEffect;
  ctx.index.rebuild(loaded);
  if (fingerprint !== null) seen.set(ctx, fingerprint);
  return replaced;
});

/**
 * Who answers for a commit's writes to system nodes: a person's write is
 * `checked` against the system-write rule; the owner's force (`forced`) and
 * kb's own code writing the schema it owns (`system`: a migration, a family
 * minting its nodes, a fixture) are not. Locks are enforced on every write
 * regardless of `systemWrites`, unless private host code supplies a live
 * operation-specific {@link HostBypassGrant}.
 */
type SystemWrites = "checked" | "forced" | "system";

export interface PersistOptions {
  readonly systemWrites?: SystemWrites;
  /**
   * The state the commit lands on, or it fails `conflict` and writes
   * nothing (the store's conditional commit): for a write decided on a
   * state its caller read. Without it, the commit merges into whatever is
   * there.
   */
  readonly expected?: StoreFingerprint;
  /**
   * What the transaction puts back as a store held it: `state`, the whole
   * of one (a backup), or the nodes of a delete it takes back
   * (`node.putBack`). It was the store's then, so it is not judged as a new
   * write is: a state neither for its values nor for its shape, a node not
   * for the values it held.
   */
  readonly putsBack?: "state" | readonly KbNode[];
  /**
   * What the commit says of where nodes were, where the plan worked it out:
   * several calls committed as one say what each alone would (`node.batch`).
   * Without it, the commit works it out of the transaction.
   */
  readonly says?: Provenances;
  /** Nodes whose creation record must be marked changed (`node.merge`, `migration.apply`). */
  readonly markedChanged?: readonly NodeId[];
}

/**
 * Commit a transaction and move the index with it.
 *
 * The catch-up first is not defensive noise: the store commits under a lock by
 * reloading, merging and replacing the whole file, so anything another process
 * wrote lands in the file this commit produces. It also means integrity is
 * checked against the graph the commit will actually merge into.
 *
 * The catch-up cannot be the whole answer, though: it happens outside the
 * store's lock, so a write can still land between it and the merge. So the
 * commit is conditional on the state the checks below read (the store's
 * conditional commit): a commit's integrity, system-write rule and guards
 * hold for the state it lands on, whoever else writes at the same time, and
 * a guard's "one node per key" is a promise across processes, not a hope.
 * For a transaction authored independently of the graph, the same write is checked and
 * committed again under the session retry policy (DESIGN.md → Storage). A
 * caller that names its own `expected` (a write planned from what it read)
 * gets that state or the conflict, and can plan again itself. A write that
 * derives its transaction from the graph uses {@link persistPlannedEffect}.
 *
 * The transaction is recorded by the commit itself: the store's tail is
 * durable and the store is the only thing that can make the node write and
 * the record one act, so this function hands the commit the caller's half of
 * the entry (`at`, and the ambient {@link TxOrigin}) and then asks the log to
 * catch up to whatever the tail now holds. `refresh` rather than an append,
 * because the same call also adopts anything another process appended in the
 * meantime — the log has one way to learn what happened, not two.
 *
 * A person's write to a virtual node is refused the same way
 * (`virtualWriteRefusal`): it is file-backed, whatever its id.
 *
 * The commit is the one owner of the system-write rule (`systemTxRefusal`,
 * DESIGN.md → Data model → write protection): a transaction that writes a
 * `sys.*` node beyond what a person may write there is refused here, before
 * the store is touched, whoever planned it. A commit made with the owner's
 * force, or by kb's own code writing its own schema, says so in
 * `systemWrites`; nothing skips the check by not calling it.
 *
 * What the commit says of a node that goes into Trash or leaves it
 * (`provenancesOf`) is worked out here too, so an action, a raw
 * transaction and the page's own copy say it alike. It is after the
 * refusals, which judge what the caller wrote, and after the seed choices, which record
 * what a person cleared. A store put back whole is as it was.
 * The creation record (`creationChangesOf`) is written the same way, beside
 * Trash provenance (`withCommitNotes`), and only the commit writes it.
 *
 * Inside a script's invocation, what the commit writes is bounded to the
 * script's subject (`scriptWriteRefusal`), so no action can write past it.
 *
 * Inside an invocation, the guards are asked again with what the commit
 * writes (`guardCommit`), and a refusal is made here, before the store is
 * touched, as a guard reads what is written (the governance family's
 * approval guard would refuse a write to an approval policy with no person
 * behind the call; it is not contributed for now).
 */
export const persistEffect = Effect.fn("kb.persist")(function* (
  ctx: KbContext<NodeIndex>,
  tx: StoreTx,
  options: PersistOptions = {},
): Effect.fn.Return<StoreCommit, DomainError, KbStore> {
  const commit = persistAttempt(ctx, tx, options);
  return yield* options.expected === undefined ? retryCommit(Effect.result(commit)) : commit;
});

// Preparing a write may itself refuse. Only a conflict during commit starts another attempt.
const retryCommit = Effect.fnUntraced(function* <A, E, R>(
  attempt: Effect.Effect<Result.Result<A, DomainError>, E, R>,
) {
  // One wait, started as the write begins, covers every attempt's lock.
  const deadline = yield* writeLockEnd;
  const run = Effect.provideService(attempt, WriteLockDeadline, deadline);
  let delayCap = 10;
  for (;;) {
    const result = yield* run;
    if (Result.isSuccess(result)) return result.success;
    const { failure } = result;
    if (failure.code !== "conflict") return yield* failure;

    const now = yield* Clock.currentTimeMillis;
    const delay = delayCap * (yield* Random.next);
    if (now + delay >= deadline) return yield* failure;
    yield* Effect.sleep(delay);
    if ((yield* Clock.currentTimeMillis) >= deadline) return yield* failure;
    delayCap = Math.min(delayCap * 2, 250);
  }
});

/**
 * Who made a call, as what it commits records them (`TxRecord`): its actor,
 * the person it was made for, its tab session, its via and its id, each only
 * when said. Recorded with what it wrote; nothing decides by it but its id,
 * which tells the same call sent again (`isRepeat`).
 */
function callRecord(invocation: ActionInvocation | undefined): Omit<TxRecord, "at" | "origin"> {
  if (invocation === undefined) return {};
  const { actor, person, session, via, callId } = invocation;
  return {
    actor,
    ...(person === undefined ? {} : { person }),
    ...(session === undefined ? {} : { session }),
    ...(via === undefined ? {} : { via }),
    ...(callId === undefined ? {} : { callId }),
  };
}

/**
 * What refuses `tx` over the state the session has caught up to, read as a
 * graph. A transaction planned on a state that has moved is a `conflict`
 * before it is anything else: read against another state it may look broken
 * (a sibling another writer deleted), which says nothing of whether the
 * write is right.
 */
function graphRefusal(
  ctx: KbContext<NodeIndex>,
  tx: StoreTx,
  { expected, putsBack }: PersistOptions,
): DomainError | null {
  const moved = staleCommitError(expected, seen.get(ctx) ?? null);
  if (moved !== null) return moved;
  const broken = putsBack === "state" ? null : txIntegrityError(ctx.index.stored, tx, putsBack);
  return broken === null
    ? null
    : domainError("invalid_input", `invalid graph transaction: ${broken}`);
}

function checkPermissions(
  rules: KbContext["rules"] | undefined,
  write: CheckedWrite,
): DomainError | null {
  if (rules === undefined || rules.length === 0)
    return domainError("forbidden", "This build has no write checks. Nothing was saved.", {
      rule: "check-failed",
    });
  for (const { name, decide } of rules) {
    try {
      const refusal = decide(write);
      if (refusal !== null)
        return domainError(refusal.code, refusal.message, {
          ...refusal.details,
          rule: refusal.rule,
          id: refusal.id,
          ...(write.by.action === null ? {} : { action: write.by.action }),
        });
    } catch {
      return domainError(
        "forbidden",
        `kb could not check this change (${name}). Nothing was saved.`,
        {
          rule: "check-failed",
          family: name,
        },
      );
    }
  }
  return null;
}

/**
 * Build the synchronous single-gate lock validator over a finalized delta
 * (`applied` against `base`). Re-reads the live execution frame on every call
 * so an in-flight write loses authority and grants the instant its action
 * exits, and passes the caller's `authored` delta so `lockTxRefusal` can
 * distinguish a benign rank repair from moving a locked node and judge the
 * caller's own Trash provenance edits apart from the commit's.
 */
const makeCommitValidator = Effect.fnUntraced(function* (
  rules: KbContext["rules"],
  options: PersistOptions,
  authored: StoreTx,
): Effect.fn.Return<(applied: StoreTx, base: StoredGraph) => DomainError | null> {
  const readFrame = yield* captureLiveFrame;
  const catalog = Option.getOrUndefined(yield* Effect.serviceOption(ExtensionCatalog));
  const expectedGrant = expectedBypassOf(options);

  return (applied: StoreTx, base: StoredGraph): DomainError | null => {
    const frame = readFrame();
    const live = frame.kind === "live" ? frame.state : null;
    const by = writeActor(live);
    const action = by.action === null ? {} : { action: by.action };
    const judged = judgedWrite(applied, base);
    const trash = trashRemovalRefusal(judged);
    if (trash !== null) {
      return domainError("forbidden", writeRefusalMessage(trash), { ...trash, ...action });
    }
    if (expectedGrant !== null && live?.grant === expectedGrant) {
      return null;
    }
    const lockWrite = live?.lockWrite ?? null;
    const uninstall = typeof lockWrite === "object" ? lockWrite : null;
    if (
      uninstall &&
      (by.action !== "extension.remove.delete" ||
        judged.removes.length !== uninstall.removes.size ||
        judged.removes.some((id) => !uninstall.removes.has(id)))
    )
      return domainError("conflict", "The removal no longer matches the confirmed nodes.");
    const canSwitch = live !== null && !live.insideExtension && live.provenance !== "automated";
    const controlRefused = lockControlRefusal(judged, base, holdsFor(by), lockWrite, canSwitch);
    if (controlRefused !== null) {
      return domainError("forbidden", controlRefused.message, {
        ...controlRefused.details,
        ...action,
      });
    }
    return checkPermissions(rules, {
      before: base,
      after: nodesAfter((id) => base.get(id), applied).get,
      change: judged,
      asked: authored,
      by,
      catalog,
    });
  };
});

const creationContextOf = Effect.fnUntraced(function* (options: PersistOptions) {
  const actingFrame = yield* inspectFrame;
  const live = actingFrame.kind === "live" ? actingFrame.state : null;
  return {
    actor: live !== null && live.holder !== null ? extensionNodeId(live.holder) : null,
    hostUpkeep: live?.grant === "seed.reconcile" && expectedBypassOf(options) === "seed.reconcile",
    ...(options.putsBack === undefined || options.putsBack === "state"
      ? {}
      : { putBack: new Set(options.putsBack.map((node) => node.id)) }),
    ...(options.markedChanged === undefined
      ? {}
      : { markedChanged: new Set(options.markedChanged) }),
  };
});

/**
 * One attempt of {@link persistEffect}: catch up, finalize (seed choices +
 * rank repairs), check the gate and commit guards against the finalized delta,
 * and commit on the state the checks read with the same validator enforced
 * inside the store's write exclusion.
 */
const persistAttempt = Effect.fn("kb.persist.attempt")(function* (
  ctx: KbContext<NodeIndex>,
  tx: StoreTx,
  options: PersistOptions,
): Effect.fn.Return<StoreCommit, DomainError, KbStore> {
  const store = yield* KbStore;
  const origin = yield* TxOrigin;
  yield* reloadEffect(ctx);
  const checkedOn = seen.get(ctx);
  const broken = graphRefusal(ctx, tx, options);
  if (broken !== null) return yield* broken;
  const call = yield* CurrentCall;
  const frame = yield* CurrentCommitFrame;
  if (call !== null && isRepeat(call.invocation, frame, store)) {
    return yield* domainError("internal", `${call.invocation.id} was committed already`);
  }
  const { systemWrites = "checked" } = options;
  const action = call === null ? {} : { action: call.invocation.id };
  const at = yield* currentIso;
  // GAP [[01M549TK1WP4E6T4QHNDRSDYQA]]: a direct client's index knows only bundled owners.
  const choices =
    systemWrites === "system"
      ? []
      : seedRemovalNodes(
          tx,
          (id) => ctx.index.getNode(id),
          (id) =>
            ctx.index.related(id, ":node/owner").length > 0 ||
            (extensionNameOf(id) !== undefined &&
              ctx.index.getNode(SYSTEM_IDS.extensionsRoot)?.children.includes(id) === true),
          at,
        );
  const chosen = choices.length === 0 ? tx : { ...tx, upserts: [...tx.upserts, ...choices] };
  const { stored } = ctx.index;
  const write =
    options.putsBack === "state"
      ? chosen
      : withCommitNotes(chosen, stored, {
          trash: options.says ?? (yield* provenancesOf(chosen, stored)),
          creation: creationChangesOf(tx, stored, yield* creationContextOf(options)),
        });
  const finalized = rankTx(stored, write);
  const validate = yield* makeCommitValidator(ctx.rules, options, tx);
  const gated = validate(finalized, stored);
  if (gated !== null) return yield* gated;
  if (systemWrites === "checked") {
    const refused = nonLockPersonWriteRefusal(judgedWrite(tx, stored), ctx.index);
    if (refused !== null) {
      return yield* domainError("forbidden", writeRefusalMessage(refused), {
        ...refused,
        ...action,
      });
    }
  }
  if (call !== null) {
    const outOfReach = scriptWriteRefusal(call.invocation, tx, ctx);
    if (outOfReach !== null) {
      return yield* domainError("forbidden", outOfReach.message, outOfReach.details);
    }
  }
  if (call !== null) {
    const writes = writesOf(finalized, (id) => ctx.index.getNode(id));
    // The commit's guards decide about it as the call, at read scope and with no
    // acting family: a guard cannot write or claim the enclosing family's lock authority.
    const outcome = yield* withoutAuthority(
      guardCommit(yield* CurrentInterception, {
        ctx,
        ...call,
        writes,
        nodeOf: (id) => ctx.index.getNode(id),
      }).pipe(
        Effect.provideService(CurrentCall, Object.freeze({ ...call, scope: "read" as const })),
      ),
    );
    const refusal = refusalOf(outcome, call.invocation);
    if (refusal !== null) return yield* domainError(refusal.code, refusal.message, refusal.details);
  }
  const caughtUpTo = seen.get(ctx) ?? null;
  const commit = yield* store.commitEffect(
    write,
    { at, origin, ...callRecord(call?.invocation) },
    checkedOn,
    validate,
  );
  // Once durable, reconciliation and receipt capture finish even if the caller is interrupted.
  yield* Effect.uninterruptible(
    Effect.gen(function* () {
      if (commit.base !== null && commit.base === caughtUpTo) {
        // The store's version of the delta: it carries the ranks the commit
        // settled, which `tx` may not.
        ctx.index.applyTx(commit.tx);
        if (commit.fingerprint !== null) seen.set(ctx, commit.fingerprint);
      } else {
        // The commit merged into a store this session had not read, so the file it
        // wrote holds nodes our delta does not mention. Applying only `tx` would
        // leave the index short of them and the stamp would call that current.
        // Forget the stamp and read what was actually written.
        seen.delete(ctx);
        yield* reloadEffect(ctx);
      }
      ctx.log.refresh();
      if (frame !== null) yield* frame.capture(commit);
    }),
  );
  return commit;
});

/**
 * What a plan answers: the transaction, which of its nodes it puts back as a
 * store held them, and what the commit says of it where the plan knows
 * ({@link PersistOptions.says}).
 */
export interface PlannedWrite extends Pick<PersistOptions, "says" | "markedChanged"> {
  readonly upserts: readonly KbNode[];
  readonly deletes: readonly NodeId[];
  readonly putBack?: readonly KbNode[];
}

/**
 * Commit a write planned from the graph as this session read it: `plan`
 * reads the session's stored nodes once it has caught up, and what it plans
 * lands only on that same state (the store's conditional commit, `expected`).
 * A plan that replaces a whole node from what it read (a list's children,
 * say) would otherwise merge over a write another process made in between
 * and lose it. When the store moved, the plan is made again over what it now
 * holds under the session retry policy (DESIGN.md → Storage). A plan may
 * refuse (a node it needs is gone, say), and the refusal is the caller's
 * failure. Answers what was committed, or null when `plan` had nothing to
 * write.
 *
 * A call that says what it saw (`ActionRequest.seen`, DESIGN.md → What a call
 * saw) is refused here when what the write planned takes the place of is
 * something else now. That is judged on the state the write lands
 * on, and is the plan's refusal: planned again, it would be refused again.
 *
 * What a plan reads is the session's own state, not a copy of it. When
 * another call of this session commits while a plan waits (on a file it
 * reads, say), the plan has read two states, so whatever it answered, a
 * refusal included, is dropped as a conflict and it is made again.
 */
export const persistPlannedEffect = Effect.fn("kb.persistPlanned")(function* <
  W extends PlannedWrite,
  E = DomainError,
  R = never,
>(
  ctx: KbContext<NodeIndex>,
  plan: (stored: StoredGraph) => Effect.Effect<W | null, E, R>,
  options: PersistOptions = {},
): Effect.fn.Return<W | null, DomainError | E, KbStore | R> {
  const expectedGrant = expectedBypassOf(options);
  return yield* retryCommit(
    Effect.gen(function* () {
      yield* reloadEffect(ctx);
      const expected = seen.get(ctx);
      const { stored } = ctx.index;
      const { version } = stored;
      const planned = yield* Effect.exit(plan(stored));
      if (ctx.index.stored !== stored || stored.version !== version)
        return Result.fail(
          domainError("conflict", "the graph changed while this write was planned from it"),
        );
      const write = yield* planned;
      if (write === null || (write.upserts.length === 0 && write.deletes.length === 0))
        return Result.succeed(write);
      const tx: StoreTx = { upserts: [...write.upserts], deletes: [...write.deletes] };
      const saw = (yield* CurrentCall)?.invocation.seen;
      const other = saw === undefined ? null : seenError(saw, tx, stored);
      if (other !== null) {
        const { message, ...where } = other;
        return yield* domainError("conflict", message, where);
      }
      const putsBack = write.putBack ?? options.putsBack;
      const nextOptions: PersistOptions = {
        ...options,
        expected,
        ...(putsBack === undefined ? {} : { putsBack }),
        ...(write.says === undefined ? {} : { says: write.says }),
        ...(write.markedChanged === undefined ? {} : { markedChanged: write.markedChanged }),
      };
      return yield* Effect.result(
        Effect.as(
          persistAttempt(
            ctx,
            tx,
            expectedGrant === null ? nextOptions : forHostBypass(expectedGrant, nextOptions),
          ),
          write,
        ),
      );
    }),
  );
});
