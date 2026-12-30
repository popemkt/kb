/** The runtime owns reconciling a session with its families' folded schema. */
import { Effect, Logger, Semaphore } from "effect";
import { canonicalJson, currentIso, present, type DomainError } from "@kb/model";
import { foldSeed, type FoldedSeed } from "@kb/seed";
import {
  KbStore,
  type KbContext,
  type GraphRules,
  type ExtensionDeclaration,
  type ExtensionManifest,
} from "@kb/contracts";
import type { FileSystem } from "effect/FileSystem";
import { BUNDLED_DECLARATIONS, BUNDLED_RULES, derivedOf } from "@kb/bundled";
import { graphRulesOf, reconcileSeedEffect, reloadEffect } from "@kb/operations";
import { rootFamilies, type RootFamilies } from "./families.ts";

const BUNDLED_NAMES: ReadonlySet<string> = new Set(
  BUNDLED_DECLARATIONS.map((declaration) => declaration.name),
);

/** Read manifests even for extensions whose code cannot be loaded. */
function manifestsOf(families: RootFamilies) {
  const manifests = new Map<string, ExtensionManifest>();
  for (const { name, manifest } of families.declarations)
    if (manifest) manifests.set(name, manifest);
  for (const { name, manifest, shadowed } of families.inventory)
    if (manifest && shadowed === undefined && !BUNDLED_NAMES.has(name))
      manifests.set(name, manifest);
  return manifests;
}

/** Serialize schema transitions for a session; a waiting refresh resolves the latest families. */
const states = new WeakMap<
  KbContext,
  {
    gate: Semaphore.Semaphore;
    current?: {
      readonly declarations: readonly ExtensionDeclaration[];
      readonly fold: FoldedSeed;
      readonly rules: GraphRules;
      readonly manifestKey: string;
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
      // An untrusted or broken extension can change its manifest without changing
      // its seed (the same name-only placeholder in seededFrom).
      const manifests = manifestsOf(families);
      const manifestKey = canonicalJson([...manifests]);
      if (held.current?.declarations === declarations && held.current.manifestKey === manifestKey)
        return families;
      yield* reloadEffect(ctx).pipe(Effect.provideService(KbStore, ctx.store));
      const fold = foldSeed(declarations, yield* currentIso);
      // Keep open warnings out of JSON and protocol responses on stdout.
      yield* reconcileSeedEffect(ctx, fold, manifests).pipe(
        Effect.provideService(Logger.LogToStderr, true),
      );
      ctx.index.setDerived(derivedOf(declarations, fold));
      const extensions = families.families.flatMap(({ source, declaration }) =>
        source !== "bundled" && declaration.graph?.check ? [declaration] : [],
      );
      const rules = extensions.length
        ? graphRulesOf([...BUNDLED_DECLARATIONS, ...extensions])
        : BUNDLED_RULES;
      held.current = { declarations, fold, manifestKey, rules };
      return families;
    }),
  );
});

/** Bare store sessions have the build's checks. A host also knows the extensions it trusted. */
export function sessionRules(ctx: KbContext) {
  return states.get(ctx)?.current?.rules ?? BUNDLED_RULES;
}

/** The one fold held after reconciling the session's schema. */
export function sessionSeed(ctx: KbContext): FoldedSeed {
  return present(states.get(ctx)?.current?.fold, "the reconciled seed of the open session");
}
