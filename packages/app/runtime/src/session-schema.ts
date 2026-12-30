/** The runtime owns reconciling a session with its families' folded schema. */
import { Effect, Semaphore } from "effect";
import {
  canonicalJson,
  currentIso,
  extensionNodeId,
  present,
  type DomainError,
  type LockDeclaration,
  type NodeId,
} from "@kb/model";
import { foldSeed, type FoldedSeed } from "@kb/seed";
import { KbStore, type KbContext, type ExtensionDeclaration } from "@kb/contracts";
import type { FileSystem } from "effect/FileSystem";
import { BUNDLED_DECLARATIONS, derivedOf } from "@kb/bundled";
import { reconcileSeedEffect, reloadEffect } from "@kb/operations";
import { rootFamilies, type RootFamilies } from "./families.ts";

const BUNDLED_NAMES: ReadonlySet<string> = new Set(
  BUNDLED_DECLARATIONS.map((declaration) => declaration.name),
);

/** Each installed extension's declared locks, read from its manifest without loading its code. */
function manifestLockRecords(
  families: RootFamilies,
): readonly { readonly extensionId: NodeId; readonly declaration: LockDeclaration }[] {
  const records = new Map<NodeId, LockDeclaration>();
  for (const declaration of families.declarations) {
    const locks = declaration.manifest?.locks;
    if (locks !== undefined) records.set(extensionNodeId(declaration.name), locks);
  }
  for (const row of families.inventory) {
    if (row.shadowed !== undefined || BUNDLED_NAMES.has(row.name)) continue;
    const locks = row.manifest?.locks;
    if (locks !== undefined) records.set(extensionNodeId(row.name), locks);
  }
  return [...records.entries()].map(([extensionId, declaration]) => ({
    extensionId,
    declaration,
  }));
}

/** Serialize schema transitions for a session; a waiting refresh resolves the latest families. */
const states = new WeakMap<
  KbContext,
  {
    gate: Semaphore.Semaphore;
    current?: {
      readonly declarations: readonly ExtensionDeclaration[];
      readonly fold: FoldedSeed;
      readonly locks: string;
    };
  }
>();
export const reconcileSessionSchema = Effect.fn("kb.reconcileSessionSchema")(function* (
  ctx: KbContext,
): Effect.fn.Return<RootFamilies, DomainError, FileSystem> {
  let state = states.get(ctx);
  if (state === undefined) {
    state = { gate: Semaphore.makeUnsafe(1) };
    states.set(ctx, state);
  }
  const held = state;
  return yield* held.gate.withPermits(1)(
    Effect.gen(function* () {
      const families = yield* rootFamilies(ctx.root);
      const { declarations } = families;
      // An untrusted or broken extension can change its locks without changing
      // its seed (the same name-only placeholder in seededFrom).
      const manifests = manifestLockRecords(families);
      const locks = canonicalJson(manifests);
      if (held.current?.declarations === declarations && held.current.locks === locks)
        return families;
      yield* reloadEffect(ctx).pipe(Effect.provideService(KbStore, ctx.store));
      const fold = foldSeed(declarations, yield* currentIso);
      yield* reconcileSeedEffect(ctx, fold, manifests);
      ctx.index.setDerived(derivedOf(declarations, fold));
      held.current = { declarations, fold, locks };
      return families;
    }),
  );
});

/** The one fold held after reconciling the session's schema. */
export function sessionSeed(ctx: KbContext): FoldedSeed {
  return present(states.get(ctx)?.current?.fold, "the reconciled seed of the open session");
}
