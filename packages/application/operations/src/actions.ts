import { Effect, Schema } from "effect";
import { z } from "zod";
import {
  type ActionDefinition,
  type CaptureTarget,
  type KbContext,
  CurrentCall,
  type RunningCall,
  hasPerson,
  KbCtx,
  type KbStore,
  CreateFieldsSchema,
  type Place,
  RestoredSchema,
  sayingRestored,
  NodeUpdateInputSchema,
  PropInputSchema,
  PropValueSchema as StoredValueSchema,
  SavedQueries,
  viaWithin,
  requireNode,
} from "@kb/contracts";
import {
  ResolveError,
  TEXT_CHANGED,
  ActorSchema,
  PersonRefSchema,
  SYSTEM_IDS,
  creationOf,
  currentIso,
  domainError,
  fieldsInOrder,
  freshId,
  IndexedNodes,
  isUnder,
  isEmptyRow,
  resolveFieldIn,
  resolveTagIn,
  type DomainError,
  type KbNode,
  type NodeId,
  own,
  present,
  syncDomain,
  planNodeAdd,
  planNodeMove,
  planRemoval,
  type Keeps,
  type Removal,
  isSysPrefixed,
  type NodeGraph,
  type StoredGraph,
  type TagRules,
  projectPropEdits,
  nodeTitleOf,
  PropValueSchema,
  trashRootOf,
} from "@kb/model";
import { persistPlannedEffect, type PersistOptions } from "./session.ts";
import type { AdmitAdd } from "./node-add-matching.ts";
import { InTrashSchema, sayingInTrash } from "./in-trash.ts";
import { namedPlace, placeOf } from "./place.ts";
import { datalogRows, trashedAmong, type NodeIndex, type QueryEngineService } from "@kb/query";

type KbWriteEnv = KbCtx | KbStore;
/** A write that may place a node where captures go. */
type KbCaptureEnv = KbWriteEnv | CaptureTarget;

export const nodeAddDef = {
  id: "node.add",
  title: "Add node",
  description:
    "Create a node with optional props, parent, position (index in its sibling group; the end when omitted), and tags. An omitted parent puts it where captures go, the capture target (today's node while days is on and its captures setting says today); pass parent: null for the top level. matching names a query node: the node also gets the tags and values its conditions require and goes under the parent a child-of names, and nothing is added when the query would still not answer it (a choice between values, a text it does not hold).",
  mode: { kind: "write" } as const,
  targets: ["parent"],
  mints: "id",
  places: "parent",
  inputSchema: z.object({
    text: z.string(),
    props: z.array(PropInputSchema).optional(),
    parent: z
      .string()
      .nullable()
      .optional()
      .describe(
        "the node it goes under; null for the top level; omitted, the capture target (today's node while days is on)",
      ),
    position: z.number().int().nonnegative().optional(),
    tags: z.array(z.string()).optional(),
    matching: z
      .string()
      .optional()
      .describe(
        "a query node's id: the node gets what its conditions require (DESIGN.md → What a match requires)",
      ),
    id: z.string().optional(),
    createFields: CreateFieldsSchema,
    /** Bypass sys.* write-guard (browse yes / break no). */
    force: z.boolean().optional(),
  }),
  outputSchema: z.object({
    id: z.string(),
    node: z.record(z.string(), z.unknown()),
    restored: RestoredSchema,
    inTrash: InTrashSchema,
  }),
} satisfies ActionDefinition;

export const nodeUpdateDef = {
  id: "node.update",
  title: "Update node",
  description: "Edit text, set/unset props, or move a node",
  mode: { kind: "write" } as const,
  targets: ["id", "parent"],
  // "Rename this": a call made in a tab session may leave out the node it edits.
  context: { id: "focused" },
  inputSchema: NodeUpdateInputSchema,
  outputSchema: z.object({
    id: z.string(),
    node: z.record(z.string(), z.unknown()),
  }),
} satisfies ActionDefinition;

/** What a row was made with, as whoever made it says it (`Made`), with any value a store holds. */
const MadeSchema = z.object({
  text: z.string().optional(),
  props: z.array(z.object({ field: z.string(), value: StoredValueSchema })).optional(),
});

/** What became of a node a write takes away, as every action that takes one says it. */
export const RemovedSchema = z.object({
  id: z.string(),
  outcome: z
    .enum(["trashed", "deleted", "absent", "kept"])
    .describe(
      "trashed: it is in Trash, now or already; deleted: it is gone for good, as it held nothing or Trash is off; absent: there was no such node; kept: the condition did not hold",
    ),
});

/**
 * Deleting is its own action, not a flag on `node.update`: it is the one
 * write whose loss a person cannot see in the node that remains, so it is
 * the write a caller (a guard, a person reading a tool list) most
 * needs to name on its own.
 */
export const nodeDeleteDef = {
  id: "node.delete",
  title: "Delete node",
  description:
    "Move a node, with everything under it, to Trash. It can be restored with node_restore. In a store whose Trash is off it is deleted for good; the answer's outcome says which.",
  mode: { kind: "write" } as const,
  targets: ["id"],
  inputSchema: z.object({
    id: z.string(),
    when: z
      .literal("empty")
      .optional()
      .describe("Keep the row if it is no longer empty when saved."),
    made: MadeSchema.optional().describe(
      "the text and values a person made this row with, and now takes back: a row that holds only those is deleted, not kept in Trash. It counts only from a person",
    ),
    /** Bypass sys.* write-guard (browse yes / break no). */
    force: z.boolean().optional(),
  }),
  outputSchema: RemovedSchema,
} satisfies ActionDefinition;

