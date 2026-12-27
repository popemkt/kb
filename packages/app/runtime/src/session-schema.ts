/** The runtime owns reconciling a session with its families' folded schema. */
import { Effect, Semaphore } from "effect";
import { currentIso, present, type DomainError } from "@kb/model";
import { foldSeed, type FoldedSeed } from "@kb/seed";
import { KbStore, type KbContext, type ExtensionDeclaration } from "@kb/contracts";
import type { FileSystem } from "effect/FileSystem";
import { derivedOf } from "@kb/bundled";
import { reconcileSeedEffect, reloadEffect } from "@kb/operations";
import { rootFamilies, type RootFamilies } from "./families.ts";

const applySessionSeed = Effect.fn("kb.applySessionSeed")(function* (
  ctx: KbContext,
  seed: FoldedSeed,
): Effect.fn.Return<void, DomainError> {
  yield* reconcileSeedEffect(ctx, seed);
});

/** Serialize schema transitions for a session; a waiting refresh resolves the latest families. */
const states = new WeakMap<
  KbContext,
  {
    gate: Semaphore.Semaphore;
    current?: { readonly declarations: readonly ExtensionDeclaration[]; readonly fold: FoldedSeed };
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
      if (held.current?.declarations === declarations) return families;
      yield* reloadEffect(ctx).pipe(Effect.provideService(KbStore, ctx.store));
      const fold = foldSeed(declarations, yield* currentIso);
      yield* applySessionSeed(ctx, fold);
      ctx.index.setDerived(derivedOf(declarations, fold));
      held.current = { declarations, fold };
      return families;
    }),
  );
});

/** The one fold held after reconciling the session's schema. */
export function sessionSeed(ctx: KbContext): FoldedSeed {
  return present(states.get(ctx)?.current?.fold, "the reconciled seed of the open session");
}
