/**
 * Which store a root has, and how to move between them.
 *
 * The composition root is the one place entitled to know that more than one
 * `EffectStore` adapter exists — every layer above it holds the port. So the
 * table of backends lives here, and everything that has to name a concrete
 * adapter (selection, `kb init --store`, migration) reads that one table
 * rather than branching on a backend name at its own call site.
 */
import { Effect, type Scope } from "effect";
import { FileSystem } from "effect/FileSystem";
import {
  canonicalJsonl,
  domainError,
  ensureDomainError,
  StoreState,
  type DomainError,
  type KbNode,
} from "@kb/model";
import type { EffectStore, RootStore, StoreFingerprint } from "@kb/contracts";
import { JsonlStore, jsonlStorePath } from "@kb/store-jsonl";
import { loadSqliteStore, sqliteStorePath } from "@kb/store-sqlite";
import { createOwnStore, sessionOver } from "./own-write.ts";

/** The backends a root can be stored in. Also the `--store` / `--to` values. */
export const STORE_BACKENDS = ["jsonl", "sqlite"] as const;
export type StoreBackend = (typeof STORE_BACKENDS)[number];

interface StoreBackendOps {
  /**
   * The backend's adapter over `root`, loaded when a root first selects it.
   * `here` when the store was found there, so one that goes before the
   * adapter is ready is gone and not made anew.
   */
  readonly open: (root: string, here?: boolean) => Effect.Effect<RootStore>;
  /** The path whose existence means "this root is stored in this backend". */
  readonly path: (root: string) => string;
}

const BACKENDS: Record<StoreBackend, StoreBackendOps> = {
  jsonl: {
    open: (root, here) => Effect.sync(() => new JsonlStore(root, here)),
    path: jsonlStorePath,
  },
  sqlite: {
    open: (root, here) =>
      Effect.promise(loadSqliteStore).pipe(
        Effect.map(({ SqliteStore }) => new SqliteStore(root, here)),
      ),
    path: sqliteStorePath,
  },
};

/** The store at one end of a copy; `here` when it was found there. */
const acquireStore = Effect.fn("kb.acquireStore")(function* (
  { root, backend }: StoreAt,
  here?: boolean,
) {
  return yield* Effect.acquireRelease(
    BACKENDS[backend].open(root, here),
    (store) => store.closeEffect,
  );
});

const presentBackends = Effect.fn("kb.presentBackends")(function* (
  root: string,
): Effect.fn.Return<readonly StoreBackend[], DomainError, FileSystem> {
  const fs = yield* FileSystem;
  const found: StoreBackend[] = [];
  for (const name of STORE_BACKENDS) {
    const exists = yield* fs
      .exists(BACKENDS[name].path(root))
      .pipe(Effect.mapError(ensureDomainError));
    if (exists) found.push(name);
  }
  return found;
});

function twoStoresError(root: string, found: readonly StoreBackend[]): DomainError {
  const paths = found.map((name) => BACKENDS[name].path(root));
  return domainError(
    "conflict",
    `two stores under ${root}: ${paths.join(" and ")}. Keep one — ` +
      `nothing can say which is authoritative, and a precedence rule would ` +
      `silently strand the other's writes.`,
    { root, paths },
  );
}

/**
 * Which store `root` holds, read by presence alone: its backend, null when
 * it holds none, and a refusal when it holds two. Nothing is opened.
 */
export const storeBackendAt = Effect.fn("kb.storeBackendAt")(function* (
  root: string,
): Effect.fn.Return<StoreBackend | null, DomainError, FileSystem> {
  const found = yield* presentBackends(root);
  if (found.length > 1) return yield* twoStoresError(root, found);
  return found[0] ?? null;
});

/**
 * The store this root has: sqlite when `.kb/kb.sqlite` is there, JSONL
 * otherwise, and a refusal when both are. Presence rather than configuration —
 * the answer is one bit, and a config key that disagreed with the tree would
 * be a second source of truth for which store is real.
 */
export const selectStore = Effect.fn("kb.selectStore")(function* (
  root: string,
): Effect.fn.Return<EffectStore, DomainError, FileSystem> {
  const name = yield* storeBackendAt(root);
  return yield* BACKENDS[name ?? "jsonl"].open(root, name !== null);
});

/** A raw snapshot releases the selected adapter and never composes or seeds families. */
export const storeSnapshot = Effect.fn("kb.storeSnapshot")(function* (root: string) {
  const name = yield* storeBackendAt(root);
  if (name === null) return [];
  const store = yield* acquireStore({ root, backend: name }, true);
  return yield* store.loadEffect;
}, Effect.scoped);

/**
 * Make an empty store of `name` under a root that has none — what
 * `kb init --store` does before the session opens and seeds. A root that
 * already has a store keeps it; asking for a different one is the refusal
 * {@link migrateStore} exists for.
 */
export const createStore = Effect.fn("kb.createStore")(function* (
  root: string,
  name: StoreBackend,
): Effect.fn.Return<void, DomainError, FileSystem | Scope.Scope> {
  const found = yield* presentBackends(root);
  if (found.length > 1) return yield* twoStoresError(root, found);
  const [existing] = found;
  if (existing === name) return undefined;
  if (existing !== undefined) {
    return yield* domainError(
      "conflict",
      `${root} is already a ${existing} store; use \`kb store migrate --to ${name}\``,
      { root, existing, requested: name },
    );
  }
  const store = yield* acquireStore({ root, backend: name });
  yield* createOwnStore(
    yield* sessionOver(root, store, { nodes: [], fingerprint: yield* store.fingerprint }, []),
  );
  return undefined;
}, Effect.scoped);

