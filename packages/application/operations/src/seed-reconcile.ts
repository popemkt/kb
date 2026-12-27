/**
 * Deterministic session-open seed reconciliation (`seed.reconcile`): applies
 * system seed additions/retirements and value-shape migrations under a private
 * host-only bypass grant. Accepts only a `FoldedSeed` (never an arbitrary write plan).
 *
 * Kept in its own module so browser builds that import `session.ts` never pull
 * in `ensureSystemSeed`, `migrateFieldTypeValues`, or `migrateDateValues`.
 */
import type { NodeIndex } from "@kb/query";
import { ensureSystemSeed, type FoldedSeed } from "@kb/seed";
import { Effect } from "effect";
import {
  diffTx,
  migrateDateValues,
  migrateFieldTypeValues,
  type DomainError,
  type KbNode,
  type StoreTx,
} from "@kb/model";
import { CurrentCall, KbStore, TxOrigin, type KbContext } from "@kb/contracts";
import { forHostBypass, withSeedReconcileGrant } from "./acting-family.ts";
import { persistPlannedEffect } from "./session.ts";

function seedReconcileTx(nodes: readonly KbNode[], seed: FoldedSeed): StoreTx | null {
  const { nodes: seeded, seeded: didSeed, deletes } = ensureSystemSeed([...nodes], seed);
  const typed = migrateFieldTypeValues(seeded);
  const dated = migrateDateValues(typed.nodes);
  if (!didSeed && deletes.length === 0 && !typed.changed && !dated.changed) return null;
  return diffTx([...nodes], dated.nodes);
}

export const reconcileSeedEffect = Effect.fn("kb.reconcileSeed")(function* (
  ctx: KbContext<NodeIndex>,
  seed: FoldedSeed,
): Effect.fn.Return<StoreTx | null, DomainError> {
  if (seedReconcileTx(ctx.nodes, seed) === null) return null;
  return yield* withSeedReconcileGrant(
    persistPlannedEffect(
      ctx,
      (stored) => Effect.succeed(seedReconcileTx([...stored.values()], seed)),
      forHostBypass("seed.reconcile", { systemWrites: "system" }),
    ).pipe(
      Effect.provideService(KbStore, ctx.store),
      Effect.provideService(CurrentCall, null),
      Effect.provideService(TxOrigin, undefined),
    ),
  );
});
