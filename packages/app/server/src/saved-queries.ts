import { Effect } from "effect";
import type { FileSystem } from "effect/FileSystem";
import { SavedQueries, VIRTUAL_ORIGIN, type KbContext, type SavedQuery } from "@kb/contracts";
import { savedQueriesLayer } from "@kb/workspace-fs";
import { bunFileSystemLayer } from "@kb/runtime";
import { diffTx, type KbNode } from "@kb/model";

/**
 * `GET /api/queries` and the virtual query nodes both want the same thing —
 * every saved query, by name — and the {@link SavedQueries} port already
 * answers it. This binds the port to `root` and keeps the surface's promise
 * that a platform failure is a defect (HTTP `catchCause` maps it to 500),
 * which is why the port's DomainError channel dies here rather than widening
 * the callers' error type.
 */
export function listSavedQueriesEffect(
  root: string,
): Effect.Effect<readonly SavedQuery[], never, FileSystem> {
  return Effect.gen(function* () {
    const queries = yield* SavedQueries;
    return yield* queries.list;
  }).pipe(Effect.orDie, Effect.provide(savedQueriesLayer(root)));
}

export function listSavedQueries(root: string): Promise<readonly SavedQuery[]> {
  return Effect.runPromise(listSavedQueriesEffect(root).pipe(Effect.provide(bunFileSystemLayer)));
}

/**
 * The saved-query virtual set, as a logged transaction.
 *
 * The set is index-only: those nodes answer queries, reach clients in the
 * snapshot, and never reach the store. That used to mean they never reached
 * the *log* either — the hub was handed them once at construction and forgot
 * them — so a client catching up with `since` ended holding a graph a fresh
 * snapshot disagreed with, and a saved query added, renamed or removed while
 * it was behind stayed wrong until something happened to make it refetch
 * (GAP `01M1QZNBFSTCM9V7DZT1XWEY2N`).
 *
 * So this owns the set and the log records its changes like any other
 * transaction, carrying {@link VIRTUAL_ORIGIN}. One path to a client, whatever
 * a node's provenance.
 *
 * It starts from what the index holds. That is what the snapshot carries, so
 * logging it would spend a rev telling every client something its snapshot
 * already said.
 */
export class SavedQuerySet {
  private readonly ctx: KbContext;
  private current: readonly KbNode[];

  constructor(ctx: KbContext) {
    this.ctx = ctx;
    this.current = [...ctx.index.allNodes()].filter(({ id }) => ctx.index.isVirtual(id));
  }

  /**
   * Adopt `nodes` and record what the index's virtual set did, which is not
   * the file diff: a stored node keeps its id against a file's
   * (`NodeIndex.withVirtual`), so a file change under a stored id moves
   * nothing a client holds, and a file node whose stored node has since gone
   * comes back. The frame names only ids the index holds, or held, as
   * virtual, so a client applies it as it stands. A no-op when the files
   * did not move (every directory tick calls this). The index applies the
   * set's delta as a transaction, so a live answer that read none of what
   * moved still holds.
   */
  sync = Effect.fn("kb.syncSavedQuerySet")(function* (
    this: SavedQuerySet,
    nodes: readonly KbNode[],
    at: string,
  ) {
    const files = diffTx(this.current, nodes);
    if (files.upserts.length === 0 && files.deletes.length === 0) return;
    const shown = () => this.current.filter((node) => this.ctx.index.isVirtual(node.id));
    const before = shown();
    const previous = this.current;
    this.current = [...nodes];
    this.ctx.index.withVirtual(this.current);
    const ops = diffTx(before, shown());
    if (ops.upserts.length === 0 && ops.deletes.length === 0) return;
    yield* this.ctx.log.append(ops, at, VIRTUAL_ORIGIN).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          this.current = previous;
          this.ctx.index.withVirtual(previous);
        }),
      ),
    );
  });
}