/**
 * Merging one node into another is one write, so it commits as one
 * transaction: the other takes its text after its own and its children
 * after its own, ranked there as a placement is (`placedRank`), and it is
 * removed as a delete removes it. Made as the update and the delete it is
 * (`batchOf`), so a guard on either governs it; and whole, so the commit takes
 * or refuses all of it, never the text without the children.
 */
export const nodeMergeDef = {
  id: "node.merge",
  title: "Merge node",
  description:
    "Merge a node into another: its text is appended to the other's, its children follow the other's, and it is removed as node.delete removes it, in one transaction. What it still holds, or is referred to by, keeps it in Trash with its own text; removed says what became of it",
  mode: { kind: "write" } as const,
  targets: ["id", "into"],
  batchOf: [nodeUpdateDef.id, nodeDeleteDef.id],
  inputSchema: z.object({
    id: z.string(),
    into: z.string(),
    /** Bypass sys.* write-guard (browse yes / break no). */
    force: z.boolean().optional(),
  }),
  outputSchema: z.object({
    /** The node that took the other in. */
    id: z.string(),
    node: z.record(z.string(), z.unknown()),
    removed: RemovedSchema,
  }),
} satisfies ActionDefinition;

export const nodeGetDef = {
  id: "node.get",
  title: "Get node",
  description:
    "Pull a node subtree to depth N. Of a node in Trash, inTrash says which node went there (it, or one it is under), when and from where",
  mode: { kind: "read" } as const,
  inputSchema: z.object({
    id: z.string(),
    depth: z.number().int().nonnegative().default(1),
  }),
  outputSchema: z.object({
    node: z.unknown(),
    inTrash: InTrashSchema,
  }),
} satisfies ActionDefinition;

export const fieldDefineDef = {
  id: "field.define",
  title: "Define field",
  description: "Mint a field node (typed sys.field)",
  mode: { kind: "write" } as const,
  mints: "id",
  inputSchema: z.object({
    name: z.string(),
    id: z.string().optional(),
  }),
  outputSchema: z.object({ id: z.string() }),
} satisfies ActionDefinition;

export const tagDefineDef = {
  id: "tag.define",
  title: "Define tag",
  description:
    "Mint a tag node (typed sys.tag) with optional templated fields, and the tags it extends",
  mode: { kind: "write" } as const,
  mints: "id",
  inputSchema: z.object({
    name: z.string(),
    id: z.string().optional(),
    fields: z.array(z.string()).optional(),
    /** The tags it extends (`sys.f.extends`), by name or id, in order. */
    extends: z.array(z.string()).optional(),
  }),
  outputSchema: z.object({ id: z.string() }),
} satisfies ActionDefinition;

/** The nodes in Trash that an answer's rows name, by {@link sayingTrashed}. */
const TrashedSchema = z
  .array(z.string())
  .optional()
  .describe("the ids among these rows of nodes in Trash; absent when there are none");

/** Which of the nodes `rows` name are in Trash, as an answer says it. */
function sayingTrashed(index: NodeIndex, rows: readonly unknown[]): { trashed?: NodeId[] } {
  const trashed = trashedAmong(index, rows);
  return trashed.length === 0 ? {} : { trashed };
}

export const graphQueryDef = {
  id: "graph.query",
  title: "Query graph",
  description:
    "Run a raw EDN datalog query → JSON rows. It leaves nothing out: trashed lists the ids among them of nodes in Trash",
  mode: { kind: "read" } as const,
  inputSchema: z.object({
    query: z.string(),
    inputs: z.array(z.unknown()).optional(),
    shown: z.boolean().optional().describe("Leave out what is in Trash"),
  }),
  outputSchema: z.object({
    rows: z.unknown(),
    trashed: TrashedSchema,
  }),
} satisfies ActionDefinition;

export const graphRunDef = {
  id: "graph.run",
  title: "Run saved query",
  description: "Execute a saved query from .kb/queries/<name>.edn",
  mode: { kind: "read" } as const,
  inputSchema: z.object({
    name: z.string(),
    inputs: z.array(z.unknown()).optional(),
  }),
  outputSchema: z.object({
    name: z.string(),
    query: z.string(),
    rows: z.unknown(),
  }),
} satisfies ActionDefinition;

export const graphSearchDef = {
  id: "graph.search",
  title: "Search nodes",
  description:
    "Case-insensitive substring search over node text and title (id + title rows; a title is the node's tag's template over its fields, else its text)",
  mode: { kind: "read" } as const,
  inputSchema: z.object({
    text: z.string(),
    limit: z.number().int().nonnegative().optional(),
    trashed: z.boolean().optional().describe("Also find what is in Trash"),
  }),
  outputSchema: z.object({
    rows: z.array(z.tuple([z.string(), z.string()])),
    trashed: TrashedSchema,
  }),
} satisfies ActionDefinition;

