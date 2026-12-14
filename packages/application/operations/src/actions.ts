import { Effect, Schema } from "effect";
import { z } from "zod";
import {
  type ActionDefinition,
  type CaptureTarget,
  type CapturePlan,
  type KbContext,
  KbCtx,
  type KbStore,
  CreateFieldsSchema,
  NodeUpdateInputSchema,
  PropInputSchema,
  SavedQueries,
  viaWithin,
} from "@kb/contracts";
import {
  ResolveError,
  ActorSchema,
  PersonRefSchema,
  SYSTEM_IDS,
  currentIso,
  domainError,
  freshId,
  rankForInsert,
  type RankSlot,
  IndexedNodes,
  resolveFieldId,
  resolveFieldIn,
  resolveTagId,
  type DomainError,
  type KbNode,
  type NodeId,
  present,
  syncDomain,
  placedRank,
  planNodeAdd,
  isSysPrefixed,
  type NodeGraph,
  projectPropEdits,
  nodeTitleOf,
  PropValueSchema,
} from "@kb/model";
import { persistPlannedEffect, type PersistOptions } from "./session.ts";
import { placedGraph, placeOf } from "./place.ts";
import { requireNode } from "./require-node.ts";
import { datalogRows, type NodeIndex, type QueryEngineService } from "@kb/query";

type KbWriteEnv = KbCtx | KbStore;
/** A write that may place a node where captures go. */
type KbCaptureEnv = KbWriteEnv | CaptureTarget;

export const nodeAddDef = {
  id: "node.add",
  title: "Add node",
  description:
    "Create a node with optional props, parent, position (index in its sibling group; the end when omitted), and tags. An omitted parent puts it where captures go, the capture target (today's node while days is on and its captures setting says today); pass parent: null for the top level. matching names a query node: the node also gets the tags and values its conditions require and goes under the parent a child-of names, and unmet says how many conditions could not be written for it.",
  mode: { kind: "write" } as const,
  targets: ["parent"],
  mints: "id",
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
    /** With `matching`: how many of the query's conditions the node was not made to hold. */
    unmet: z.number().int().nonnegative().optional(),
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

/**
 * Deleting is its own action, not a flag on `node.update`: it is the one
 * write whose loss a person cannot see in the node that remains, so it is
 * the write a caller (a guard, a person reading a tool list) most
 * needs to name on its own.
 */
export const nodeDeleteDef = {
  id: "node.delete",
  title: "Delete node",
  description: "Delete a node and, by default, its descendants (reparent keeps them)",
  mode: { kind: "write" } as const,
  targets: ["id"],
  inputSchema: z.object({
    id: z.string(),
    /** Parent deletion is never implicitly shallow; cascade is the default. */
    descendants: z.enum(["cascade", "reparent"]).optional(),
    /** Consume a draft line only while it still has this text, parent and no content besides its text. */
    requireEmptyLine: z.object({ parent: z.string().nullable(), text: z.string() }).optional(),
    /** Bypass sys.* write-guard (browse yes / break no). */
    force: z.boolean().optional(),
  }),
  outputSchema: z.object({
    id: z.string(),
    deleted: z.literal(true),
  }),
} satisfies ActionDefinition;

/**
 * Merging one node into another is one write, so it commits as one
 * transaction: the other takes its text after its own and its children
 * after its own, ranked there as a placement is (`placedRank`), and it is
 * deleted. Made as the update and the delete it is (`batchOf`), so a guard
 * on either governs it; and whole, so the commit takes or refuses all of
 * it, never the text without the children.
 */
export const nodeMergeDef = {
  id: "node.merge",
  title: "Merge node",
  description:
    "Merge a node into another: its text is appended to the other's, its children follow the other's, and it is deleted, in one transaction",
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
    id: z.string(),
    node: z.record(z.string(), z.unknown()),
  }),
} satisfies ActionDefinition;

