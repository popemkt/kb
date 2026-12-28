/**
 * Deterministic session-open seed reconciliation (`seed.reconcile`): converts
 * #311 lock records, applies system seed additions/retirements, writes each
 * installed extension's manifest lock declaration to its node, and applies
 * value-shape migrations — all in one commit under a private host-only bypass
 * grant. Accepts only a `FoldedSeed` and the host's manifest declarations
 * (never an arbitrary write plan).
 *
 * Kept in its own module so browser builds that import `session.ts` never pull
 * in `ensureSystemSeed`, `convertLegacyLocks`, `migrateFieldTypeValues`, or
 * `migrateDateValues`.
 */
import type { NodeIndex } from "@kb/query";
import { ensureSystemSeed, type FoldedSeed } from "@kb/seed";
import { Effect } from "effect";
import {
  SYSTEM_IDS,
  convertLegacyLocks,
  currentIso,
  diffTx,
  encodeLockDeclaration,
  extensionNameOf,
  lockDeclarationIssue,
  migrateDateValues,
  migrateFieldTypeValues,
  type DomainError,
  type KbNode,
  type LockDeclaration,
  type StoreTx,
} from "@kb/model";
import { CurrentCall, KbStore, TxOrigin, type KbContext } from "@kb/contracts";
import { forHostBypass, withSeedReconcileGrant } from "./acting-family.ts";
import { persistPlannedEffect } from "./session.ts";

/** One installed extension's declared lock record, from its manifest. */
export interface ExtensionLockRecord {
  readonly extensionId: string;
  readonly declaration: LockDeclaration;
}

function declarationIsEmpty(declaration: LockDeclaration): boolean {
  return (
    Object.keys(declaration.tags ?? {}).length === 0 &&
    Object.keys(declaration.fields ?? {}).length === 0
  );
}

function withDeclaredLocks(node: KbNode, declaration: LockDeclaration): KbNode | null {
  const field = SYSTEM_IDS.extensionLocksField;
  if (declarationIsEmpty(declaration)) {
    if (!(field in node.props)) return null;
    const props = { ...node.props };
    delete props[field];
    return { ...node, props };
  }
  const text = encodeLockDeclaration(declaration);
  const held = node.props[field]?.find((value) => value.t === "str");
  if (held?.t === "str" && held.v === text) return null;
  return { ...node, props: { ...node.props, [field]: [{ t: "str", v: text }] } };
}

interface SeedPlan {
  readonly tx: StoreTx | null;
  readonly warnings: readonly string[];
}

function seedReconcilePlan(
  nodes: readonly KbNode[],
  seed: FoldedSeed,
  manifests: readonly ExtensionLockRecord[],
  at: string,
): SeedPlan {
  const converted = convertLegacyLocks(nodes, at);
  const { nodes: seeded, seeded: didSeed } = ensureSystemSeed([...converted.nodes], seed);
  const byId = new Map(seeded.map((node) => [node.id, node] as const));
  const warnings = [...converted.warnings];
  const names = seeded.flatMap(({ id }) => extensionNameOf(id) ?? []);
  let declarationsChanged = false;
  for (const record of manifests) {
    const node = byId.get(record.extensionId);
    if (node === undefined) continue;
    const family = extensionNameOf(node.id);
    if (family === undefined) continue;
    const issue = lockDeclarationIssue(family, record.declaration, names);
    if (issue !== null) {
      warnings.push(issue);
      continue;
    }
    const updated = withDeclaredLocks(node, record.declaration);
    if (updated === null) continue;
    byId.set(updated.id, updated);
    declarationsChanged = true;
  }
  const withDeclarations = [...byId.values()];
  const typed = migrateFieldTypeValues(withDeclarations);
  const dated = migrateDateValues(typed.nodes);
  const tx = diffTx([...nodes], dated.nodes);
  if (
    tx.upserts.length === 0 &&
    tx.deletes.length === 0 &&
    !didSeed &&
    !typed.changed &&
    !dated.changed &&
    !declarationsChanged
  ) {
    return { tx: null, warnings };
  }
  return {
    tx: tx.upserts.length === 0 && tx.deletes.length === 0 ? null : tx,
    warnings,
  };
}

export const reconcileSeedEffect = Effect.fn("kb.reconcileSeed")(function* (
  ctx: KbContext<NodeIndex>,
  seed: FoldedSeed,
  manifests: readonly ExtensionLockRecord[] = [],
): Effect.fn.Return<StoreTx | null, DomainError> {
  const at = yield* currentIso;
  const initial = seedReconcilePlan(ctx.nodes, seed, manifests, at);
  for (const warning of initial.warnings) yield* Effect.logWarning(`kb: ${warning}`);
  if (initial.tx === null) return null;
  return yield* withSeedReconcileGrant(
    persistPlannedEffect(
      ctx,
      (stored) => Effect.succeed(seedReconcilePlan([...stored.values()], seed, manifests, at).tx),
      forHostBypass("seed.reconcile", { systemWrites: "system" }),
    ).pipe(
      Effect.provideService(KbStore, ctx.store),
      Effect.provideService(CurrentCall, null),
      Effect.provideService(TxOrigin, undefined),
    ),
  );
});
