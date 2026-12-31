/**
 * `node.batch`: several node writes and field and tag definitions as
 * one transaction (DESIGN.md → Batches of writes). Each call is planned by
 * its action's own planner over one working state (`StoreState`), which
 * takes each call's writes, and what a commit of it alone would say of them,
 * before the next is planned, and the whole is committed once.
 */
import { Effect, Predicate } from "effect";
import { z } from "zod";
import { type ActionDefinition, KbCtx, type KbStore, NodeUpdateInputSchema } from "@kb/contracts";
import {
  changedFields,
  currentIso,
  domainError,
  freshId,
  IndexedNodes,
  planNodeAdd,
  provenancesOf,
  splitProvenance,
  StoreState,
  syncDomain,
  TRASH_FIELDS,
  withProvenances,
  type DomainError,
  type KbNode,
  type NodeId,
  present,
  type StoredGraph,
  type TagRules,
  type StoreTx,
} from "@kb/model";
import type { NodeIndex } from "@kb/query";
import {
  fieldDefineDef,
  fieldDefinitionInput,
  fieldsNamed,
  forcedBy,
  goingIn,
  nodeAddDef,
  nodeDeleteDef,
  nodeUpdateDef,
  planMissingFields,
  planNodeDelete,
  planNodeUpdate,
  referrersIn,
  RemovedSchema,
  type RemovalReads,
  tagDefineDef,
  tagDefinitionInput,
} from "./actions.ts";
import { nodePutBackDef, planPutBack } from "./node-put-back.ts";
import { persistPlannedEffect, type PlannedWrite } from "./session.ts";
import { nodeRestoreDef, noPlaceBack, planRestore } from "./trash.ts";

/**
 * One call of a batch: a part's own input, read by its own schema, less
 * `force`, which the batch states once. An add names its parent, since a
 * batch decides every place itself; a restore says one where it has no place
 * to go back to.
 */
const BatchCallSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("node.add"),
    input: nodeAddDef.inputSchema.omit({ force: true }).extend({
      parent: z.string().nullable().describe("the node it goes under; null for the top level"),
    }),
  }),
  z.object({
    action: z.literal("node.update"),
    input: NodeUpdateInputSchema.omit({ force: true }),
  }),
  z.object({
    action: z.literal("node.delete"),
    input: nodeDeleteDef.inputSchema.omit({ force: true }),
  }),
  z.object({
    action: z.literal("node.restore"),
    input: nodeRestoreDef.inputSchema.omit({ force: true }),
  }),
  z.object({
    action: z.literal("node.putBack"),
    input: nodePutBackDef.inputSchema.omit({ force: true }),
  }),
  z.object({
    action: z.literal("field.define"),
    input: fieldDefineDef.inputSchema.extend({
      id: z.string().min(1).describe("the field id later calls can reference"),
    }),
  }),
  z.object({
    action: z.literal("tag.define"),
    input: tagDefineDef.inputSchema.extend({
      id: z.string().min(1).describe("the tag id later calls can reference"),
    }),
  }),
]);

type BatchCall = z.infer<typeof BatchCallSchema>;

export const nodeBatchDef = {
  id: "node.batch",
  title: "Batch node writes",
  description:
    "Run node.add, node.update, node.delete, node.restore, node.putBack, field.define and " +
    "tag.define calls as one transaction: each call " +
    "is {action, input} with that action's own input (less force); each is planned over " +
    "what the calls before it wrote, so a later call sees an earlier one. A node.add names " +
    "its parent (null for the top level), and a node.restore of a node with no place to go back " +
    "to names one in to. All or nothing; returns each call's node id in order, and what became " +
    "of each node a node.delete named (removed).",
  mode: { kind: "write" } as const,
  mints: "ids",
  // Every call is a batch of these: a guard on any of them governs it too,
  // by that part's own mode.
  batchOf: [
    nodeAddDef.id,
    nodeUpdateDef.id,
    nodeDeleteDef.id,
    nodeRestoreDef.id,
    nodePutBackDef.id,
    fieldDefineDef.id,
    tagDefineDef.id,
  ],
  inputSchema: z.object({
    calls: z.array(BatchCallSchema).min(1),
    ids: z
      .array(z.string())
      .optional()
      .describe(
        "one id per call in call order: the id a node.add with none of its own is created with, minted if omitted",
      ),
    /** Bypass sys.* write-guard (browse yes / break no), for the whole commit. */
    force: z.boolean().optional(),
  }),
  outputSchema: z.object({
    /** Each call's node, in call order: the node added, updated, deleted, restored or put back. */
    ids: z.array(z.string()),
    /** What each `node.delete` among the calls answers, in call order. */
    removed: z.array(RemovedSchema),
  }),
} satisfies ActionDefinition;

