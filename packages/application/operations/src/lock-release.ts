/** Release and adoption change the holder's graph record, never the covered notes. */
import { Effect } from "effect";
import { z } from "zod";
import {
  CoreInvoke,
  ExtensionCatalog,
  KbCtx,
  LockCountsSchema,
  NamedNodeSchema,
  isKbOrigin,
  type ActionDefinition,
  type CatalogRow,
  type ExtensionLockState,
} from "@kb/contracts";
import {
  LOCK_PEOPLE,
  SYSTEM_IDS,
  currentIso,
  domainError,
  encodeLockDeclaration,
  encodeLockRelease,
  extensionNameOf,
  extensionNodeId,
  holderLockCoverage,
  lockHolderLabel,
  lockReleaseOf,
  trashRootOf,
  type KbNode,
  type LockDeclaration,
  type LockReleaseRecord,
  type StoredGraph,
} from "@kb/model";
import { withLockWriteGrant } from "./acting-family.ts";
import { requireLockCaller } from "./lock-actions.ts";
import { persistPlannedEffect, snapshotOf } from "./session.ts";

const holderInput = z.object({ holder: z.string().trim().min(1) });
const scope = z.enum(["all", "dropped"]);
const releaseInput = holderInput.extend({ scope: scope.optional() });
const snapshot = z.string().optional();
const preview = z.object({
  holder: z.string(),
  by: z.string(),
  snapshot,
  releasedAt: z.string().optional(),
});
const problems = z.object({ problems: z.array(z.object({ id: z.string(), message: z.string() })) });

export const lockReleasePreviewDef = {
  id: "lock.release.preview",
  title: "Preview releasing extension locks",
  description:
    "Show the affected notes, tags, fields and placed locks. The extension may not understand its data after release.",
  mode: { kind: "read" } as const,
  inputSchema: releaseInput,
  outputSchema: preview.extend({ scope, counts: LockCountsSchema }),
} satisfies ActionDefinition;

export const lockReleaseDef = {
  id: "lock.release",
  title: "Release extension locks",
  description: "Release all of an extension's locks or just those dropped from its manifest.",
  mode: { kind: "write", approval: "required" } as const,
  inputSchema: releaseInput.extend({ snapshot }),
  outputSchema: z.object({ holder: z.string(), scope, released: z.boolean() }),
} satisfies ActionDefinition;

export const lockAdoptPreviewDef = {
  id: "lock.adopt.preview",
  title: "Review released data",
  description:
    "List notes changed, added or gone since release and ask the extension for a read-only review.",
  mode: { kind: "read" } as const,
  inputSchema: holderInput,
  outputSchema: preview.extend({
    covered: z.number().int().nonnegative(),
    changed: z.array(NamedNodeSchema),
    added: z.array(NamedNodeSchema),
    gone: z.number().int().nonnegative(),
    review: z
      .discriminatedUnion("status", [
        problems.extend({ status: z.literal("ok"), action: z.string() }),
        z.object({
          status: z.enum(["unavailable", "failed"]),
          action: z.string(),
          message: z.string(),
        }),
      ])
      .optional(),
  }),
} satisfies ActionDefinition;

export const lockAdoptDef = {
  id: "lock.adopt",
  title: "Adopt released data",
  description: "Restore an extension's declared and placed locks after reviewing the changes.",
  mode: { kind: "write", approval: "required" } as const,
  inputSchema: holderInput.extend({ snapshot }),
  outputSchema: z.object({ holder: z.string(), adopted: z.boolean() }),
} satisfies ActionDefinition;

/** Missing code is never an empty manifest. A readable manifest without locks is. */
function manifestOf(row: CatalogRow | undefined): LockDeclaration | undefined {
  if (!row || row.shadowed !== undefined) return undefined;
  if (row.manifest || isKbOrigin(row.origin) || row.digest !== undefined)
    return row.manifest?.locks ?? {};
  return undefined;
}