/** The most changes one `graph.changes` answer reads; a caller pages on from `through`. */
const GRAPH_CHANGES_MAX = 500;
/** The most fields one `graph.changes` call asks the written values of. */
const GRAPH_CHANGES_FIELDS = 32;
/** The most recorded ops one `graph.changes` answer decodes (TxPage.maxBytes). */
const GRAPH_CHANGES_BYTES = 4 * 1024 * 1024;

const ChangeSchema = Schema.Struct({
  rev: Schema.Finite,
  at: Schema.String,
  actor: Schema.optionalKey(ActorSchema),
  person: Schema.optionalKey(PersonRefSchema),
  session: Schema.optionalKey(Schema.String),
  via: Schema.optionalKey(Schema.String),
  wrote: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      text: Schema.String,
      tags: Schema.Array(Schema.String),
      /** The values the write gave each field the caller named, those the node holds. */
      props: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(PropValueSchema))),
    }),
  ),
  deleted: Schema.Array(Schema.String),
});

export const graphChangesDef = {
  id: "graph.changes",
  title: "Changes since",
  description:
    "The transactions committed after rev `since`, oldest first, one page at a time: when, who made each (actor, the person behind it, tab session, the caller's via label) and which nodes it wrote or deleted. `viaPrefix` keeps the ones whose via is that label or one of its parts. `fields` names field ids whose values each written node is answered with, as that transaction wrote them. Read on from `through` while it is below `head`. `complete` is false when the log no longer reaches back to `since`.",
  mode: { kind: "read" } as const,
  inputSchema: z.object({
    since: z.number().int().nonnegative(),
    viaPrefix: z.string().min(1).optional(),
    limit: z.number().int().positive().max(GRAPH_CHANGES_MAX).optional(),
    fields: z.array(z.string().min(1)).max(GRAPH_CHANGES_FIELDS).optional(),
  }),
  outputSchema: Schema.toStandardSchemaV1(
    Schema.toStandardJSONSchemaV1(
      Schema.Struct({
        head: Schema.Finite,
        through: Schema.Finite,
        complete: Schema.Boolean,
        changes: Schema.Array(ChangeSchema),
      }),
    ),
  ),
} satisfies ActionDefinition;

function nodeById(ctx: KbContext<NodeIndex>, id: NodeId): KbNode | undefined {
  return ctx.index.getNode(id);
}

/**
 * `planned`, a node this session just committed, as the commit left it: with
 * the rank it settled, and what it says of a node that went into Trash or
 * out of it.
 */
function asLeft(ctx: KbContext<NodeIndex>, planned: KbNode): KbNode {
  return nodeById(ctx, planned.id) ?? planned;
}

function cloneNode(n: KbNode): KbNode {
  return {
    ...n,
    props: Object.fromEntries(
      Object.entries(n.props).map(([k, v]) => [k, v.map((x) => ({ ...x }))]),
    ),
    children: [...n.children],
  };
}

/** What `node` holds, its fields in the order fields are listed in (`fieldsInOrder`). */
function propsInOrder(ctx: KbContext<NodeIndex>, node: KbNode): KbNode["props"] {
  return Object.fromEntries(
    fieldsInOrder(node, (id) => nodeById(ctx, id)).flatMap((field) => {
      const values = node.props[field];
      return values === undefined ? [] : [[field, values]];
    }),
  );
}

/** Prefer structured pull from our nodes map for reliable ordered depth. */
function pullSubtree(ctx: KbContext<NodeIndex>, id: NodeId, depth: number): unknown {
  const node = nodeById(ctx, id);
  if (!node) return null;

  const walk = (n: KbNode, d: number): Record<string, unknown> => {
    const nodeOf = (nodeId: NodeId) => nodeById(ctx, nodeId);

    const base: Record<string, unknown> = {
      id: n.id,
      text: n.text,
      props: propsInOrder(ctx, n),
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
    };
    for (const part of ctx.rules.held) {
      const data = part.on(n, nodeOf);
      if (data !== undefined) base[part.name] = data;
    }
    if (d <= 0) return base;
    base.children = n.children.map((cid) => {
      const child = nodeById(ctx, cid);
      if (!child) return { id: cid, missing: true };
      return walk(child, d - 1);
    });
    return base;
  };
  return walk(node, depth);
}

/** `node.add`'s input with its place decided: under `parent`, or the top level for null. */
type PlacedAddInput = Omit<z.infer<typeof nodeAddDef.inputSchema>, "parent"> & {
  readonly parent: NodeId | null;
};

/**
 * {@link planNodeAdd} over `stored`, at a decided place, after
 * what the place needs `made` (a capture target's day, say), so both land in
 * one transaction. `nodeAddEffect` persists what it plans; a caller whose
 * write must land with another (a canvas card and its node) hands the
 * upserts to that write instead, so the two commit as one transaction.
 */