type NodeBatchInput = z.infer<typeof nodeBatchDef.inputSchema>;
type BatchAnswer = z.infer<typeof nodeBatchDef.outputSchema>;
/** One call planned: its node, what it writes, and what became of the node when it takes it away. */
interface PlannedCall {
  readonly outcome?: z.infer<typeof RemovedSchema>["outcome"];
  readonly id: NodeId;
  readonly write: PlannedWrite;
}

/**
 * A failure that says which call it belongs to: in its message, for the
 * agent that wrote the batch, and as data beside the call's own `reason`,
 * which is what a person reads (`failureText`), who wrote no calls.
 */
const atCall =
  (index: number) =>
  (err: DomainError): DomainError =>
    domainError(err.code, `call ${index}: ${err.message}`, {
      call: index,
      reason: err.message,
      ...(Predicate.isObject(err.details) ? err.details : {}),
    });

/** What an adding call adds, as `node.add` takes it: a definition by its action's own planner. */
function addInputOf(
  stored: StoredGraph,
  call: Extract<BatchCall, { action: "node.add" | "field.define" | "tag.define" }>,
) {
  if (call.action === "field.define") return fieldDefinitionInput(stored, call.input);
  if (call.action === "tag.define") return tagDefinitionInput(stored, call.input);
  return Effect.succeed(call.input);
}

/** The deletes that follow one another from call `index` on: what they take, they take together. */
function deletesFrom(calls: readonly BatchCall[], index: number) {
  const run: z.infer<typeof nodeDeleteDef.inputSchema>[] = [];
  for (let at = index; ; at += 1) {
    const call = calls[at];
    if (call?.action !== "node.delete") return run;
    run.push(call.input);
  }
}

/**
 * One call planned over `stored`, by its action's own planner: its node, what
 * it writes, and what became of a node it deletes. `reads` finds the node a
 * call edits or deletes, and who refers to it by then.
 */
const planCall = Effect.fn("node.batch.call")(function* (
  stored: StoredGraph,
  reads: RemovalReads & { rules: TagRules },
  call: BatchCall,
  at: string,
  given: NodeId | undefined,
): Effect.fn.Return<PlannedCall, DomainError> {
  const { rules } = reads;
  if (call.action === "node.update") {
    const write = yield* planNodeUpdate(stored, call.input, at, reads.nodeOf, rules);
    return { id: call.input.id, write };
  }
  if (call.action === "node.delete") {
    const { outcome, ...write } = yield* planNodeDelete(stored, call.input, reads, at);
    return { id: call.input.id, write, outcome };
  }
  if (call.action === "node.restore") {
    const { id } = call.input;
    const write = yield* planRestore(stored, call.input, at);
    return write === null ? yield* noPlaceBack(stored, id) : { id, write };
  }
  if (call.action === "node.putBack") {
    const [top] = call.input.nodes;
    return {
      id: present(top, "putting back names a node").id,
      write: yield* planPutBack(stored, call.input, at),
    };
  }
  const input = yield* addInputOf(stored, call);
  const id = input.id ?? given ?? (yield* freshId);
  const graph = IndexedNodes.over(stored);
  const defined =
    call.action === "node.add"
      ? yield* planMissingFields(
          graph,
          call.input.createFields,
          fieldsNamed(input.props),
          at,
          rules,
        )
      : [];
  const { written } = yield* syncDomain(() =>
    planNodeAdd(graph, { ...input, parent: input.parent ?? undefined }, id, at, rules),
  );
  return { id, write: { upserts: graph.upserts([...defined, ...written]), deletes: [] } };
});

/** What the callers have in the fields that say where a node was, of each node the commit says something of. */
type Wrote = Map<NodeId, KbNode["props"]>;

/**
 * Lay `tx`, what one call writes, over `working` as a commit of it alone would
 * leave it. That says where a node was as it goes into Trash or comes out
 * (`provenancesOf`), and the next call reads it. It stays the commit's to say,
 * so `wrote` keeps what the callers have there instead.
 */
