/**
 * Opening a root: the one way every surface gets a session over a root's
 * store. Its own module so that what needs a session over another root (the
 * runtime's `KbRoots` adapter) and the runtime layer over this one both build
 * on it without importing each other.
 */
import { Effect, Exit, Logger } from "effect";
import { join } from "node:path";
import { FileSystem } from "effect/FileSystem";
import { isViewNode, SYSTEM_IDS, type DomainError, type KbNode } from "@kb/model";
import { derivedWith, type TextCandidates } from "@kb/query";
import type { KbContext } from "@kb/contracts";
import { savedQueriesLayer } from "@kb/workspace-fs";
import { sessionOver } from "./own-write.ts";
import { holdSavedQueries } from "./saved-queries.ts";
import { reconcileSessionSchema } from "./session-schema.ts";
import { selectStore } from "./store-selection.ts";

// These ids can survive in keys, refs or child lists even after the definition is gone.
const oldViewIds = new Set([
  "sys.tag.graph-perspective",
  "sys.graph.renderer.force2d",
  "sys.graph.renderer.tree",
  "sys.graph.renderer.cluster",
  "sys.graph.renderer.force3d",
  "sys.graph.renderer.treemap",
  "sys.f.view.mode",
  "sys.f.view.placement",
  "sys.view-placement.inline",
  "sys.view-placement.beside",
  "sys.view-placement.float",
]);

// These settings still belong on view nodes. Older stores put them directly on lists.
const listSettings = new Set<string>([
  SYSTEM_IDS.viewSortField,
  SYSTEM_IDS.viewSortDirField,
  SYSTEM_IDS.viewDisplayField,
  SYSTEM_IDS.viewColwidthField,
  SYSTEM_IDS.viewPagesizeField,
  SYSTEM_IDS.viewGroupField,
  SYSTEM_IDS.viewFilterField,
]);

function hasOldView(node: KbNode): boolean {
  if (oldViewIds.has(node.id) || node.children.some((id) => oldViewIds.has(id))) return true;
  for (const [field, values] of Object.entries(node.props)) {
    if (oldViewIds.has(field) || (listSettings.has(field) && !isViewNode(node))) return true;
    if (values.some((value) => value.t === "ref" && oldViewIds.has(value.v))) return true;
  }
  return false;
}

const reportOldViews = Effect.fn("kb.open.oldViews")(function* (root: string, nodes: KbNode[]) {
  if (!nodes.some(hasOldView)) {
    const fs = yield* FileSystem;
    const files = yield* fs
      .readDirectory(join(root, ".kb", "views"))
      .pipe(Effect.orElseSucceed(() => []));
    if (!files.some((name) => name.endsWith(".json"))) return;
  }
  yield* Effect.logWarning(
    `kb: To convert the old views in ${root}, run views.migrate with kb 0.3.1-nightly.20261231035820.`,
  ).pipe(Effect.provideService(Logger.LogToStderr, true));
});

/**
 * Open a session over the root's store, its graph holding the saved query
 * files beside the store's nodes. A session that outlives a call reads them
 * again itself (`holdSavedQueries`).
 *
 * Opening is a read. It writes only when a real migration runs — the
 * system seed adds or retires nodes, a field-type value or a legacy date
 * value is rewritten — and then it
 * commits exactly the nodes that migration changed, never the whole set,
 * as kb's own write (`persistOwnWrite`): the seed is the store's, not the
 * caller's. Ranks
 * are not a migration: a node without one is ordered by `compareRootOrder`
 * in memory and ranked by the store on the next commit that writes its
 * sibling group (DESIGN.md → Sibling ranks), so reopening a store leaves its
 * bytes, its fingerprint and its tail alone.
 * Old views and `.kb/views` files get a warning only.
 */
export const openKbEffect = Effect.fn("kb.open")(function* (
  root: string,
  textCandidates?: TextCandidates,
): Effect.fn.Return<KbContext, DomainError, FileSystem> {
  return yield* Effect.acquireUseRelease(
    selectStore(root),
    (store) =>
      Effect.gen(function* () {
        // Before the load: see `noteStoreSynced`.
        const fingerprint = yield* store.fingerprint;
        const loaded = yield* store.loadEffect;
        const ctx = yield* sessionOver(
          root,
          store,
          { nodes: loaded, fingerprint },
          derivedWith({}),
          textCandidates,
        );
        yield* reconcileSessionSchema(ctx);
        yield* holdSavedQueries(ctx).pipe(Effect.provide(savedQueriesLayer(root)));
        yield* reportOldViews(root, ctx.nodes);
        return ctx;
      }),
    (store, exit) => (Exit.isFailure(exit) ? store.closeEffect : Effect.void),
  );
});

/** Open a session whose store is released with the caller's scope. */
export const openKbScoped = Effect.fn("kb.openScoped")(function* (
  root: string,
  textCandidates?: TextCandidates,
) {
  return yield* Effect.acquireRelease(
    openKbEffect(root, textCandidates),
    (ctx) => ctx.store.closeEffect,
  );
});
