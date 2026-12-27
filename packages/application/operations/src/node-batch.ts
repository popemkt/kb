/**
 * `node.batch`: several node writes and field and tag definitions as
 * one transaction (DESIGN.md → Batches of writes). Each call is planned by
 * its action's own planner over one working state (`StoreState`), which
 * takes each call's writes before the next is planned, and the whole is
 * committed once.
 */
import { Effect, Predicate } from "effect";
import { z } from "zod";
import {
  type ActionDefinition,
  type CaptureTarget,
  KbCtx,
  type KbStore,
  NodeUpdateInputSchema,
} from "@kb/contracts";
import {
  currentIso,
  domainError,
  freshId,
  IndexedNodes,
  planNodeAdd,
  StoreState,
  syncDomain,
  type DomainError,
  type KbNode,
  type NodeId,
  present,
  type StoredGraph,
} from "@kb/model";
import type { NodeIndex } from "@kb/query";
import {
  fieldDefineDef,
  fieldDefinitionInput,
  fieldsNamed,
  forcedBy,
  nodeAddDef,
  nodeDeleteDef,
  nodeUpdateDef,
  planMissingFields,
  planNodeDelete,
  planNodeUpdate,
  referrersIn,
  type RemovalReads,
  tagDefineDef,
  tagDefinitionInput,
} from "./actions.ts";
import { nodePutBackDef, planPutBack } from "./node-put-back.ts";
import { persistPlannedEffect, type PlannedWrite } from "./session.ts";
import { nodeRestoreDef, planRestore } from "./trash.ts";

/**
 * One call of a batch: a part's own input, read by its own schema, less
 * `force`, which the batch states once. An add names its parent, since a
 * batch decides every place itself.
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
    "its parent (null for the top level). All or nothing; returns each call's node id in order.",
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
  }),
} satisfies ActionDefinition;

type NodeBatchInput = z.infer<typeof nodeBatchDef.inputSchema>;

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

/**
 * One call planned over `stored`, by its action's own planner: its node, and
 * what it writes. `reads` finds the node a call edits or deletes, and who
 * refers to it by then.
 */
const planCall = Effect.fn("node.batch.call")(function* (
  stored: StoredGraph,
  reads: RemovalReads,
  call: BatchCall,
  at: string,
  given: NodeId | undefined,
): Effect.fn.Return<{ id: NodeId; write: PlannedWrite }, DomainError, CaptureTarget> {
  if (call.action === "node.update") {
    const write = yield* planNodeUpdate(stored, call.input, at, reads.nodeOf);
    return { id: call.input.id, write };
  }
  if (call.action === "node.delete") {
    const write = yield* planNodeDelete(stored, call.input, reads, at);
    return { id: call.input.id, write };
  }
  if (call.action === "node.restore") {
    return { id: call.input.id, write: yield* planRestore(stored, call.input, at) };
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
      ? yield* planMissingFields(graph, call.input.createFields, fieldsNamed(input.props), at)
      : [];
  const { written } = yield* syncDomain(() =>
    planNodeAdd(graph, { ...input, parent: input.parent ?? undefined }, id, at),
  );
  const upserts = [...defined, ...written].flatMap((w) => graph.get(w) ?? []);
  return { id, write: { upserts, deletes: [] } };
});

/**
 * The plan of `node.batch` over what `graph` stores, checked but not stored:
 * each call planned in order over what the calls before it left, and the
 * transaction that takes the stored nodes to the last of them.
 */
const planNodeBatch = Effect.fn("node.batch.plan")(function* (
  input: NodeBatchInput,
  graph: NodeIndex,
): Effect.fn.Return<PlannedWrite & { readonly ids: NodeId[] }, DomainError, CaptureTarget> {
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
  const ids: NodeId[] = [];
  const touched = new Set<NodeId>();
  const putBack: KbNode[] = [];
  // Judged on what the calls before it left, as the same calls one by one are.
  const reads: RemovalReads = { nodeOf, referrersOf: referrersIn(graph, nodeOf, touched) };
  for (const [index, call] of input.calls.entries()) {
    const { id, write } = yield* planCall(working, reads, call, at, input.ids?.[index]).pipe(
      Effect.mapError(atCall(index)),
    );
    ids.push(id);
    for (const node of write.upserts) touched.add(node.id);
    for (const gone of write.deletes) touched.add(gone);
    if (write.putBack !== undefined) putBack.push(...write.putBack);
    working.apply({ upserts: [...write.upserts], deletes: [...write.deletes] });
  }
  const upserts = [...touched].flatMap((id) => working.get(id) ?? []);
  const deletes = [...touched].filter((id) => !working.has(id) && graph.getNode(id) !== undefined);
  return { ids, upserts, deletes, putBack };
});

/**
 * `node.batch`: its plan over the session's stored nodes, committed once on
 * the state it was planned from (`persistPlannedEffect`): one integrity
 * check, one approval and guard decision, one transaction-log entry, one
 * undo step. Any failure, in any call, writes nothing.
 */
export const nodeBatchEffect = Effect.fn("node.batch")(function* (
  input: NodeBatchInput,
): Effect.fn.Return<
  z.infer<typeof nodeBatchDef.outputSchema>,
  DomainError,
  KbCtx | KbStore | CaptureTarget
> {
  const ctx = yield* KbCtx;
  const planned = yield* persistPlannedEffect(
    ctx,
    () => planNodeBatch(input, ctx.index),
    forcedBy(input),
  );
  return { ids: planned?.ids ?? [] };
});