export function retainedLocks(holder: string, stored: StoredGraph, manifest?: LockDeclaration) {
  if (manifest === undefined || lockReleaseOf(stored.get(holder))) return undefined;
  const dropped = holderLockCoverage(holder, stored, manifest);
  return dropped.any ? dropped.counts : undefined;
}

/** Impact, switch, list and removal all report the same graph state. */
export function extensionLockState(
  stored: StoredGraph,
  name: string,
  row?: CatalogRow,
): { locks?: ExtensionLockState } {
  const holder = extensionNodeId(name);
  const release = lockReleaseOf(stored.get(holder));
  if (release) return { locks: { releasedAt: release.at } };
  const all = holderLockCoverage(holder, stored);
  if (!all.any) return {};
  const retained = retainedLocks(holder, stored, manifestOf(row));
  return { locks: { protected: all.counts, retained } };
}

const resolveHolder = Effect.fnUntraced(function* (raw: string) {
  if (raw === LOCK_PEOPLE)
    return yield* domainError("invalid_input", "Use node.unlock for a person's lock.");
  const name = extensionNameOf(raw) ?? raw;
  const holder = extensionNodeId(name);
  const row = (yield* ExtensionCatalog).find(
    (entry) => entry.name === name && entry.shadowed === undefined,
  );
  return { holder, name, row };
});

const releaseManifest = Effect.fnUntraced(function* (
  row: CatalogRow | undefined,
  selection: z.infer<typeof scope>,
) {
  if (selection === "all") return undefined;
  const manifest = manifestOf(row);
  if (!manifest)
    return yield* domainError(
      "invalid_input",
      "No installed manifest to compare. Release all locks by omitting --dropped.",
    );
  return manifest;
});

export const lockReleasePreviewEffect = Effect.fn("lock.release.preview")(function* (
  input: z.infer<typeof releaseInput>,
) {
  const ctx = yield* KbCtx;
  const { holder, row } = yield* resolveHolder(input.holder);
  const { stored } = ctx.index;
  const selection = input.scope ?? "all";
  const manifest = yield* releaseManifest(row, selection);
  const { counts } = holderLockCoverage(holder, stored, manifest);
  return {
    holder,
    scope: selection,
    counts,
    by: lockHolderLabel(holder, (id) => stored.get(id)),
    releasedAt: lockReleaseOf(stored.get(holder))?.at,
    snapshot: snapshotOf(ctx),
  };
});

function changedSinceRelease(
  stored: StoredGraph,
  nodes: readonly KbNode[],
  { at, count }: LockReleaseRecord,
) {
  const added: z.infer<typeof NamedNodeSchema>[] = [];
  const changed: z.infer<typeof NamedNodeSchema>[] = [];
  for (const { id, text, createdAt, updatedAt } of nodes) {
    if (createdAt > at) {
      added.push({ id, text });
      continue;
    }
    const trash = trashRootOf(stored, id);
    if (updatedAt >= at || (trash !== undefined && (stored.get(trash)?.updatedAt ?? "") >= at))
      changed.push({ id, text });
  }
  return { added, changed, gone: Math.max(0, count - (nodes.length - added.length)) };
}

const reviewChanges = Effect.fnUntraced(function* (
  action: string,
  holder: string,
  releasedAt: string,
  changes: ReturnType<typeof changedSinceRelease>,
) {
  const core = yield* CoreInvoke;
  if (core === null)
    return { status: "unavailable" as const, action, message: "No host available" };
  const receipt = yield* core(
    {
      id: action,
      input: {
        holder,
        releasedAt,
        gone: changes.gone,
        changed: changes.changed.map(({ id }) => id),
        added: changes.added.map(({ id }) => id),
      },
    },
    "read",
  );
  if (receipt.status !== "succeeded")
    return {
      status: receipt.code === "unknown_action" ? ("unavailable" as const) : ("failed" as const),
      action,
      message: receipt.message,
    };
  const parsed = problems.safeParse(receipt.output);
  return parsed.success
    ? { status: "ok" as const, action, ...parsed.data }
    : { status: "failed" as const, action, message: parsed.error.message };
});