export const nodeGetDef = {
  id: "node.get",
  title: "Get node",
  description: "Pull a node subtree to depth N",
  mode: { kind: "read" } as const,
  inputSchema: z.object({
    id: z.string(),
    depth: z.number().int().nonnegative().default(1),
  }),
  outputSchema: z.object({
    node: z.unknown(),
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

export const graphQueryDef = {
  id: "graph.query",
  title: "Query graph",
  description: "Run a raw EDN datalog query → JSON rows",
  mode: { kind: "read" } as const,
  inputSchema: z.object({
    query: z.string(),
    inputs: z.array(z.unknown()).optional(),
  }),
  outputSchema: z.object({
    rows: z.unknown(),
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
  }),
  outputSchema: z.object({
    rows: z.unknown(),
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

function cloneNode(n: KbNode): KbNode {
  return {
    ...n,
    props: Object.fromEntries(
      Object.entries(n.props).map(([k, v]) => [k, v.map((x) => ({ ...x }))]),
    ),
    children: [...n.children],
  };
}

/**
 * Write `entries` into `props`. What "set" means is the field's to say: a
 * many-valued field gains the value, and a `cardinality: one` field has it
 * *replaced* — the setting takes the new value in this same transaction,
 * whichever surface asked (CLI `kb set`, MCP, the UI's plans, undo). Two
 * entries for one single-valued field in one call still land both, and
 * `txIntegrityError` refuses that, because it names two values for one slot.
 */
// A field's cardinality is read from the plan graph, which holds stored
// nodes only. A field is never virtual (the virtual nodes are saved queries),
// so this reads what the session index would.
function isInSubtree(nodes: readonly KbNode[], rootId: NodeId, targetId: NodeId): boolean {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const stack = [rootId];
  const seen = new Set<NodeId>();
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined) break;
    if (id === targetId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    const n = byId.get(id);
    if (n) stack.push(...n.children);
  }
  return false;
}

function detachFromParents(nodes: readonly KbNode[], childId: NodeId, at: string): KbNode[] {
  const touched: KbNode[] = [];
  for (const n of nodes) {
    if (!n.children.includes(childId)) continue;
    const c = cloneNode(n);
    c.children = c.children.filter((id) => id !== childId);
    c.updatedAt = at;
    touched.push(c);
  }
  return touched;
}

function collectSubtreeIds(nodes: readonly KbNode[], rootId: NodeId): NodeId[] {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const result: NodeId[] = [];
  const seen = new Set<NodeId>();
  const stack = [rootId];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined) break;
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    stack.push(...(byId.get(id)?.children ?? []));
  }
  return result;
}

function insertChild(parent: KbNode, childId: NodeId, at: string, position?: number): KbNode {
  const c = cloneNode(parent);
  const pos = position === undefined || position > c.children.length ? c.children.length : position;
  c.children = [...c.children.slice(0, pos), childId, ...c.children.slice(pos)];
  c.updatedAt = at;
  return c;
}

/** Prefer structured pull from our nodes map for reliable ordered depth. */
function pullSubtree(ctx: KbContext<NodeIndex>, id: NodeId, depth: number): unknown {
  const node = nodeById(ctx, id);
  if (!node) return null;

  const walk = (n: KbNode, d: number): Record<string, unknown> => {
    const base: Record<string, unknown> = {
      id: n.id,
      text: n.text,
      props: n.props,
      createdAt: n.createdAt,
      updatedAt: n.updatedAt,
    };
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
 * {@link planNodeAdd} over the session's graph, at a decided place, after
 * what the place needs `made` (a capture target's day, say), so both land in
 * one transaction. `nodeAddEffect` persists what it plans; a caller whose
 * write must land with another (a canvas card and its node) hands the
 * upserts to that write instead, so the two commit as one transaction.
 */
const planNodeAddEffect = Effect.fn("node.add.plan")(function* (
  input: PlacedAddInput,
  made: readonly KbNode[] = [],
): Effect.fn.Return<{ id: string; node: KbNode; upserts: KbNode[] }, DomainError, KbCtx> {
  const ctx = yield* KbCtx;
  const at = yield* currentIso;
  const id = input.id ?? (yield* freshId);
  const { graph, upserts } = placedGraph(ctx.nodes, made);
  const defined = yield* planMissingFields(graph, input.createFields, fieldsNamed(input.props), at);
  const { node, written } = yield* syncDomain(() =>
    planNodeAdd(graph, { ...input, parent: input.parent ?? undefined }, id, at),
  );
  return { id, node, upserts: upserts([...defined, ...written]) };
});

/**
 * One add at the place `place` answers over the nodes it is planned from,
 * committed on that state (`persistPlannedEffect`): a place made for it, a
 * day say, is planned again over what another writer made meanwhile, never
 * written over it.
 */
const commitAddEffect = Effect.fn("node.add.commit")(function* <R>(
  input: Omit<z.infer<typeof nodeAddDef.inputSchema>, "parent">,
  place: (nodes: readonly KbNode[]) => Effect.Effect<CapturePlan, DomainError, R>,
): Effect.fn.Return<{ id: string; node: KbNode }, DomainError, KbWriteEnv | R> {
  const ctx = yield* KbCtx;
  const id = input.id ?? (yield* freshId);
  const plan = Effect.fn("node.add.placed")(function* (nodes: readonly KbNode[]) {
    const { parent, upserts: made } = yield* place(nodes);
    const add = yield* planNodeAddEffect({ ...input, id, parent }, made);
    return { ...add, deletes: [] };
  });
  const planned = yield* persistPlannedEffect(ctx, plan, forcedBy(input));
  const { node } = present(planned, "an add always writes");
  return { id, node };
});

/** `node.add`: one node at the place its input names ({@link placeOf}), the capture target's when it names none. */
export const nodeAddEffect = Effect.fn("node.add")(function* (
  asked: z.infer<typeof nodeAddDef.inputSchema>,
): Effect.fn.Return<{ id: string; node: KbNode; unmet?: number }, DomainError, KbCaptureEnv> {
  // The query's reading loads with the first matching add, so a `kb add` that
  // matches nothing parses no EDN (harness/cli-closure-budgets.json).
  const { matching } = asked;
  const { input, unmet } =
    matching === undefined
      ? { input: asked, unmet: undefined }
      : yield* Effect.promise(() => import("./node-add-matching.ts")).pipe(
          Effect.flatMap(({ withMatchingEffect }) => withMatchingEffect(asked, matching)),
        );
  const added = yield* commitAddEffect(input, (nodes) => placeOf(input.parent, nodes));
  return unmet === undefined ? added : { ...added, unmet };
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

/**
 * What one `node.delete` writes over `nodes`, stated once for the action and
 * a batch of it (`node.batch`): the node gone, with its subtree unless
 * `descendants: "reparent"`, and detached from every parent.
 */
export const planNodeDelete = Effect.fn("node.delete.plan")(function* (
  nodes: readonly KbNode[],
  input: z.infer<typeof nodeDeleteDef.inputSchema>,
  at: string,
): Effect.fn.Return<PlannedNodeWrite, DomainError> {
  const expected = input.requireEmptyLine;
  if (expected !== undefined) {
    const graph = IndexedNodes.of(nodes);
    const line = graph.get(input.id);
    if (
      line === undefined ||
      line.text !== expected.text ||
      line.children.length > 0 ||
      Object.keys(line.props).length > 0 ||
      (graph.parentOf(input.id) ?? null) !== expected.parent
    ) {
      return yield* domainError("conflict", "The draft line changed before it could be converted", {
        id: input.id,
      });
    }
  }
  const deletes =
    input.descendants === "reparent" ? [input.id] : collectSubtreeIds(nodes, input.id);
  return { upserts: detachFromParents(nodes, input.id, at), deletes };
});

export const nodeDeleteEffect = Effect.fn("node.delete")(function* (
  input: z.infer<typeof nodeDeleteDef.inputSchema>,
): Effect.fn.Return<{ id: string; deleted: true }, DomainError, KbWriteEnv> {
  const ctx = yield* KbCtx;
  const at = yield* currentIso;
  yield* persistPlannedEffect(ctx, (nodes) => planNodeDelete(nodes, input, at), forcedBy(input));
  return { id: input.id, deleted: true };
});

/**
 * What one `node.update` writes over `nodes`, stated once for the action and
 * a batch of it (`node.batch`): the node as it becomes, and every node the
 * write touches. `nodeOf` reads the node edited (the session's index, for
 * the action), and the graph a prop or a placement reads is indexed at most
 * once, only when one needs it: a text edit reads no graph.
 */
export const planNodeUpdate = Effect.fn("node.update.plan")(function* (
  nodes: readonly KbNode[],
  input: z.infer<typeof nodeUpdateDef.inputSchema>,
  at: string,
  nodeOf: (id: NodeId) => KbNode | undefined,
): Effect.fn.Return<PlannedNodeWrite & { node: KbNode }, DomainError> {
  const node = yield* syncDomain(() => {
    const held = nodeOf(input.id);
    if (!held) throw new ResolveError("not_found", `node not found: ${input.id}`, { id: input.id });
    return cloneNode(held);
  });
  if (input.expectedText !== undefined && node.text !== input.expectedText) {
    return yield* domainError(
      "conflict",
      "The node’s text changed. Read the new text before editing it.",
      { id: input.id },
    );
  }
  const upserts: KbNode[] = [];
  let built: IndexedNodes | undefined;
  const graph = (): IndexedNodes => (built ??= IndexedNodes.of(nodes));
  if (input.createFields === true) {
    const defined = yield* planMissingFields(graph(), true, fieldsNamed(input.setProps), at);
    upserts.push(
      ...defined.map((id) => present(graph().get(id), "a defined field is in the graph")),
    );
  }

  // Whether each field named holds a value, as the edit was planned on.
  const preconditions = [
    ...(input.requireUnset ?? []).map((field) => ({ field, holds: false })),
    ...(input.requireSet ?? []).map((field) => ({ field, holds: true })),
  ];
  for (const { field, holds } of preconditions) {
    const id = yield* syncDomain(() => resolveFieldIn(graph(), field));
    if ((node.props[id]?.length ?? 0) > 0 !== holds) {
      const message = holds
        ? "The field lost its value before it could be kept"
        : "The field gained a value before it could be added";
      return yield* domainError("conflict", message, { id: node.id, field: id });
    }
  }

  yield* syncDomain(() => {
    if (input.text !== undefined) node.text = input.text;
    if (input.unsetProps !== undefined || input.setProps !== undefined)
      node.props = projectPropEdits(graph(), node, input);
  });

  // A placement is a move to `parent` (null: the forest roots), or — with
  // only `position` — a reorder inside the group the node is already in. Both
  // are one mechanism: leave the old group, join the new one at `position`,
  // and take the rank that position implies.
  const placement =
    input.parent !== undefined
      ? input.parent
      : input.position !== undefined
        ? (nodes.find((n) => n.children.includes(input.id))?.id ?? null)
        : undefined;
  if (placement !== undefined) {
    if (placement !== null && isInSubtree(nodes, input.id, placement)) {
      return yield* domainError(
        "invalid_move",
        `cannot move ${input.id} under itself or its own descendant ${placement}`,
        { id: input.id, parent: placement },
      );
    }
    node.order = placedRank(graph(), placement, node, input.position);
    upserts.push(...detachFromParents(nodes, input.id, at));
    if (placement !== null) {
      const parent = yield* syncDomain(() => {
        const held = upserts.find((n) => n.id === placement) ?? nodeOf(placement);
        if (!held) {
          throw new ResolveError("not_found", `node not found: ${placement}`, { id: placement });
        }
        return cloneNode(held);
      });
      const updated = insertChild(parent, input.id, at, input.position);
      const idx = upserts.findIndex((n) => n.id === parent.id);
      if (idx >= 0) upserts[idx] = updated;
      else upserts.push(updated);
    }
  }

  node.updatedAt = at;
  upserts.push(node);
  return { node, upserts, deletes: [] };
});

export const nodeUpdateEffect = Effect.fn("node.update")(function* (
  input: z.infer<typeof nodeUpdateDef.inputSchema>,
): Effect.fn.Return<{ id: string; node: KbNode }, DomainError, KbWriteEnv> {
  const ctx = yield* KbCtx;
  const at = yield* currentIso;
  const planned = yield* persistPlannedEffect(
    ctx,
    (nodes) => planNodeUpdate(nodes, input, at, (id) => nodeById(ctx, id)),
    forcedBy(input),
  );
  const { node } = present(planned, "an update always writes");
  return { id: input.id, node };
});

export const nodeMergeEffect = Effect.fn("node.merge")(function* (
  input: z.infer<typeof nodeMergeDef.inputSchema>,
): Effect.fn.Return<{ id: string; node: KbNode }, DomainError, KbWriteEnv> {
  const ctx = yield* KbCtx;
  const at = yield* currentIso;
  const planned = yield* persistPlannedEffect(
    ctx,
    (nodes) =>
      Effect.gen(function* () {
        if (isInSubtree(nodes, input.id, input.into)) {
          return yield* domainError(
            "invalid_move",
            `cannot merge ${input.id} into itself or its own descendant ${input.into}`,
            { id: input.id, into: input.into },
          );
        }
        const source = yield* syncDomain(() => requireNode(ctx, input.id));
        const parents = detachFromParents(nodes, input.id, at);
        const detachedTarget = parents.find((node) => node.id === input.into);
        const target = yield* syncDomain(() =>
          cloneNode(detachedTarget ?? requireNode(ctx, input.into)),
        );
        // Each child joins the group after the last, ranked as a placement there is.
        const graph = IndexedNodes.of(nodes);
        const group: RankSlot[] = target.children.flatMap((id) => graph.get(id) ?? []);
        const moved = source.children.flatMap((id) => {
          const child = graph.get(id);
          if (child === undefined) return [];
          const placed = {
            ...cloneNode(child),
            order: rankForInsert(group, group.length, child.order),
          };
          placed.updatedAt = at;
          group.push(placed);
          return [placed];
        });
        target.text += source.text;
        target.children = [...target.children, ...source.children];
        target.updatedAt = at;
        return {
          node: target,
          upserts: [...parents.filter((n) => n.id !== target.id), target, ...moved],
          deletes: [input.id],
        };
      }),
    forcedBy(input),
  );
  const { node } = present(planned, "a merge always writes");
  return { id: node.id, node };
});

export const nodeGetEffect = Effect.fn("node.get")(function* (
  input: z.infer<typeof nodeGetDef.inputSchema>,
): Effect.fn.Return<{ node: unknown }, DomainError, KbCtx> {
  const ctx = yield* KbCtx;
  yield* syncDomain(() => requireNode(ctx, input.id));
  return { node: pullSubtree(ctx, input.id, input.depth) };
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
  nodes: readonly KbNode[],
  input: z.infer<typeof fieldDefineDef.inputSchema>,
): Effect.fn.Return<PlacedAddInput, DomainError> {
  const existing = nodes.filter(
    (n) =>
      n.text === input.name &&
      (n.props[SYSTEM_IDS.typeField] ?? []).some((v) => v.t === "ref" && v.v === SYSTEM_IDS.field),
  );
  if (existing.length > 0 && (input.id === undefined || input.id === "")) {
    return yield* domainError("ambiguous", `field already exists: ${input.name}`, {
      ids: existing.map((e) => e.id),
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
    yield* syncDomain(() => planNodeAdd(graph, { ...definition, parent: undefined }, id, at));
    defined.push(id);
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
  const definition = (nodes: readonly KbNode[]) => fieldDefinitionInput(nodes, input);
  const result = yield* commitAddEffect(yield* definition(ctx.nodes), (nodes) =>
    Effect.map(definition(nodes), ({ parent }) => ({ parent, upserts: [] })),
  );
  return { id: result.id };
});

/**
 * The node a tag definition adds, resolved over `nodes`: typed `sys.tag`,
 * templating `fields` and extending `extends`, each by name or id. Shared
 * by the standalone definition and a batched one (`node.batch`), so a tag
 * defined and applied in one gesture is planned as `tag.define` plans it.
 */
export const tagDefinitionInput = Effect.fn("tag.define.input")(function* (
  nodes: readonly KbNode[],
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
        value: { t: "ref", v: resolveFieldId(nodes, f) },
      });
    }
    // A tag no node names yet extends what it likes: it closes no cycle.
    for (const parent of input.extends ?? []) {
      props.push({
        field: SYSTEM_IDS.extendsField,
        value: { t: "ref", v: resolveTagId(nodes, parent) },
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
  const definition = (nodes: readonly KbNode[]) => tagDefinitionInput(nodes, input);
  const result = yield* commitAddEffect(yield* definition(ctx.nodes), (nodes) =>
    Effect.map(definition(nodes), ({ parent }) => ({ parent, upserts: [] })),
  );
  return { id: result.id };
});

export const graphQueryEffect = Effect.fn("graph.query")(function* (
  input: z.infer<typeof graphQueryDef.inputSchema>,
): Effect.fn.Return<{ rows: unknown }, DomainError, QueryEngineService> {
  const rows = yield* datalogRows(input.query, input.inputs);
  return { rows };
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
  const rows = yield* datalogRows(edn, input.inputs);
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
): Effect.fn.Return<{ rows: unknown[][] }, DomainError, KbCtx> {
  const { index } = yield* KbCtx;
  const nodeOf = (id: string) => index.getNode(id);
  return {
    rows: index.search(input.text, input.limit).map((n) => [n.id, nodeTitleOf(n.id, n, nodeOf)]),
  };
});
