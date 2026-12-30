/** Deleting an extension's data is a decision about the stored graph, even without its code. */
import { Effect } from "effect";
import { z } from "zod";
import {
  ExtensionCatalog,
  ExtensionNameSchema,
  ExtensionRowSchema,
  ExtensionScopeSchema,
  ExtensionStorage,
  DEFAULT_EXTENSION_SCOPE,
  KbCtx,
  KbRoots,
  SessionSeed,
  NamedNodeSchema,
  isKbOrigin,
  type ActionDefinition,
} from "@kb/contracts";
import {
  IndexedNodes,
  currentIso,
  planNodeMove,
  planRemoval,
  placedLocksOf,
  present,
  syncDomain,
  type StoredGraph,
  lockReleaseOf,
  SYSTEM_IDS,
  changedFields,
  creationOf,
  domainError,
  extensionNameOf,
  extensionNodeId,
  holderLockCoverage,
  isTrashOn,
  schemaNamespaceIssue,
  locksOn,
  typeRefsOf,
  type KbNode,
} from "@kb/model";
import { KbIndexService, type KbIndex } from "@kb/query";
import { trustDigest } from "@kb/sandbox";
import { seedIds } from "./extensions.ts";
import { withLockWriteGrant } from "./acting-family.ts";
import { requireLockCaller } from "./lock-actions.ts";
import { backupsKept, storeBackupDef, storeBackupEffect } from "./store-backup.ts";
import { extensionRemoveDef, extensionRemoveEffect } from "./extension-lifecycle.ts";
import { persistPlannedEffect, snapshotOf } from "./session.ts";

const REMOVAL_REASONS = {
  untouched: "not changed by others",
  seed: "seed",
  pin_of_removed: "pin of removed note",
  changed: "changed by others",
  in_trash: "already in Trash",
  foreign_lock: "another holder's lock",
  locked_children: "locked child list",
  contains_locked: "contains a locked child",
  contains_retained: "contains retained nodes",
  referenced: "referenced from elsewhere",
  field_in_use: "field in use",
  field_option: "option of a kept field",
  protects_trash: "protects data in Trash",
  protects_retained: "protects retained data",
  other_creator: "another creator",
  origin_unknown: "origin unknown",
} as const;
type ReasonCode = keyof typeof REMOVAL_REASONS;
const ReasonCodeSchema = z.enum(
  Object.keys(REMOVAL_REASONS).filter((key): key is ReasonCode => key in REMOVAL_REASONS),
);

const selection = z.object({
  name: ExtensionNameSchema,
  scope: ExtensionScopeSchema.optional(),
  also: z.array(z.string()).optional(),
});
const item = NamedNodeSchema.extend({
  code: ReasonCodeSchema,
  reason: z.string(),
  selectable: z.boolean(),
});
type Item = z.infer<typeof item>;
const facts = z.object({
  backupExcludes: z.array(z.string()),
  backupsKept: z.number().int().positive(),
  unseenEdits: z.array(z.string()),
  retainedLocks: z.boolean(),
  installed: z.boolean(),
  origin: ExtensionRowSchema.shape.origin.optional(),
  source: ExtensionRowSchema.shape.source.optional(),
});
const preview = z.object({
  confirm: z.string(),
  trash: z.boolean(),
  remove: z.array(item),
  keep: z.array(item),
  lift: z.array(z.string()),
  permanent: z.array(z.string()),
  facts,
  counts: z.object({ remove: z.number(), keep: z.number() }),
});
export const extensionRemovePreviewDef = {
  id: "extension.remove.preview",
  title: "Preview deleting extension data",
  description: "List what would go, what would stay and which notes you may also select.",
  mode: { kind: "read" } as const,
  inputSchema: selection,
  outputSchema: preview,
} satisfies ActionDefinition;

const sorted = (rows: Iterable<Item>) =>
  [...rows].toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
const makeRow = (id: string, text: string, code: ReasonCode, selectable: boolean): Item => ({
  id,
  text,
  code,
  reason: REMOVAL_REASONS[code],
  selectable,
});
function seedChanged(initial: KbNode, node: KbNode) {
  return (
    initial.text !== node.text ||
    changedFields(initial, node).some(
      (f) =>
        f !== SYSTEM_IDS.extensionLocksField &&
        f !== SYSTEM_IDS.extensionLockReleaseField &&
        f !== SYSTEM_IDS.extensionEnabledField,
    )
  );
}