const planNodeAddEffect = Effect.fn("node.add.plan")(function* (
  stored: StoredGraph,
  input: PlacedAddInput,
  made: readonly KbNode[],
  rules: TagRules,
): Effect.fn.Return<
  { id: string; node: KbNode; upserts: KbNode[]; graph: IndexedNodes },
  DomainError
> {
  const at = yield* currentIso;
  const id = input.id ?? (yield* freshId);
  const graph = IndexedNodes.over(stored, made);
  const defined = yield* planMissingFields(
    graph,
    input.createFields,
    fieldsNamed(input.props),
    at,
    rules,
  );
  const { node, written } = yield* syncDomain(() =>
    planNodeAdd(graph, { ...input, parent: input.parent ?? undefined }, id, at, rules),
  );
  return { id, node, upserts: graph.upserts([...defined, ...written]), graph };
});

/** What one add answers: its node, what a place kb chose for it took out of Trash, and how one a caller named is there. */
type Added = { id: string; node: KbNode } & ReturnType<typeof sayingRestored> &
  ReturnType<typeof sayingInTrash>;

/**
 * One add at the place `placeIn` answers over the graph it is planned from,
 * committed on that state (`persistPlannedEffect`): a place made for it, a
 * day say, is planned again over what another writer made meanwhile, never
 * written over it. The node is asked for as planned (`admit`), before any of
 * it is written.
 */
const commitAddEffect = Effect.fn("node.add.commit")(function* <R>(
  input: Omit<z.infer<typeof nodeAddDef.inputSchema>, "parent">,
  placeIn: (stored: StoredGraph, rules: TagRules) => Effect.Effect<Place, DomainError, R>,
  admit: AdmitAdd = () => Effect.void,
): Effect.fn.Return<Added, DomainError, KbWriteEnv | R> {
  const ctx = yield* KbCtx;
  const id = input.id ?? (yield* freshId);
  const plan = Effect.fn("node.add.placed")(function* (stored: StoredGraph) {
    const place = yield* placeIn(stored, ctx.rules);
    const placed = { ...input, id, parent: place.parent };
    const { graph, ...add } = yield* planNodeAddEffect(stored, placed, place.upserts, ctx.rules);
    yield* admit(add.node, graph);
    return { ...add, deletes: [], place };
  });
  const planned = yield* persistPlannedEffect(ctx, plan, forcedBy(input));
  const { node, place } = present(planned, "an add always writes");
  return {
    id,
    node: asLeft(ctx, node),
    ...sayingRestored(place),
    ...sayingInTrash(ctx.index.stored, id),
  };
});

/** `node.add`: one node at the place its input names ({@link placeOf}), the capture target's when it names none. */
export const nodeAddEffect = Effect.fn("node.add")(function* (
  asked: z.infer<typeof nodeAddDef.inputSchema>,
): Effect.fn.Return<Added, DomainError, KbCaptureEnv> {
  // The query's reading loads with the first matching add, so a `kb add` that
  // matches nothing parses no EDN (harness/cli-closure-budgets.json).
  const { matching } = asked;
  const { input, admit } =
    matching === undefined
      ? { input: asked, admit: undefined }
      : yield* Effect.promise(() => import("./node-add-matching.ts")).pipe(
          Effect.flatMap(({ withMatchingEffect }) => withMatchingEffect(asked, matching)),
        );
  return yield* commitAddEffect(
    input,
    (stored, rules) => placeOf(input.parent, stored, rules),
    admit,
  );
});

/**
 * How a node action's commit meets the system-write rule, which the commit
 * owns (`persistEffect`): checked, unless the owner set `force`.
 */
export function forcedBy(input: { readonly force?: boolean | undefined }): PersistOptions {
  return input.force === true ? { systemWrites: "forced" } : {};
}

/** What a node write plans over the nodes it reads: the nodes it upserts and the ids it deletes. */
export interface PlannedNodeWrite {
  readonly upserts: KbNode[];
  readonly deletes: NodeId[];
}

/** How a removal reads the graph it is planned over, beside the stored nodes themselves. */
export interface RemovalReads extends Keeps {
  /** The node that goes: a virtual one is found too, for the commit to refuse. */
  readonly nodeOf: (id: NodeId) => KbNode | undefined;
}

/**
 * The nodes `deletes` take together ({@link Keeps}). What each was `made` with
 * counts only with a person behind the call: from an agent it would be a way
 * to delete for good.
 */
export const goingIn = Effect.fnUntraced(function* (
  deletes: Iterable<z.infer<typeof nodeDeleteDef.inputSchema>>,
) {
  const call = yield* CurrentCall;
  const counts = call !== null && hasPerson(call.invocation);
  return new Map([...deletes].map(({ id, made }) => [id, counts ? made : undefined] as const));
});

/**
 * Who refers to each of `ids` in a graph planned over `index`'s stored one, as
 * `NodeIndex.referrersOf` answers for that: `nodeOf` reads the planned graph,
 * and `written` are the nodes it holds otherwise than the index does. The index
 * is asked once, of all of them, when the first is asked about.
 */
