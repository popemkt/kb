/**
 * `node.lock` and `node.unlock`: the only writes of a node's placed lock
 * entry besides the host (DESIGN.md → Data model → Locks).
 *
 * The caller never names the holder: an extension's own action holds it for
 * its family (`sys.extension.<name>`); a person's gesture, the CLI, or an
 * approved agent holds it for "people". An agent needs a person's approval
 * through the existing approval path; a script, reaction, or absent call
 * cannot place or release a lock. An extension may lock only a node that is
 * not a system node and that no other holder holds. Only the holder may
 * release a lock; any person may release a person's lock.
 */
import { Effect } from "effect";
import { z } from "zod";
import {
  CurrentCall,
  KbCtx,
  type KbStore,
  type ActionDefinition,
  type ActionGuard,
  type ActionInvocation,
  type GuardCall,
  type GuardVerdict,
} from "@kb/contracts";
import {
  LOCK_PARTS,
  LOCK_PEOPLE,
  SYSTEM_IDS,
  actorKind,
  currentIso,
  domainError,
  encodePlacedLock,
  extensionNodeId,
  isSysPrefixed,
  lockHolderLabel,
  locksOn,
  placedLocksOf,
  typeRefsOf,
  type DomainError,
  type KbNode,
  type LockPart,
  type PlacedLockEntry,
  type StoredGraph,
  type WriteRefusal,
} from "@kb/model";
import { inspectFrame, withPlacedLockWriteGrant } from "./acting-family.ts";
import { persistPlannedEffect } from "./session.ts";

const LockPartSchema = z.enum(LOCK_PARTS);

const lockInputSchema = z.object({
  id: z.string(),
  parts: z.array(LockPartSchema).min(1).optional(),
  fields: z.array(z.string()).optional(),
  edit: z.string().min(1).optional(),
});

const lockOutputSchema = z.object({
  id: z.string(),
  holder: z.string(),
  parts: z.array(LockPartSchema),
  fields: z.array(z.string()).optional(),
  edit: z.string().optional(),
});

const unlockOutputSchema = z.object({
  id: z.string(),
  holder: z.string(),
  released: z.boolean(),
  parts: z.array(LockPartSchema),
  fields: z.array(z.string()).optional(),
});

export const nodeLockDef = {
  id: "node.lock",
  title: "Lock node",
  description:
    "Lock a node by hand (whole, or the named parts), held by the caller: an extension's action locks for that extension; a person (or an approved agent) locks for people. Existing lock fields can be scoped to named fields; only the holder can change it later.",
  mode: { kind: "write" } as const,
  targets: ["id"],
  inputSchema: lockInputSchema,
  outputSchema: lockOutputSchema,
} satisfies ActionDefinition;

export const nodeUnlockDef = {
  id: "node.unlock",
  title: "Unlock node",
  description:
    "Release the caller's own lock on a node, or the named parts/field values of it. Only the holder may release a lock; any person may release a person's lock.",
  mode: { kind: "write" } as const,
  targets: ["id"],
  inputSchema: lockInputSchema,
  outputSchema: unlockOutputSchema,
} satisfies ActionDefinition;

type LockInput = z.infer<typeof lockInputSchema>;

interface LockCaller {
  /** The holder id this call locks/unlocks for. */
  readonly holder: string;
  readonly extension: boolean;
  readonly person: boolean;
}

function lockCallRefusal(
  invocation: Pick<ActionInvocation, "actor" | "approved"> | null,
  extensionActing: boolean,
  action: "lock" | "unlock",
): { readonly kind: "ask" | "deny"; readonly message: string } | null {
  if (extensionActing) return null;
  const verb = action === "lock" ? "locking" : "unlocking";
  if (invocation === null) {
    return { kind: "deny", message: `${verb} a node needs a person or the host` };
  }
  const actor = actorKind(invocation.actor);
  if (actor === "human" || actor === "cli") return null;
  if (actor === "agent") {
    if (invocation.approved === true) return null;
    return {
      kind: "ask",
      message: `${verb} a node needs a person's approval`,
    };
  }
  return {
    kind: "deny",
    message: `${verb} a node is not something a ${actor} may do`,
  };
}

/**
 * The approval guard over `node.lock` and `node.unlock`: an extension's own
 * action (the call runs inside it) or a person's own gesture/CLI passes; an
 * unapproved agent is asked; a script or reaction is denied.
 */