function schemaNode(
  node: KbNode,
  name: string,
  families: string[],
  shipped: Set<string>,
  schema: Set<string>,
) {
  const { id } = node;
  const kinds = typeRefsOf(node);
  const tag = kinds.includes(SYSTEM_IDS.tag);
  const definition = tag || kinds.includes(SYSTEM_IDS.field);
  // A namespace is a hint for listing orphaned schema, never proof for removal.
  if (
    definition &&
    (shipped.has(id) ||
      creationOf(node)?.by === extensionNodeId(name) ||
      schemaNamespaceIssue(id, name, tag ? "tag" : "field", families) === null)
  )
    schema.add(id);
  return definition;
}

function removalPlan(
  index: KbIndex,
  seed: readonly KbNode[],
  { name, also }: z.infer<typeof selection>,
) {
  const holder = extensionNodeId(name);
  const { stored, trashed } = index;
  const nodeOf = (id: string) => stored.get(id);
  const picked = new Set(also);
  const shipped = new Set(seedIds(index, name));
  const defaults = new Map(seed.map((n) => [n.id, n]));
  if (defaults.has(holder)) shipped.add(holder);
  const coverage = holderLockCoverage(holder, stored);
  const related = new Set(coverage.nodes.map((n) => n.id));
  const targets = [...coverage.counts.tags, ...coverage.counts.fields];
  const schema = new Set(targets);
  const families = (stored.get(SYSTEM_IDS.extensionsRoot)?.children ?? []).flatMap(
    (id) => extensionNameOf(id) ?? [],
  );
  const candidates = new Map<string, Item>();
  const kept = new Map<string, Item>();
  const trash = isTrashOn(stored);
  const foreign = (id: string) =>
    locksOn(nodeOf(id), nodeOf).filter((rule) => rule.holder !== holder);
  function obstacle(id: string): ReasonCode | undefined {
    if (trashed.has(id)) return "in_trash";
    if (foreign(id).length) return "foreign_lock";
    const parent = stored.parentOf(id);
    if (parent !== undefined && foreign(parent).some((r) => r.parts.includes("children")))
      return "locked_children";
    return undefined;
  }
  function relatedData(node: KbNode) {
    return (
      related.has(node.id) ||
      schema.has(node.id) ||
      typeRefsOf(node).some((t) => schema.has(t)) ||
      Object.keys(node.props).some((f) => schema.has(f))
    );
  }
  function classify(node: KbNode) {
    const { id, text } = node;
    const origin = creationOf(node);
    const definition = schemaNode(node, name, families, shipped, schema);
    const initial = shipped.has(id) ? defaults.get(id) : undefined;
    if (origin ? origin.by !== holder : !initial) return;
    const changed = origin?.changed ?? (initial !== undefined && seedChanged(initial, node));
    const blocked = obstacle(id);
    const code: ReasonCode = blocked ?? (changed ? "changed" : initial ? "seed" : "untouched");
    const selectable = blocked === undefined && !initial && !definition;
    const row = makeRow(id, text, code, selectable);
    if (blocked !== undefined || (changed && !(selectable && picked.has(id)))) kept.set(id, row);
    else candidates.set(id, row);
  }
  for (const node of stored.values()) classify(node);

  // Each newly retained node is another source. Walking out from survivors
  // keeps whole chains without retaining cycles that only point at themselves.
  const sources = new Set<KbNode>();
  function retain(id: string, code: ReasonCode) {
    const row = candidates.get(id);
    if (!row) return;
    const selectable = row.selectable && (code === "contains_retained" || code === "referenced");
    if (selectable && picked.has(id)) {
      candidates.set(id, makeRow(row.id, row.text, code, selectable));
      return;
    }
    candidates.delete(id);
    kept.set(id, makeRow(row.id, row.text, code, selectable));
    sources.add(present(nodeOf(id), "every removal candidate exists"));
  }
  function consider(node: KbNode) {
    if (candidates.has(node.id)) return;
    sources.add(node);
    if (kept.has(node.id) || index.isVirtual(node.id)) return;
    if (relatedData(node))
      kept.set(
        node.id,
        makeRow(node.id, node.text, creationOf(node) ? "other_creator" : "origin_unknown", false),
      );
  }
  for (const node of index.allNodes()) consider(node);
  if (trash && coverage.any) retain(holder, "protects_trash");
  for (const node of sources) {
    if (kept.size) retain(holder, "protects_retained");
    const parent = stored.parentOf(node.id);
    if (parent !== undefined && candidates.has(parent))
      retain(
        parent,
        foreign(node.id).some((r) => r.parts.includes("node"))
          ? "contains_locked"
          : "contains_retained",
      );
    for (const id of Object.keys(node.props)) retain(id, "field_in_use");
    for (const lock of placedLocksOf(node))
      for (const id of lock.fields) retain(id, "field_in_use");
    if (typeRefsOf(node).includes(SYSTEM_IDS.field))
      for (const id of node.children) retain(id, "field_option");
    for (const id of index.related(node.id, ":node/mentions")) retain(id, "referenced");
  }
  const remove = sorted(candidates.values());
  const lift = remove.flatMap(
    ({ id }) => nodeOf(id)?.children.filter((c) => !candidates.has(c)) ?? [],
  );
  return {
    trash,
    remove,
    keep: sorted(kept.values()),
    lift,
    protectedIds: lockReleaseOf(nodeOf(holder)) ? [] : [...targets, ...related],
  };
}