export const lockAdoptPreviewEffect = Effect.fn("lock.adopt.preview")(function* (
  input: z.infer<typeof holderInput>,
) {
  const ctx = yield* KbCtx;
  const { holder, name, row } = yield* resolveHolder(input.holder);
  const { stored } = ctx.index;
  const { nodes } = holderLockCoverage(holder, stored);
  const release = lockReleaseOf(stored.get(holder));
  const base = {
    holder,
    by: lockHolderLabel(holder, (id) => stored.get(id)),
    covered: nodes.length,
    snapshot: snapshotOf(ctx),
  };
  if (!release) return { ...base, changed: [], added: [], gone: 0 };
  const changes = changedSinceRelease(stored, nodes, release);
  const local = row?.manifest?.locks?.adopt;
  const review =
    local === undefined
      ? undefined
      : yield* reviewChanges(`ext.${name}.${local}`, holder, release.at, changes);
  return { ...base, ...changes, releasedAt: release.at, ...(review ? { review } : {}) };
});

/** Each transition writes exactly one lock field on the holder. Only an
 * orphaned placed lock also needs a new node in the extensions list. */
const changeProtection = Effect.fnUntraced(function* (
  action: "release" | "adopt",
  input: z.infer<typeof lockReleaseDef.inputSchema>,
) {
  yield* requireLockCaller(action);
  const ctx = yield* KbCtx;
  const { holder, name, row } = yield* resolveHolder(input.holder);
  const selection = input.scope ?? "all";
  const manifest = yield* releaseManifest(row, selection);
  const field = manifest ? SYSTEM_IDS.extensionLocksField : SYSTEM_IDS.extensionLockReleaseField;
  const saved = yield* withLockWriteGrant(
    field,
    persistPlannedEffect(
      ctx,
      Effect.fnUntraced(function* (stored: StoredGraph) {
        if (input.snapshot !== undefined && snapshotOf(ctx) !== input.snapshot)
          return yield* domainError(
            "conflict",
            "The store changed. Review the new preview before confirming.",
          );
        const existing = stored.get(holder);
        const release = lockReleaseOf(existing);
        const at = yield* currentIso;
        let value: string | undefined;
        if (action === "adopt") {
          if (!release) return null;
        } else {
          if (release) return null;
          const { any, counts, kept } = holderLockCoverage(holder, stored, manifest);
          if (!any) return null;
          value = kept
            ? encodeLockDeclaration(kept)
            : encodeLockRelease({ at, count: counts.notes });
        }
        const props = { ...existing?.props };
        if (value === undefined || value === "{}") delete props[field];
        else props[field] = [{ t: "str", v: value }];
        const node = existing ?? { id: holder, text: name, children: [], createdAt: at };
        const upserts: KbNode[] = [{ ...node, props, updatedAt: at }];
        const root = stored.get(SYSTEM_IDS.extensionsRoot);
        if (!existing && root && !root.children.includes(holder))
          upserts.push({ ...root, children: [...root.children, holder], updatedAt: at });
        return { upserts, deletes: [] };
      }),
      { systemWrites: "system" },
    ),
  );
  return { holder, selection, changed: saved !== null };
});

export const lockReleaseEffect = Effect.fn("lock.release")(function* (
  input: z.infer<typeof lockReleaseDef.inputSchema>,
) {
  const { holder, selection, changed } = yield* changeProtection("release", input);
  return { holder, scope: selection, released: changed };
});

export const lockAdoptEffect = Effect.fn("lock.adopt")(function* (
  input: z.infer<typeof lockAdoptDef.inputSchema>,
) {
  const { holder, changed } = yield* changeProtection("adopt", input);
  return { holder, adopted: changed };
});