type ApprovalGuard = ActionGuard & { readonly before: NonNullable<ActionGuard["before"]> };

function approvalGuard(action: "lock" | "unlock"): ApprovalGuard {
  return {
    match: action === "lock" ? nodeLockDef.id : nodeUnlockDef.id,
    before: (call: GuardCall): Effect.Effect<GuardVerdict> => {
      const fromExtension = call.within.some((frame) => frame.family !== null);
      const refused = lockCallRefusal(call.invocation, fromExtension, action);
      if (refused === null) return Effect.succeed({ decision: "allow" });
      return Effect.succeed(
        refused.kind === "ask"
          ? {
              decision: "ask",
              rule: "lock-approval",
              message: refused.message,
            }
          : {
              decision: "deny",
              rule: "lock-approval",
              message: refused.message,
            },
      );
    },
  };
}

/** The core guards contributed for the two lock actions, in order. */
export const lockApprovalGuards: readonly ApprovalGuard[] = [
  approvalGuard("lock"),
  approvalGuard("unlock"),
];

/** The holder this call writes for, or the approval refusal that stops it. */
const callerOf = Effect.fnUntraced(function* (
  action: "lock" | "unlock",
): Effect.fn.Return<LockCaller, DomainError> {
  const frame = yield* inspectFrame;
  const extensionFamily = frame.kind === "live" ? frame.state.holder : null;
  if (extensionFamily !== null) {
    return { holder: extensionNodeId(extensionFamily), extension: true, person: false };
  }
  const call = yield* CurrentCall;
  const refused = lockCallRefusal(call?.invocation ?? null, false, action);
  if (refused !== null) {
    if (refused.kind === "ask") {
      return yield* domainError("approval_required", refused.message, { rule: "lock-approval" });
    }
    return yield* domainError("forbidden", refused.message, { rule: "lock-approval" });
  }
  return { holder: LOCK_PEOPLE, extension: false, person: true };
});

function normalizeParts(
  raw: readonly LockPart[] | undefined,
  fields: readonly string[] | undefined,
): LockPart[] {
  const picked =
    raw === undefined ? [...LOCK_PARTS] : LOCK_PARTS.filter((part) => raw.includes(part));
  if (picked.length === 0) throw new Error("a lock names at least one part");
  if (fields !== undefined && fields.length > 0 && !picked.includes("values")) {
    throw new Error("fields scope the values part");
  }
  return picked;
}

function otherHolderRefusal(
  id: string,
  rules: ReturnType<typeof locksOn>,
  holder: string,
  nodeOf: (node: string) => KbNode | undefined,
): DomainError | null {
  const other = rules.find((rule) => rule.holder !== holder);
  if (other === undefined) return null;
  const refusal: WriteRefusal = {
    rule: "kept",
    id,
    lock: other.target,
    holder: other.holder,
    by: lockHolderLabel(other.holder, nodeOf),
    part: "lock",
    ...(other.edit === null ? {} : { edit: other.edit }),
  };
  return domainError("forbidden", `${id}: already held by ${refusal.by}`, refusal);
}

function fieldsValidated(
  stored: StoredGraph,
  fields: readonly string[] | undefined,
): DomainError | null {
  for (const field of fields ?? []) {
    const node = stored.get(field);
    if (node === undefined || !typeRefsOf(node).includes(SYSTEM_IDS.field)) {
      return domainError("invalid_input", `field not found: ${field}`, { field });
    }
  }
  return null;
}

function sortedEntries(entries: readonly PlacedLockEntry[]): PlacedLockEntry[] {
  return [...entries].toSorted((a, b) => (a.holder < b.holder ? -1 : a.holder > b.holder ? 1 : 0));
}

function nodeWithEntries(node: KbNode, entries: readonly PlacedLockEntry[], at: string): KbNode {
  const props = { ...node.props };
  if (entries.length === 0) delete props[SYSTEM_IDS.lockField];
  else {
    props[SYSTEM_IDS.lockField] = sortedEntries(entries).map((entry) => ({
      t: "str" as const,
      v: encodePlacedLock(entry),
    }));
  }
  return { ...node, props, updatedAt: at };
}