function buildPreviewPlan(
  { protectedIds, ...items }: ReturnType<typeof removalPlan>,
  deletes: readonly string[],
  stored: StoredGraph,
  installation: Pick<z.infer<typeof facts>, "installed" | "origin" | "source">,
) {
  const gone = new Set(deletes);
  const planned = new Set(items.remove.map((r) => r.id));
  const pins = deletes
    .filter((id) => !planned.has(id))
    .map((id) => makeRow(id, stored.get(id)?.text ?? "", "pin_of_removed", false));
  const remove = pins.length ? sorted([...items.remove, ...pins]) : items.remove;
  const keep = pins.length ? items.keep.filter((r) => !gone.has(r.id)) : items.keep;
  return {
    ...items,
    remove,
    keep,
    permanent: deletes.toSorted(),
    counts: { remove: remove.length, keep: keep.length },
    facts: {
      backupExcludes: ["saved query files", "pages", "page settings", "extensions", "attachments"],
      backupsKept: backupsKept([...stored.values()]),
      unseenEdits: ["edits by hand in nodes.jsonl", "edits by older kb versions"],
      retainedLocks: protectedIds.some((id) => stored.has(id) && !gone.has(id)),
      ...installation,
    },
  };
}

function badAlsoMessage(
  also: readonly string[] | undefined,
  stored: StoredGraph,
  items: ReturnType<typeof removalPlan>,
  name: string,
) {
  for (const id of also ?? []) {
    if (!stored.has(id)) return `--also ${id}: node not found.`;
    const held = items.keep.find((r) => r.id === id);
    if (held) return `--also ${id}: cannot be selected (${held.reason}).`;
    if (!items.remove.some((r) => r.id === id))
      return `--also ${id}: not removable data of ${name}.`;
  }
  return undefined;
}

const previewWrite = Effect.fnUntraced(function* (input: z.infer<typeof selection>) {
  const ctx = yield* KbCtx;
  const holder = extensionNodeId(input.name);
  const row = (yield* ExtensionCatalog).find(
    (r) => r.name === input.name && r.shadowed === undefined,
  );
  const seedNodes = (yield* SessionSeed).nodes;
  if (row ? isKbOrigin(row.origin) : seedNodes.some((n) => n.id === holder))
    return yield* domainError("invalid_input", "Built-in extensions cannot be uninstalled.");
  const scope = input.scope ?? DEFAULT_EXTENSION_SCOPE;
  if (row?.origin.kind === "install" && row.origin.scope !== scope)
    return yield* domainError(
      "invalid_input",
      "Select the active installation with --scope " + row.origin.scope,
    );
  const storage = yield* ExtensionStorage;
  const installed =
    row?.origin.kind === "install" ||
    Object.hasOwn((yield* storage.read(ctx.root, scope)).lock.extensions, input.name);
  const snapshot = snapshotOf(ctx);
  const index = yield* KbIndexService;
  const items = removalPlan(index, seedNodes, input);
  if (
    !row &&
    !installed &&
    !index.stored.has(holder) &&
    items.remove.length + items.keep.length === 0
  )
    return yield* domainError("not_found", `No extension or data found for ${input.name}.`);
  const badAlso = badAlsoMessage(input.also, index.stored, items, input.name);
  if (badAlso !== undefined) return yield* domainError("invalid_input", badAlso);
  const at = yield* currentIso;
  const write = yield* syncDomain(() => removalWrite(index.stored, holder, items, index, at));
  const plan = buildPreviewPlan(items, write.deletes, index.stored, {
    installed,
    origin: row?.origin,
    source: row?.source,
  });
  const installation = yield* storage.fingerprint(ctx.root);
  const confirm = yield* trustDigest({
    root: ctx.root,
    name: input.name,
    scope,
    installation,
    plan,
    snapshot,
  });
  return { plan: { ...plan, confirm }, write, installation };
});