export function referrersIn(
  index: NodeIndex,
  ids: Iterable<NodeId>,
  nodeOf: (id: NodeId) => KbNode | undefined,
  written: ReadonlySet<NodeId>,
): Keeps["referrersOf"] {
  let stored: ReturnType<NodeIndex["referrersOf"]> | undefined;
  // Worked out once for each writing of a node: a batch asks again for every row it deletes.
  const refs = new WeakMap<KbNode, ReadonlySet<NodeId>>();
  const refersTo = (by: NodeId): ReadonlySet<NodeId> | undefined => {
    const node = nodeOf(by);
    if (node === undefined) return undefined;
    const known = refs.get(node) ?? index.refersTo(node);
    refs.set(node, known);
    return known;
  };
  return (id) => {
    stored ??= index.referrersOf(ids);
    return [
      ...present(stored.get(id), "a plan deletes the nodes it asked about").filter(
        (by) => !written.has(by),
      ),
      ...[...written].filter((by) => refersTo(by)?.has(id) === true),
    ];
  };
}

/**
 * What one `node.delete` writes over `stored`, stated once for the action and
 * a batch of it (`node.batch`): the removal of its node
 * ({@link planRemoval}), and what became of it.
 */
export const planNodeDelete = Effect.fn("node.delete.plan")(function* (
  stored: StoredGraph,
  { id, when }: z.infer<typeof nodeDeleteDef.inputSchema>,
  reads: RemovalReads,
  at: string,
): Effect.fn.Return<
  PlannedNodeWrite & Pick<z.infer<typeof RemovedSchema>, "outcome">,
  DomainError
> {
  const graph = IndexedNodes.over(stored);
  // A node that is not stored is put, so the commit is what refuses it.
  const node = reads.nodeOf(id);
  // A retry and a batch both judge the row as it stands at this call.
  if (
    when === "empty" &&
    node !== undefined &&
    !isEmptyRow(node, { props: reads.going.get(id)?.props })
  ) {
    return { outcome: "kept", upserts: [], deletes: [] };
  }
  if (node !== undefined && !graph.has(id)) graph.put(node);
  const { outcome, written, deletes } = yield* syncDomain(() => planRemoval(graph, id, reads, at));
  return { outcome, upserts: graph.upserts(written), deletes: [...deletes] };
});

export const nodeDeleteEffect = Effect.fn("node.delete")(function* (
  input: z.infer<typeof nodeDeleteDef.inputSchema>,
): Effect.fn.Return<z.infer<typeof nodeDeleteDef.outputSchema>, DomainError, KbWriteEnv> {
  const ctx = yield* KbCtx;
  const at = yield* currentIso;
  const reads: RemovalReads = {
    nodeOf: (id) => nodeById(ctx, id),
    going: yield* goingIn([input]),
    referrersOf: (id) => ctx.index.referrersOf([id]).get(id) ?? [],
  };
  const planned = yield* persistPlannedEffect(
    ctx,
    (stored) => planNodeDelete(stored, input, reads, at),
    forcedBy(input),
  );
  const { outcome } = present(planned, "a removal always says what became of the node");
  return { id: input.id, outcome };
});

/** A history step already contains the rows and values a rule would add.
 * An unidentified page can still replay edits that do not change tags. */
function updateRules(rules: TagRules, call: RunningCall | null): TagRules {
  if (
    call?.invocation.history === undefined ||
    call.within.length > 0 ||
    rules.onTagged.length === 0
  )
    return rules;
  const { actor, caller } = call.invocation;
  return { ...rules, onTagged: actor === "human" && caller === "person" ? [] : [refuseTagReplay] };
}

function refuseTagReplay(): never {
  throw new ResolveError("forbidden", "kb needs to know who you are to undo or redo a tag change.");
}

/**
 * What one `node.update` writes over `stored`, stated once for the action and
 * a batch of it (`node.batch`): the node as it becomes, and every node the
 * write touches. `nodeOf` reads the node edited (the session's index, for
 * the action).
 */
export const planNodeUpdate = Effect.fn("node.update.plan")(function* (
  stored: StoredGraph,
  input: z.infer<typeof nodeUpdateDef.inputSchema>,
  at: string,
  nodeOf: (id: NodeId) => KbNode | undefined,
  rules: TagRules,
): Effect.fn.Return<PlannedNodeWrite & { node: KbNode }, DomainError> {
  let node = yield* syncDomain(() => {
    const held = nodeOf(input.id);
    if (!held) throw new ResolveError("not_found", `node not found: ${input.id}`, { id: input.id });
    return cloneNode(held);
  });
  if (input.expectedText !== undefined && node.text !== input.expectedText) {
    return yield* domainError("conflict", TEXT_CHANGED, { id: input.id });
  }
  const graph = IndexedNodes.over(stored);
  const { createFields } = input;
  const deletes: NodeId[] = [];
  const written = yield* planMissingFields(
    graph,
    createFields,
    fieldsNamed(input.setProps),
    at,
    rules,
  );

  // Whether each field named holds a value, as the edit was planned on.
  const preconditions = [
    ...(input.requireUnset ?? []).map((field) => ({ field, holds: false })),
    ...(input.requireSet ?? []).map((field) => ({ field, holds: true })),
  ];
  for (const { field, holds } of preconditions) {
    const id = yield* syncDomain(() => resolveFieldIn(graph, field));
    if ((own(node.props, id)?.length ?? 0) > 0 !== holds) {
      const message = holds
        ? "The field lost its value before it could be kept"
        : "The field gained a value before it could be added";
      return yield* domainError("conflict", message, { id: node.id, field: id });
    }
  }

  if (input.unsetProps !== undefined || input.setProps !== undefined) {
    const call = yield* CurrentCall;
    const edit = yield* syncDomain(() =>
      projectPropEdits(graph, node, input, at, updateRules(rules, call)),
    );
    node = edit.node;
    written.push(...edit.written);
    deletes.push(...edit.deletes);
  } else if (input.text !== undefined) node.text = input.text;

  // A placement is a move to `parent` (null: the forest roots), or, with only
  // `position`, a reorder inside the group the node is already in.
  const placement =
    input.parent !== undefined
      ? input.parent
      : input.position !== undefined
        ? (stored.parentOf(input.id) ?? null)
        : undefined;
  if (placement === undefined) {
    // Nothing is placed, so nothing is asked of where the node stands: it is written as it is.
    const edited = { ...node, updatedAt: at };
    return { node: edited, upserts: [...graph.upserts(written), edited], deletes };
  }
  // A parent that is not stored is put, so the commit is what refuses it.
  const parent = placement === null ? undefined : nodeOf(placement);
  if (parent !== undefined && !graph.has(parent.id)) graph.put(parent);
  const place = { parent: placement, position: input.position };
  written.push(...(yield* syncDomain(() => planNodeMove(graph, node, place, at))));
  return {
    node: present(graph.get(node.id), "an edited node is in the graph"),
    upserts: graph.upserts(written),
    deletes,
  };
});