export const nodeLockEffect = Effect.fn("node.lock")(function* (
  input: LockInput,
): Effect.fn.Return<z.infer<typeof nodeLockDef.outputSchema>, DomainError, KbCtx | KbStore> {
  const ctx = yield* KbCtx;
  const caller = yield* callerOf("lock");
  const parts = normalizeParts(input.parts, input.fields);
  if (caller.person && input.edit !== undefined) {
    return yield* domainError(
      "invalid_input",
      "a person's lock has no edit action; unlock it instead",
    );
  }
  if (input.edit !== undefined && (input.edit.trim() === "" || input.edit.startsWith("ext."))) {
    return yield* domainError("invalid_input", "edit must be a local action id of the extension");
  }
  const fields = [...new Set(input.fields ?? [])];
  if (fields.length > 0 && !parts.includes("values")) {
    return yield* domainError("invalid_input", "fields scope the values part; add values to parts");
  }
  const planned = yield* withPlacedLockWriteGrant(
    persistPlannedEffect(
      ctx,
      Effect.fnUntraced(function* (stored: StoredGraph) {
        const node = stored.get(input.id);
        if (node === undefined)
          return yield* domainError("not_found", `node not found: ${input.id}`, { id: input.id });
        if (caller.extension && isSysPrefixed(node.id)) {
          return yield* domainError(
            "forbidden",
            `${node.id}: an extension may lock only nodes that are not system nodes`,
            { rule: "lock_target", id: node.id, holder: caller.holder },
          );
        }
        const invalid = fieldsValidated(stored, fields);
        if (invalid !== null) return yield* invalid;
        const rules = locksOn(node, (id) => stored.get(id));
        if (caller.extension) {
          const held = otherHolderRefusal(node.id, rules, caller.holder, (id) => stored.get(id));
          if (held !== null) return yield* held;
        }
        const at = yield* currentIso;
        const existing = placedLocksOf(node);
        const entry: PlacedLockEntry = {
          holder: caller.holder,
          parts,
          fields: parts.includes("values") ? fields : [],
          ...(input.edit === undefined ? {} : { edit: input.edit }),
        };
        const entries = [...existing.filter((held) => held.holder !== caller.holder), entry];
        return {
          upserts: [nodeWithEntries(node, entries, at)],
          deletes: [],
          answer: {
            id: node.id,
            holder: caller.holder,
            parts,
            ...(fields.length === 0 ? {} : { fields }),
            ...(input.edit === undefined ? {} : { edit: input.edit }),
          },
        };
      }),
    ),
  );
  if (planned === null) return yield* domainError("internal", "node.lock wrote nothing");
  return {
    id: planned.answer.id,
    holder: planned.answer.holder,
    parts: [...planned.answer.parts],
    ...(planned.answer.fields === undefined ? {} : { fields: [...planned.answer.fields] }),
    ...(planned.answer.edit === undefined ? {} : { edit: planned.answer.edit }),
  };
});

interface UnlockedEntry {
  readonly parts: LockPart[];
  readonly fields: string[];
  readonly changed: boolean;
}

function narrowUnlock(
  entry: PlacedLockEntry,
  parts: readonly LockPart[] | undefined,
  fields: readonly string[] | undefined,
): UnlockedEntry | string {
  if (parts === undefined) return { parts: [], fields: [], changed: true };
  let remainingParts = [...entry.parts];
  let remainingFields = [...entry.fields];
  let changed = false;
  if (remainingParts.some((part) => parts.includes(part))) {
    remainingParts = remainingParts.filter((part) => !parts.includes(part));
    changed = true;
  }
  if (!parts.includes("values")) return { parts: remainingParts, fields: remainingFields, changed };
  if (fields === undefined || fields.length === 0) {
    return { parts: remainingParts, fields: [], changed };
  }
  if (entry.fields.length === 0) {
    return "this lock's values part covers every field; unlock the values part or scope it with fields";
  }
  const remainingScoped = entry.fields.filter((field) => !fields.includes(field));
  if (remainingScoped.length === entry.fields.length) {
    return { parts: remainingParts, fields: remainingFields, changed };
  }
  remainingFields = remainingScoped;
  changed = true;
  if (remainingFields.length === 0) {
    remainingParts = remainingParts.filter((part) => part !== "values");
  }
  return { parts: remainingParts, fields: remainingFields, changed };
}

