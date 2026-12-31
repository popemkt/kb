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
import { GraphWrites, personOnly, type ActionDefinition, LOCK_PARTS } from "@kb/contracts";
import { LOCK_FIELDS, LOCK_IDS } from "./ids.ts";
import {
  LOCK_PEOPLE,
  encodePlacedLock,
  joinLocks,
  placedLocksOf,
  type PlacedLockEntry,
} from "./lock-record.ts";
import {
  SYSTEM_IDS,
  currentIso,
  domainError,
  extensionNodeId,
  isSysPrefixed,
  typeRefsOf,
  type DomainError,
  type KbNode,
  type StoredGraph,
} from "@kb/model";
import { lockRefusalFor, locksOn } from "./lock.ts";
import { lockMessage } from "./message.ts";
import { Effect } from "effect";
import { z } from "zod";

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

type LockAction = "lock" | "unlock";
export const lockCalls = {
  lock: personOnly(nodeLockDef.id, "locking a node", "holder"),
  unlock: personOnly(nodeUnlockDef.id, "unlocking a node", "holder"),
  release: personOnly("lock.release", "releasing an extension's locks"),
  adopt: personOnly("lock.adopt", "adopting an extension's locks"),
};

/** Subtract the named fields before deciding whether the values part remains. */
function narrowUnlock(
  entry: PlacedLockEntry | undefined,
  scope: PlacedLockEntry | undefined,
): PlacedLockEntry | string | undefined {
  if (scope === undefined) return undefined;
  if (entry === undefined || scope.parts.some((part) => !entry.parts.includes(part)))
    return "this lock does not keep that part";
  if (scope.fields.some((field) => !entry.fields.includes(field)))
    return "this lock does not name that field";
  const fields = scope.parts.includes("values")
    ? entry.fields.filter((field) => scope.fields.length > 0 && !scope.fields.includes(field))
    : entry.fields;
  const parts = entry.parts.filter(
    (part) => !scope.parts.includes(part) || (part === "values" && fields.length > 0),
  );
  return parts.length === 0 ? undefined : { ...entry, parts, fields };
}

function nodeWithEntries(node: KbNode, entries: PlacedLockEntry[], at: string): KbNode {
  const props = { ...node.props };
  if (entries.length === 0) delete props[LOCK_IDS.lockField];
  else
    props[LOCK_IDS.lockField] = entries
      .toSorted((a, b) => (a.holder < b.holder ? -1 : 1))
      .map((entry) => ({ t: "str" as const, v: encodePlacedLock(entry) }));
  return { ...node, props, updatedAt: at };
}

const changeLock = Effect.fnUntraced(function* (action: LockAction, input: LockInput) {
  const writes = yield* GraphWrites;
  const family = yield* lockCalls[action].require;
  const holder = family === null ? LOCK_PEOPLE : extensionNodeId(family);
  const { id, edit } = input;
  const fields = [...new Set(input.fields ?? [])];
  const parts = input.parts ?? (fields.length > 0 ? (["values"] as const) : undefined);
  if (fields.length > 0 && parts !== undefined && !parts.includes("values"))
    return yield* domainError("invalid_input", "fields scope the values part");
  if (
    edit !== undefined &&
    (action !== "lock" || holder === LOCK_PEOPLE || edit.trim() === "" || edit.startsWith("ext."))
  )
    return yield* domainError(
      "invalid_input",
      "only an extension placing a lock can name its own local edit action",
    );

  const scope = {
    holder,
    fields,
    parts: parts ?? LOCK_PARTS,
    ...(edit === undefined ? {} : { edit }),
  };
  const plan = Effect.fnUntraced(function* (stored: StoredGraph) {
    const nodeOf = (key: string) => stored.get(key);
    const node = stored.get(id);
    if (node === undefined) return yield* domainError("not_found", `node not found: ${id}`, { id });
    const entries = placedLocksOf(node);
    const current = entries.find((entry) => entry.holder === holder);
    if (action === "lock") {
      if (isSysPrefixed(id))
        return yield* domainError(
          "forbidden",
          `${id} is a system node and cannot be locked by hand`,
          { rule: "lock_target", id, holder },
        );
      for (const field of fields) {
        if (field === SYSTEM_IDS.typeField)
          return yield* domainError(
            "invalid_input",
            `${field} cannot be locked as a field; lock the node part to protect tags`,
            { field },
          );
        if (LOCK_FIELDS.some((key) => field === key))
          return yield* domainError(
            "invalid_input",
            `${field} is a lock field and cannot be locked as a value field`,
            { field },
          );
        const definition = stored.get(field);
        if (definition === undefined || !typeRefsOf(definition).includes(SYSTEM_IDS.field))
          return yield* domainError("invalid_input", `field not found: ${field}`, { field });
      }
    }
    if (action === "lock" ? holder !== LOCK_PEOPLE : current === undefined) {
      const other = locksOn(node, nodeOf).find((rule) => rule.holder !== holder);
      if (other !== undefined) {
        const refusal = lockRefusalFor(id, other, "lock", nodeOf);
        return yield* domainError("forbidden", lockMessage(refusal), refusal);
      }
    }
    const next =
      action === "lock"
        ? { holder, ...joinLocks(current, scope) }
        : narrowUnlock(current, parts === undefined ? undefined : scope);
    if (typeof next === "string") return yield* domainError("invalid_input", next);
    const remaining = entries.filter((entry) => entry.holder !== holder);
    if (next !== undefined) remaining.push(next);
    return {
      upserts: current === next ? [] : [nodeWithEntries(node, remaining, yield* currentIso)],
      deletes: [],
      answer: { holder, current, next },
    };
  });
  const saved = yield* writes.commit(plan);
  if (saved === null) return yield* domainError("internal", `node.${action} wrote nothing`);
  return saved.answer;
});

function lockResult(id: string, holder: string, entry?: PlacedLockEntry) {
  return {
    id,
    holder,
    parts: [...(entry?.parts ?? [])],
    ...(entry !== undefined && entry.fields.length > 0 ? { fields: [...entry.fields] } : {}),
  };
}

export const nodeLockEffect = Effect.fn("node.lock")(function* (
  input: LockInput,
): Effect.fn.Return<z.infer<typeof nodeLockDef.outputSchema>, DomainError, GraphWrites> {
  const { holder, next } = yield* changeLock("lock", input);
  return {
    ...lockResult(input.id, holder, next),
    ...(next?.edit === undefined ? {} : { edit: next.edit }),
  };
});

export const nodeUnlockEffect = Effect.fn("node.unlock")(function* (
  input: LockInput,
): Effect.fn.Return<z.infer<typeof nodeUnlockDef.outputSchema>, DomainError, GraphWrites> {
  const { holder, current, next } = yield* changeLock("unlock", input);
  return { ...lockResult(input.id, holder, next), released: current !== undefined };
});