export const nodeUpdateEffect = Effect.fn("node.update")(function* (
  input: z.infer<typeof nodeUpdateDef.inputSchema>,
): Effect.fn.Return<{ id: string; node: KbNode }, DomainError, KbWriteEnv> {
  const ctx = yield* KbCtx;
  const at = yield* currentIso;
  const planned = yield* persistPlannedEffect(
    ctx,
    (stored) => planNodeUpdate(stored, input, at, (id) => nodeById(ctx, id), ctx.rules),
    forcedBy(input),
  );
  const { node } = present(planned, "an update always writes");
  return { id: input.id, node: asLeft(ctx, node) };
});

/**
 * What a `node.merge` writes over `stored`: the other node with the text and
 * the children it takes, and the removal of the one it takes in, with what
 * became of that. `ctx` reads the two nodes.
 */
const planNodeMerge = Effect.fn("node.merge.plan")(function* (
  ctx: KbContext<NodeIndex>,
  stored: StoredGraph,
  input: z.infer<typeof nodeMergeDef.inputSchema>,
  at: string,
): Effect.fn.Return<
  PlannedNodeWrite & Pick<Removal, "outcome"> & { readonly node: KbNode },
  DomainError
> {
  if (isUnder(stored, input.into, input.id)) {
    return yield* domainError(
      "invalid_move",
      `cannot merge ${input.id} into itself or its own descendant ${input.into}`,
      { id: input.id, into: input.into },
    );
  }
  const graph = IndexedNodes.over(stored);
  const source = yield* syncDomain(() => requireNode(ctx, input.id));
  const target = yield* syncDomain(() => requireNode(ctx, input.into));
  // Its children go to the other, so it is removed without them. One that is
  // not stored is put all the same: the commit is what refuses it.
  graph.put({ ...source, children: [] });
  graph.put({ ...target, text: target.text + source.text, updatedAt: at });
  const moved = source.children.flatMap((id) => graph.get(id) ?? []);
  const placed = yield* syncDomain(() =>
    moved.flatMap((child) => planNodeMove(graph, child, { parent: input.into }, at)),
  );
  // Its text lives on in the other, so it is no loss: only what else it holds is.
  const written = new Set([input.id, input.into, ...placed]);
  const keeps = {
    going: new Map([[input.id, { text: source.text }]]),
    referrersOf: referrersIn(ctx.index, [input.id], (id) => graph.get(id), written),
  };
  const removal = yield* syncDomain(() => planRemoval(graph, input.id, keeps, at));
  // One that stays holds its children no more, also where it was in Trash already and does not move.
  const stays = removal.outcome === "deleted" ? [] : [input.id];
  const targetCreation = creationOf(target);
  const sourceCreation = creationOf(source);
  const markedChanged =
    targetCreation !== null &&
    (sourceCreation === null || sourceCreation.by !== targetCreation.by || sourceCreation.changed)
      ? [input.into]
      : undefined;
  return {
    node: present(graph.get(input.into), "a merge keeps its target"),
    outcome: removal.outcome,
    upserts: graph.upserts([input.into, ...placed, ...stays, ...removal.written]),
    deletes: [...removal.deletes],
    ...(markedChanged === undefined ? {} : { markedChanged }),
  };
});

export const nodeMergeEffect = Effect.fn("node.merge")(function* (
  input: z.infer<typeof nodeMergeDef.inputSchema>,
): Effect.fn.Return<
  { id: string; node: KbNode; removed: z.infer<typeof RemovedSchema> },
  DomainError,
  KbWriteEnv
> {
  const ctx = yield* KbCtx;
  const at = yield* currentIso;
  const planned = yield* persistPlannedEffect(
    ctx,
    (stored) => planNodeMerge(ctx, stored, input, at),
    forcedBy(input),
  );
  const { node, outcome } = present(planned, "a merge always writes");
  return { id: node.id, node: asLeft(ctx, node), removed: { id: input.id, outcome } };
});