function unlockOtherRefusal(
  node: KbNode,
  caller: LockCaller,
  rules: ReturnType<typeof locksOn>,
  nodeOf: (id: string) => KbNode | undefined,
): DomainError | null {
  const other = caller.extension
    ? rules.find((rule) => rule.holder !== caller.holder)
    : rules.find((rule) => rule.holder !== LOCK_PEOPLE);
  if (other === undefined) return null;
  const refusal: WriteRefusal = {
    rule: "kept",
    id: node.id,
    lock: other.target,
    holder: other.holder,
    by: lockHolderLabel(other.holder, nodeOf),
    part: "lock",
    ...(other.edit === null ? {} : { edit: other.edit }),
  };
  return domainError("forbidden", `${node.id}: kept by ${refusal.by}`, refusal);
}

function unlockAnswer(
  node: KbNode,
  existing: readonly PlacedLockEntry[],
  caller: LockCaller,
  nextEntry: PlacedLockEntry | null,
  outcome: { readonly changed: boolean; readonly at: string },
) {
  const entries = [
    ...existing.filter((held) => held.holder !== caller.holder),
    ...(nextEntry === null ? [] : [nextEntry]),
  ];
  return {
    upserts: outcome.changed ? [nodeWithEntries(node, entries, outcome.at)] : [],
    deletes: [],
    answer: {
      id: node.id,
      holder: caller.holder,
      released: outcome.changed,
      parts: nextEntry === null ? [] : [...nextEntry.parts],
      ...(nextEntry === null || nextEntry.fields.length === 0
        ? {}
        : { fields: [...nextEntry.fields] }),
    },
  };
}

export const nodeUnlockEffect = Effect.fn("node.unlock")(function* (
  input: LockInput,
): Effect.fn.Return<z.infer<typeof nodeUnlockDef.outputSchema>, DomainError, KbCtx | KbStore> {
  const ctx = yield* KbCtx;
  const caller = yield* callerOf("unlock");
  const rawParts = input.parts;
  const parts =
    rawParts === undefined ? undefined : LOCK_PARTS.filter((part) => rawParts.includes(part));
  const fields = input.fields === undefined ? undefined : [...new Set(input.fields)];
  if (parts === undefined && fields !== undefined) {
    return yield* domainError("invalid_input", "fields narrows the values part; name parts too");
  }
  if (
    parts !== undefined &&
    fields !== undefined &&
    fields.length > 0 &&
    !parts.includes("values")
  ) {
    return yield* domainError("invalid_input", "fields only narrows the values part");
  }
  const planned = yield* withPlacedLockWriteGrant(
    persistPlannedEffect(
      ctx,
      Effect.fnUntraced(function* (stored: StoredGraph) {
        const node = stored.get(input.id);
        if (node === undefined)
          return yield* domainError("not_found", `node not found: ${input.id}`, { id: input.id });
        const nodeOf = (id: string) => stored.get(id);
        const existing = placedLocksOf(node);
        const entry = existing.find((held) => held.holder === caller.holder);
        if (entry === undefined) {
          const refused = unlockOtherRefusal(node, caller, locksOn(node, nodeOf), nodeOf);
          if (refused !== null) return yield* refused;
          return {
            upserts: [],
            deletes: [],
            answer: { id: node.id, holder: caller.holder, released: false, parts: [] },
          };
        }
        const narrowed = narrowUnlock(entry, parts, fields);
        if (typeof narrowed === "string") {
          return yield* domainError("invalid_input", narrowed);
        }
        const nextEntry: PlacedLockEntry | null =
          narrowed.parts.length === 0
            ? null
            : {
                holder: caller.holder,
                parts: narrowed.parts,
                fields: narrowed.parts.includes("values") ? narrowed.fields : [],
                ...(entry.edit === undefined ? {} : { edit: entry.edit }),
              };
        const at = yield* currentIso;
        return unlockAnswer(node, existing, caller, nextEntry, { changed: narrowed.changed, at });
      }),
    ),
  );
  if (planned === null) return yield* domainError("internal", "node.unlock wrote nothing");
  return {
    id: planned.answer.id,
    holder: planned.answer.holder,
    released: planned.answer.released,
    parts: [...planned.answer.parts],
    ...(planned.answer.fields === undefined ? {} : { fields: [...planned.answer.fields] }),
  };
});
