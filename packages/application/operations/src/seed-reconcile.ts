/** Reconcile the store against the folded seed and the build's graph rules in one host write. */
import type { NodeIndex } from "@kb/query";
import { ensureSystemSeed, type FoldedSeed } from "@kb/seed";
import { Effect } from "effect";
import {
  currentIso,
  diffTx,
  isDomainError,
  migrateDateValues,
  migrateFieldTypeValues,
  type DomainError,
  type KbNode,
  type StoreTx,
} from "@kb/model";
import {
  CurrentCall,
  KbStore,
  TxOrigin,
  type KbContext,
  type ExtensionManifest,
  type GraphRules,
} from "@kb/contracts";
import { forHostBypass, withSeedReconcileGrant } from "./acting-family.ts";
import { storeRefusal } from "./write-refusal.ts";
import { persistPlannedEffect } from "./session.ts";

interface SeedPlan {
  readonly tx: StoreTx | null;
  readonly warnings: readonly string[];
}

const seedReconcilePlan = Effect.fnUntraced(function* (
  nodes: readonly KbNode[],
  seed: FoldedSeed,
  manifests: ReadonlyMap<string, ExtensionManifest>,
  at: string,
  rules: GraphRules,
): Effect.fn.Return<SeedPlan, DomainError> {
  let current = [...nodes];
  const warnings: string[] = [];
  for (const step of rules.onOpen) {
    const result = step.beforeSeed(current, at);
    if (isDomainError(result)) return yield* result;
    current = result.nodes;
    warnings.push(...result.warnings);
  }
  current = ensureSystemSeed(current, seed).nodes;
  for (const step of rules.onOpen) {
    const result = step.afterSeed(current, manifests, seed.owners);
    current = result.nodes;
    warnings.push(...result.warnings);
  }
  const typed = migrateFieldTypeValues(current);
  const dated = migrateDateValues(typed.nodes);
  const tx = diffTx([...nodes], dated.nodes);
  return {
    tx: tx.upserts.length === 0 && tx.deletes.length === 0 ? null : tx,
    warnings,
  };
});

export const reconcileSeedEffect = Effect.fn("kb.reconcileSeed")(function* (
  ctx: KbContext<NodeIndex>,
  seed: FoldedSeed,
  manifests: ReadonlyMap<string, ExtensionManifest> = new Map(),
): Effect.fn.Return<StoreTx | null, DomainError> {
  const missing = storeRefusal(ctx.rules, ctx.index.stored);
  if (missing) {
    yield* Effect.logWarning(missing.message);
    return null;
  }
  const at = yield* currentIso;
  const initial = yield* seedReconcilePlan(ctx.nodes, seed, manifests, at, ctx.rules);
  for (const warning of initial.warnings) yield* Effect.logWarning(`kb: ${warning}`);
  if (initial.tx === null) return null;
  return yield* withSeedReconcileGrant(
    persistPlannedEffect(
      ctx,
      (stored) =>
        seedReconcilePlan([...stored.values()], seed, manifests, at, ctx.rules).pipe(
          Effect.map((plan) => plan.tx),
        ),
      forHostBypass("seed.reconcile", { systemWrites: "system" }),
    ).pipe(
      Effect.provideService(KbStore, ctx.store),
      Effect.provideService(CurrentCall, null),
      Effect.provideService(TxOrigin, undefined),
    ),
  );
});