export interface StoreMigration {
  from: StoreBackend;
  to: StoreBackend;
  nodes: number;
  path: string;
}

/** One end of a {@link copyStore}: a root, and the backend its store is (or will be) in. */
export interface StoreAt {
  readonly root: string;
  readonly backend: StoreBackend;
}

/** What a {@link copyStore} carried: the source's state it copied, and where it landed. */
export interface StoreCopy {
  /** The source's fingerprint, unchanged from before the read to after the copy landed. */
  readonly fingerprint: StoreFingerprint | null;
  /** Every node, as the target gives it back. */
  readonly nodes: readonly KbNode[];
  /** The target store's path. */
  readonly path: string;
}

/** The refusal of a copy whose source, the store at `path`, was written to while it was made. */
function movedSourceError(path: string): DomainError {
  return domainError(
    "conflict",
    `${path} changed while it was copied; it is left as it was and nothing was copied, so try again`,
    { path },
  );
}

/** What `copy` holds, once it is `held` and `source` is still in the state it was read in. */
const verifiedCopy = Effect.fn("kb.verifiedCopy")(function* (
  copy: RootStore,
  held: readonly KbNode[],
  source: { readonly store: RootStore; readonly read: StoreFingerprint | null },
): Effect.fn.Return<readonly KbNode[], DomainError> {
  const nodes = yield* copy.loadEffect;
  if (canonicalJsonl(nodes) !== canonicalJsonl(held)) {
    return yield* domainError(
      "internal",
      `the copy of ${source.store.path} does not read back as what it holds; nothing was copied`,
      { path: source.store.path, copy: copy.path },
    );
  }
  if ((yield* source.store.fingerprint) !== source.read) {
    return yield* movedSourceError(source.store.path);
  }
  return nodes;
});

/**
 * Copy the store at `from` into an empty store at `to`, as it stands: what a
 * store holds may be what no write of today could make (a value naming a
 * node that is gone, a list a hand edit left odd), and a copy is not a write
 * of it, so nothing is checked or changed on the way
 * (`RootStore.fillEffect`). The transaction tail goes with the nodes, revs
 * and all: a copy changes nothing a client can see, so it must not force
 * every client into a snapshot. The source is only read.
 *
 * The copy is read back, and is kept only when it holds what the source
 * held, and while the source is still in the state that was read: a source
 * written to meanwhile leaves no target behind, so a caller never holds a
 * copy of a state the source was never in.
 */
export const copyStore = Effect.fn("kb.copyStore")(function* (
  from: StoreAt,
  to: StoreAt,
): Effect.fn.Return<StoreCopy, DomainError, Scope.Scope> {
  const source = yield* acquireStore(from, true);
  const target = yield* acquireStore(to);
  const before = yield* source.fingerprint;
  const held = [...StoreState.of(yield* source.loadEffect).values()];
  yield* target
    .fillEffect({
      nodes: held,
      txs: source.txTail.entries(),
      txsCurrent: source.txTail.isCurrent(),
    })
    .pipe(
      // A `conflict` is another writer's store at the target, which stays.
      Effect.tapError((err) =>
        err.code === "conflict" ? Effect.void : Effect.ignore(target.removeEffect()),
      ),
    );
  const nodes = yield* verifiedCopy(target, held, { store: source, read: before }).pipe(
    Effect.tapError(() => Effect.ignore(target.removeEffect())),
  );
  return { fingerprint: before, nodes, path: target.path };
}, Effect.scoped);

/**
 * Move a root from the store it has to the one it asked for: copy it into
 * the other backend ({@link copyStore}), then remove the source.
 *
 * The removal is the point. Selection is by presence, so leaving the old files
 * behind would leave the root in exactly the state the selector refuses to
 * read — the migration is not finished until only one store is there. It is
 * the source's own act (`RootStore.removeEffect`), under its write lock and
 * only while it holds what was copied: a write that landed since keeps the
 * source and takes the copy back, and one still waiting for the lock finds
 * the store gone, so no write goes to neither store. The copy is taken back
 * only while the source is there: a removal that failed half way may have
 * left the copy as the only store.
 */
export const migrateStore = Effect.fn("kb.migrateStore")(function* (
  root: string,
  to: StoreBackend,
): Effect.fn.Return<StoreMigration, DomainError, FileSystem | Scope.Scope> {
  const found = yield* presentBackends(root);
  if (found.length > 1) return yield* twoStoresError(root, found);

  const [from] = found;
  if (from === undefined) {
    return yield* domainError("not_found", `no kb store under ${root}`, { root });
  }
  if (from === to) {
    return yield* domainError("conflict", `${root} is already a ${to} store`, { root, to });
  }
  const copied = yield* copyStore({ root, backend: from }, { root, backend: to });
  const source = yield* acquireStore({ root, backend: from }, true);
  yield* source.removeEffect(copied.fingerprint ?? undefined).pipe(
    Effect.catch((err) =>
      Effect.gen(function* () {
        if ((yield* presentBackends(root)).includes(from)) {
          const copy = yield* acquireStore({ root, backend: to }, true);
          yield* copy.removeEffect();
        }
        return yield* err.code === "conflict" ? movedSourceError(source.path) : err;
      }),
    ),
  );
  return { from, to, nodes: copied.nodes.length, path: copied.path };
}, Effect.scoped);