export const extensionRemovePreviewEffect = Effect.fn("extension.remove.preview")(function* (
  input: z.infer<typeof selection>,
) {
  return (yield* previewWrite(input)).plan;
});

export const extensionRemoveDeleteDef = {
  id: "extension.remove.delete",
  title: "Delete extension data and uninstall",
  description:
    "Confirm extension.remove.preview, back up the graph, delete the selected nodes and remove the selection.",
  mode: { kind: "write", outsideRoot: true, approval: "required" } as const,
  inputSchema: selection.extend({ confirm: z.string().min(1) }),
  outputSchema: extensionRemoveDef.outputSchema.extend({
    backup: storeBackupDef.outputSchema.shape.backup,
    restore: z.string(),
    plan: preview,
  }),
} satisfies ActionDefinition;

function removalWrite(
  stored: StoredGraph,
  holder: string,
  plan: ReturnType<typeof removalPlan>,
  index: KbIndex,
  at: string,
) {
  const graph = IndexedNodes.over(stored);
  const written: string[] = [];
  const deletes: string[] = [];
  const going = new Map(plan.remove.map(({ id }) => [id, undefined]));
  const refs = index.referrersOf(going.keys());
  for (const id of plan.lift)
    written.push(
      ...planNodeMove(graph, present(graph.get(id), "kept child"), { parent: null }, at),
    );
  for (const id of going.keys()) {
    const parent = graph.parentOf(id);
    if (parent !== undefined && going.has(parent)) continue;
    const removal = planRemoval(
      graph,
      id,
      { going, referrersOf: (target) => refs.get(target) ?? [] },
      at,
    );
    written.push(...removal.written);
    deletes.push(...removal.deletes);
  }
  const gone = new Set(deletes);
  const node = graph.get(holder);
  if (node && !gone.has(holder) && lockReleaseOf(node) && plan.keep.every((r) => r.id === holder)) {
    const props = { ...node.props };
    delete props[SYSTEM_IDS.extensionLockReleaseField];
    graph.put({ ...node, props, updatedAt: at });
    written.push(holder);
  }
  return { upserts: graph.upserts(written.filter((id) => !gone.has(id))), deletes };
}

export const extensionRemoveDeleteEffect = Effect.fn("extension.remove.delete")(function* (
  input: z.infer<typeof extensionRemoveDeleteDef.inputSchema>,
) {
  yield* requireLockCaller("delete");
  const ctx = yield* KbCtx;
  const roots = yield* KbRoots;
  const holder = extensionNodeId(input.name);
  const check = Effect.fnUntraced(function* () {
    const reviewed = yield* previewWrite(input);
    const { plan } = reviewed;
    if (input.confirm !== plan.confirm)
      return yield* domainError(
        "conflict",
        "The graph changed. Review the new preview before confirming.",
        { preview: plan },
      );
    return reviewed;
  });
  const { plan, installation } = yield* check();
  const { backup } = yield* storeBackupEffect();
  const restore = "kb store restore " + backup.id;
  const removes = new Set(plan.remove.map((r) => r.id));
  yield* roots.useBackup(backup, () =>
    withLockWriteGrant(
      { holder, removes },
      persistPlannedEffect(
        ctx,
        Effect.fnUntraced(function* () {
          return (yield* check()).write;
        }),
        { systemWrites: "system" },
      ),
    ),
  );
  const removed = yield* extensionRemoveEffect({ ...input, installation }).pipe(
    Effect.mapError((error) =>
      domainError(
        error.code,
        `Data removal finished but uninstall failed. Check the selection before retrying or run ${restore}. ${error.message}`,
        { backup, restore },
      ),
    ),
  );
  const kept = removed.locks?.protected;
  const here = (id: string) => ctx.index.stored.has(id);
  const locks = !kept
    ? removed.locks
    : plan.facts.retainedLocks
      ? { protected: { ...kept, tags: kept.tags.filter(here), fields: kept.fields.filter(here) } }
      : undefined;
  return { ...removed, locks, plan, backup, restore };
});