export const nodeGetEffect = Effect.fn("node.get")(function* (
  input: z.infer<typeof nodeGetDef.inputSchema>,
): Effect.fn.Return<z.infer<typeof nodeGetDef.outputSchema>, DomainError, KbCtx> {
  const ctx = yield* KbCtx;
  yield* syncDomain(() => requireNode(ctx, input.id));
  return {
    node: pullSubtree(ctx, input.id, input.depth),
    ...sayingInTrash(ctx.index.stored, input.id),
  };
});

/** The node `field.define` adds for `name`: a typed `sys.field` at the top level. */
function fieldDefinition(name: string, id: NodeId | undefined): PlacedAddInput {
  return {
    id,
    text: name,
    parent: null,
    props: [{ field: SYSTEM_IDS.typeField, value: { t: "ref", v: SYSTEM_IDS.field } }],
  };
}

/** The node an explicit field definition adds, shared by standalone and batched definitions. */
export const fieldDefinitionInput = Effect.fn("field.define.input")(function* (
  stored: StoredGraph,
  input: z.infer<typeof fieldDefineDef.inputSchema>,
): Effect.fn.Return<PlacedAddInput, DomainError> {
  // One in Trash takes no name: `meantBy` finds the new one before it.
  const existing = stored
    .typedNamed(SYSTEM_IDS.field, input.name)
    .filter(({ id }) => trashRootOf(stored, id) === undefined);
  if (existing.length > 0 && (input.id === undefined || input.id === "")) {
    return yield* domainError("ambiguous", `field already exists: ${input.name}`, {
      ids: existing.map((e) => e.id).toSorted(),
    });
  }
  return fieldDefinition(input.name, input.id);
});

/**
 * The fields a write names that `graph` does not hold, each defined in
 * `graph` as `field.define` defines it, when the write asks for it
 * (`createFields`): planned into the write's own plan, so they commit with
 * the write or not at all. A `sys.*` name is never minted. Returns the ids
 * it defined.
 */
export const planMissingFields = Effect.fn("field.define.missing")(function* (
  graph: NodeGraph,
  createFields: boolean | undefined,
  names: Iterable<string>,
  at: string,
  rules: TagRules,
): Effect.fn.Return<NodeId[], DomainError> {
  if (createFields !== true) return [];
  const defined: NodeId[] = [];
  for (const name of new Set(names)) {
    if (isSysPrefixed(name)) continue;
    const missing = yield* syncDomain(() => resolveFieldIn(graph, name)).pipe(
      Effect.as(false),
      Effect.catchIf(
        (err) => err.code === "not_found",
        () => Effect.succeed(true),
      ),
    );
    if (!missing) continue;
    const id = yield* freshId;
    const definition = fieldDefinition(name, id);
    const add = yield* syncDomain(() =>
      planNodeAdd(graph, { ...definition, parent: undefined }, id, at, rules),
    );
    defined.push(...add.written);
  }
  return defined;
});

/** The fields a write's prop entries name, by name or id. */
export const fieldsNamed = (entries: readonly { readonly field: string }[] | undefined) =>
  (entries ?? []).map(({ field }) => field);

/**
 * `field.define`: the definition planned again over each attempt's graph
 * (`commitAddEffect`), so a field of the same name another writer made
 * meanwhile is refused, never defined twice.
 */
export const fieldDefineEffect = Effect.fn("field.define")(function* (
  input: z.infer<typeof fieldDefineDef.inputSchema>,
): Effect.fn.Return<{ id: string }, DomainError, KbWriteEnv> {
  const ctx = yield* KbCtx;
  const definition = (stored: StoredGraph) => fieldDefinitionInput(stored, input);
  const result = yield* commitAddEffect(yield* definition(ctx.index.stored), (stored) =>
    Effect.map(definition(stored), ({ parent }) => namedPlace(parent)),
  );
  return { id: result.id };
});

/**
 * The node a tag definition adds, resolved over `stored`: typed `sys.tag`,
 * templating `fields` and extending `extends`, each by name or id. Shared
 * by the standalone definition and a batched one (`node.batch`), so a tag
 * defined and applied in one gesture is planned as `tag.define` plans it.
 */
export const tagDefinitionInput = Effect.fn("tag.define.input")(function* (
  stored: StoredGraph,
  input: z.infer<typeof tagDefineDef.inputSchema>,
): Effect.fn.Return<PlacedAddInput, DomainError> {
  const props: z.infer<typeof PropInputSchema>[] = [
    {
      field: SYSTEM_IDS.typeField,
      value: { t: "ref", v: SYSTEM_IDS.tag },
    },
  ];
  yield* syncDomain(() => {
    for (const f of input.fields ?? []) {
      props.push({
        field: SYSTEM_IDS.fieldsField,
        value: { t: "ref", v: resolveFieldIn(stored, f) },
      });
    }
    // A tag no node names yet extends what it likes: it closes no cycle.
    for (const parent of input.extends ?? []) {
      props.push({
        field: SYSTEM_IDS.extendsField,
        value: { t: "ref", v: resolveTagIn(stored, parent) },
      });
    }
  });
  return { id: input.id, text: input.name, parent: null, props };
});