const takeCall = Effect.fnUntraced(function* (working: StoreState, wrote: Wrote, tx: StoreTx) {
  for (const node of tx.upserts) {
    const held = wrote.get(node.id);
    if (held === undefined) continue;
    const byHand = changedFields(working.get(node.id), node)
      .filter((field) => TRASH_FIELDS.includes(field))
      .map((field) => [field, node.props[field] ?? []] as const);
    wrote.set(node.id, { ...held, ...Object.fromEntries(byHand) });
  }
  for (const gone of tx.deletes) wrote.delete(gone);
  const says = yield* provenancesOf(tx, working);
  working.apply(tx);
  if (says.size === 0) return;
  for (const id of says.keys()) if (!wrote.has(id)) wrote.set(id, saidBy(working, id));
  working.apply(withProvenances({ upserts: [], deletes: [] }, working, says));
});

/** What `id` says in `working` of where it was. */
const saidBy = (working: StoreState, id: NodeId): KbNode["props"] =>
  splitProvenance(working.get(id)?.props ?? {}).was;

/**
 * The plan of `node.batch` over what `graph` stores, checked but not stored:
 * each call planned in order over what the calls before it left, the
 * transaction that takes the stored nodes to the last of them as the callers
 * wrote it, and what the commit says beside it.
 */
const planNodeBatch = Effect.fn("node.batch.plan")(function* (
  input: NodeBatchInput,
  graph: NodeIndex,
  rules: TagRules,
): Effect.fn.Return<PlannedWrite & { readonly answer: BatchAnswer }, DomainError> {
  const at = yield* currentIso;
  if (input.ids !== undefined && input.ids.length !== input.calls.length) {
    return yield* domainError(
      "invalid_input",
      `expected ${input.calls.length} batch ids, got ${input.ids.length}`,
    );
  }
  const working = StoreState.of(graph.stored.values());
  // A virtual node is not among the stored ones. A call finds it all the
  // same, as its action alone does, and whether it may be written is the
  // commit's to say.
  const nodeOf = (id: NodeId) =>
    working.get(id) ?? (graph.isVirtual(id) ? graph.getNode(id) : undefined);
  const answer: BatchAnswer = { ids: [], removed: [] };
  const touched = new Set<NodeId>();
  const putBack: KbNode[] = [];
  // Each delete is judged on what the calls before it left, together with those right after it.
  const deleted = input.calls.flatMap((call) =>
    call.action === "node.delete" ? [call.input.id] : [],
  );
  const referrersOf = referrersIn(graph, deleted, nodeOf, touched);
  let going = yield* goingIn([]);
  const wrote: Wrote = new Map();
  for (const [index, call] of input.calls.entries()) {
    if (call.action !== "node.delete" || !going.has(call.input.id))
      going = yield* goingIn(deletesFrom(input.calls, index));
    const reads = { nodeOf, going, referrersOf, rules };
    const { id, write, outcome } = yield* planCall(
      working,
      reads,
      call,
      at,
      input.ids?.[index],
    ).pipe(Effect.mapError(atCall(index)));
    answer.ids.push(id);
    if (outcome !== undefined) answer.removed.push({ id, outcome });
    going.delete(id);
    for (const node of write.upserts) touched.add(node.id);
    for (const gone of write.deletes) touched.add(gone);
    if (write.putBack !== undefined) putBack.push(...write.putBack);
    yield* takeCall(working, wrote, {
      upserts: [...write.upserts],
      deletes: [...write.deletes],
    });
  }
  const left: StoreTx = {
    upserts: [...touched].flatMap((id) => working.get(id) ?? []),
    deletes: [...touched].filter((id) => !working.has(id) && graph.getNode(id) !== undefined),
  };
  const theirs = new Map([...wrote].filter(([id]) => touched.has(id)));
  const says = new Map([...wrote.keys()].map((id) => [id, saidBy(working, id)]));
  return { answer, ...withProvenances(left, graph.stored, theirs), putBack, says };
});

/**
 * `node.batch`: its plan over the session's stored nodes, committed once on
 * the state it was planned from (`persistPlannedEffect`): one integrity
 * check, one approval and guard decision, one transaction-log entry, one
 * undo step. Any failure, in any call, writes nothing.
 */
export const nodeBatchEffect = Effect.fn("node.batch")(function* (
  input: NodeBatchInput,
): Effect.fn.Return<BatchAnswer, DomainError, KbCtx | KbStore> {
  const ctx = yield* KbCtx;
  const planned = yield* persistPlannedEffect(
    ctx,
    () => planNodeBatch(input, ctx.index, ctx.rules),
    forcedBy(input),
  );
  return present(planned, "a batch has a call").answer;
});
