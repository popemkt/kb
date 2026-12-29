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
  canonicalJson,
  encodeLockDeclaration,
  declaredLocksOf,
  placedLocksOf,
  domainError,
  joinDeclarations,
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

/** This is the additive open path. A release requires a deliberate action. */
function withDeclaredLocks(node: KbNode, declaration: LockDeclaration, warnings: string[]): KbNode {
  const field = SYSTEM_IDS.extensionLocksField;
  const existing = declaredLocksOf(node);
  const merged = joinDeclarations(existing, declaration, (msg) =>
    warnings.push(`${node.id}: ${msg}`),
  );
  const text = encodeLockDeclaration(merged);
  if (existing !== null && text !== encodeLockDeclaration(declaration)) {
    const kept = (["tags", "fields"] as const).flatMap((kind) =>
      Object.keys(existing[kind] ?? {}).filter(
        (id) => canonicalJson(merged[kind]?.[id]) !== canonicalJson(declaration[kind]?.[id]),
      ),
    );
    warnings.push(
      `${node.id} retains stored protection beyond its manifest for ${kept.join(", ")}`,
    );
  }
  if (text === "{}" || (existing !== null && encodeLockDeclaration(existing) === text)) return node;
  return { ...node, props: { ...node.props, [field]: [{ t: "str", v: text }] } };
}

interface SeedPlan {
  readonly tx: StoreTx | null;
  readonly warnings: readonly string[];
}

const seedReconcilePlan = Effect.fnUntraced(function* (
  nodes: readonly KbNode[],
  seed: FoldedSeed,
  manifests: readonly ExtensionLockRecord[],
  at: string,
): Effect.fn.Return<SeedPlan, DomainError> {
  for (const node of nodes) {
    const placed = node.props[SYSTEM_IDS.lockField]?.length ?? 0;
    const declared = node.props[SYSTEM_IDS.extensionLocksField]?.length ?? 0;
    if (
      (placed > 0 && placedLocksOf(node).length !== placed) ||
      (declared > 0 && (declared !== 1 || declaredLocksOf(node) === null))
    )
      return yield* domainError(
        "invalid_input",
        `${node.id} has a lock record this version of kb cannot read. Open the store with a compatible version.`,
        { id: node.id },
      );
  }
  const converted = convertLegacyLocks(nodes, at);
  const { nodes: seeded } = ensureSystemSeed([...converted.nodes], seed);
  const byId = new Map(seeded.map((node) => [node.id, node] as const));
  const warnings = [...converted.warnings];
  const names = seeded.flatMap(({ id }) => extensionNameOf(id) ?? []);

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
    byId.set(node.id, withDeclaredLocks(node, record.declaration, warnings));
  }
  const withDeclarations = [...byId.values()];
  const typed = migrateFieldTypeValues(withDeclarations);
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
  manifests: readonly ExtensionLockRecord[] = [],
): Effect.fn.Return<StoreTx | null, DomainError> {
  const at = yield* currentIso;
  const initial = yield* seedReconcilePlan(ctx.nodes, seed, manifests, at);
  for (const warning of initial.warnings) yield* Effect.logWarning(`kb: ${warning}`);
  if (initial.tx === null) return null;
  return yield* withSeedReconcileGrant(
    persistPlannedEffect(
      ctx,
      (stored) =>
        seedReconcilePlan([...stored.values()], seed, manifests, at).pipe(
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