/**
 * `tag.define`: the definition planned again over each attempt's graph
 * (`commitAddEffect`), as `field.define` is, so the fields it templates and
 * the tags it extends are resolved over what the write lands on.
 */
export const tagDefineEffect = Effect.fn("tag.define")(function* (
  input: z.infer<typeof tagDefineDef.inputSchema>,
): Effect.fn.Return<{ id: string }, DomainError, KbWriteEnv> {
  const ctx = yield* KbCtx;
  const definition = (stored: StoredGraph) => tagDefinitionInput(stored, input);
  const result = yield* commitAddEffect(yield* definition(ctx.index.stored), (stored) =>
    Effect.map(definition(stored), ({ parent }) => namedPlace(parent)),
  );
  return { id: result.id };
});

export const graphQueryEffect = Effect.fn("graph.query")(function* (
  input: z.infer<typeof graphQueryDef.inputSchema>,
): Effect.fn.Return<
  z.infer<typeof graphQueryDef.outputSchema>,
  DomainError,
  QueryEngineService | KbCtx
> {
  const { index } = yield* KbCtx;
  const { query: edn, inputs, shown } = input;
  const rows = yield* datalogRows({ edn, inputs, shown });
  return { rows, ...sayingTrashed(index, rows) };
});

export const graphRunEffect = Effect.fn("graph.run")(function* (
  input: z.infer<typeof graphRunDef.inputSchema>,
): Effect.fn.Return<
  z.infer<typeof graphRunDef.outputSchema>,
  DomainError,
  QueryEngineService | SavedQueries
> {
  const queries = yield* SavedQueries;
  const edn = yield* queries.read(input.name);
  if (edn === null) {
    return yield* domainError("not_found", `saved query not found: ${input.name}`, {
      name: input.name,
    });
  }
  const rows = yield* datalogRows({ edn, inputs: input.inputs, shown: true });
  return { name: input.name, query: edn.trim(), rows };
});

/** A node's tags as `graph.changes` reports them: the ids its type field refers to. */
function tagIdsOf(node: KbNode): string[] {
  return (node.props[SYSTEM_IDS.typeField] ?? []).flatMap((value) =>
    value.t === "ref" ? [value.v] : [],
  );
}

/**
 * One page of what the log holds past `since`, each transaction told as who
 * made it and what it touched. The log first adopts what other processes
 * committed (`refresh`), so the answer is the store's, not this session's
 * last look at it. `through` is the last rev the page read, filtered or not:
 * the caller reads on from it. A log that cannot reach back that far answers
 * no changes, `through: head` and `complete: false`.
 */
/** `node`'s values of `fields`, those it holds. */
function valuesOf(
  node: KbNode,
  fields: readonly string[],
): Record<string, KbNode["props"][string]> {
  return Object.fromEntries(
    fields
      .filter((field) => Object.hasOwn(node.props, field))
      .map((field) => [field, node.props[field] ?? []]),
  );
}

export const graphChangesEffect = Effect.fn("graph.changes")(function* (
  input: z.infer<typeof graphChangesDef.inputSchema>,
): Effect.fn.Return<typeof graphChangesDef.outputSchema.Type, DomainError, KbCtx> {
  const { log } = yield* KbCtx;
  log.refresh();
  const head = log.head;
  const txs = log.since(input.since, {
    limit: input.limit ?? GRAPH_CHANGES_MAX,
    maxBytes: GRAPH_CHANGES_BYTES,
  });
  if (txs === "snapshot-required") return { head, through: head, complete: false, changes: [] };
  const prefix = input.viaPrefix;
  const fields = input.fields;
  const through = txs.at(-1)?.rev ?? head;
  const changes = txs
    .filter((tx) => prefix === undefined || (tx.via !== undefined && viaWithin(tx.via, prefix)))
    .map((tx) => ({
      rev: tx.rev,
      at: tx.at,
      ...(tx.actor === undefined ? {} : { actor: tx.actor }),
      ...(tx.person === undefined ? {} : { person: tx.person }),
      ...(tx.session === undefined ? {} : { session: tx.session }),
      ...(tx.via === undefined ? {} : { via: tx.via }),
      wrote: tx.ops.upserts.map((node) => ({
        id: node.id,
        text: node.text,
        tags: tagIdsOf(node),
        ...(fields === undefined ? {} : { props: valuesOf(node, fields) }),
      })),
      deleted: [...tx.ops.deletes],
    }));
  return { head, through, complete: true, changes };
});

export const graphSearchEffect = Effect.fn("graph.search")(function* (
  input: z.infer<typeof graphSearchDef.inputSchema>,
): Effect.fn.Return<z.infer<typeof graphSearchDef.outputSchema>, DomainError, KbCtx> {
  const { index } = yield* KbCtx;
  const nodeOf = (id: string) => index.getNode(id);
  const found = index.search(input.text, input.limit, input.trashed);
  return {
    rows: found.map((n) => [n.id, nodeTitleOf(n.id, n, nodeOf)]),
    ...sayingTrashed(
      index,
      found.map(({ id }) => id),
    ),
  };
});
